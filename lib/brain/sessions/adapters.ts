import fs from 'node:fs/promises';
import path from 'node:path';
import {
  expandRuntimeHome,
  getRuntimeHomeDir,
  getRuntimeTmpDir,
  joinRuntimePath,
} from '@/lib/runtime-paths';
import {
  discoverDshSessionFilesInRoots,
  isDshSubagentHead,
  parseDshSessionFile,
  readDshSessionHead,
  resolveDshCandidateDirs,
} from '@/lib/brain/sessions/dsh';
import {
  getRunningWslHomes,
  isOnWslShare,
  joinWslPath,
} from '@/lib/brain/sessions/wsl';
import {
  isPackedZstdPath,
  readTextLinesMaybeZstd,
} from '@/lib/brain/sessions/zstd';
import { createExtraSessionAdapters } from '@/lib/brain/sessions/extra-agents';
import type { AgentSourceType } from '@/lib/brain/types';

export interface TranscriptTurn {
  index: number;
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

export interface DiscoveredSession {
  agentType: AgentSourceType;
  externalId: string;
  filePath: string;
  projectCwd: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

export interface LocalSessionAdapter {
  agentType: Exclude<AgentSourceType, 'web_import'>;
  discover(options: { sinceMs: number; maxSessions: number }): Promise<DiscoveredSession[]>;
  readTurns(filePath: string, externalId: string): Promise<TranscriptTurn[]>;
}

const MAX_READ_BYTES = 16 * 1024 * 1024; // 16MB cap for full turn reading
const DISCOVER_READ_BYTES = 1024 * 1024; // 1MB cap during discovery so large tool headers don't hide turns

// 基于 (filePath + mtimeMs) 的轻量发现元数据缓存（每条 ~200B，最多 1500 条），避免重复读盘和 JSONL 解析
const globalForFileDiscover = globalThis as unknown as {
  __newmindFileDiscoverCache?: Map<string, { mtimeMs: number; session: DiscoveredSession | null }>;
};

function getFileDiscoverCache() {
  if (!globalForFileDiscover.__newmindFileDiscoverCache) {
    globalForFileDiscover.__newmindFileDiscoverCache = new Map();
  }
  return globalForFileDiscover.__newmindFileDiscoverCache;
}

function getCachedDiscoveredFile(
  cacheKey: string,
  mtimeMs: number
): { hit: true; session: DiscoveredSession | null } | { hit: false } {
  const cache = getFileDiscoverCache();
  const entry = cache.get(cacheKey);
  if (entry && entry.mtimeMs === mtimeMs) {
    return { hit: true, session: entry.session };
  }
  return { hit: false };
}

function setCachedDiscoveredFile(
  cacheKey: string,
  mtimeMs: number,
  session: DiscoveredSession | null
): void {
  const cache = getFileDiscoverCache();
  if (cache.size >= 1500) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cacheKey, { mtimeMs, session });
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function safeStat(target: string) {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

function expandHome(raw: string): string {
  return expandRuntimeHome(raw);
}

/** Electron app.getPath('appData') 等价目录（macOS / Windows / Linux） */
function getAppDataDir(): string {
  const home = getRuntimeHomeDir();
  if (process.platform === 'darwin') {
    return joinRuntimePath(home, 'Library', 'Application Support');
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA?.trim() || joinRuntimePath(home, 'AppData', 'Roaming');
  }
  return process.env.XDG_CONFIG_HOME?.trim() || joinRuntimePath(home, '.config');
}

function getLocalAppDataDir(): string {
  const home = getRuntimeHomeDir();
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA?.trim() || joinRuntimePath(home, 'AppData', 'Local');
  }
  return getAppDataDir();
}

/**
 * 跨平台安全判断两个路径是否指向同一目录/文件：
 * Windows 上 stat.ino 可能为 0，需结合 realpath + 大小写不敏感路径规范化判断，避免误判不同目录为同一目录。
 */
async function isSamePath(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([safeStat(a), safeStat(b)]);
  if (!sa || !sb) return false;
  if (sa.ino > 0 && sb.ino > 0 && sa.dev === sb.dev && sa.ino === sb.ino) {
    return true;
  }
  try {
    const [ra, rb] = await Promise.all([
      fs.realpath(a).catch(() => path.resolve(a)),
      fs.realpath(b).catch(() => path.resolve(b)),
    ]);
    if (process.platform === 'win32') {
      return ra.toLowerCase() === rb.toLowerCase();
    }
    return ra === rb;
  } catch {
    return false;
  }
}

export interface ExternalSqliteConn {
  all<T = Array<Record<string, unknown>>>(sql: string, params?: unknown[]): Promise<T>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * 将位于 Windows WSL 共享（\\wsl.localhost\...）的 SQLite 库及其 -wal 复制到本机临时目录再读，
 * 避免 9P 共享不支持 WAL 文件锁导致 SQLITE_BUSY（对齐 Magpie openAppStore / OpenUntouched）。
 */
async function stageSqliteSnapshotIfWsl(dbPath: string): Promise<{
  targetPath: string;
  isSnapshot: boolean;
  cleanup: () => Promise<void>;
}> {
  if (!isOnWslShare(dbPath)) {
    return { targetPath: dbPath, isSnapshot: false, cleanup: async () => {} };
  }
  const snapDir = await fs.mkdtemp(joinRuntimePath(getRuntimeTmpDir(), 'newmind-sqlite-snap-'));
  const baseName = path.basename(dbPath);
  const dstDb = joinRuntimePath(snapDir, baseName);
  try {
    await fs.copyFile(dbPath, dstDb);
    const walPath = `${dbPath}-wal`;
    if (await safeStat(walPath)) {
      await fs.copyFile(walPath, `${dstDb}-wal`).catch(() => {});
    }
    return {
      targetPath: dstDb,
      isSnapshot: true,
      cleanup: async () => {
        await fs.rm(snapDir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch {
    await fs.rm(snapDir, { recursive: true, force: true }).catch(() => {});
    return { targetPath: dbPath, isSnapshot: false, cleanup: async () => {} };
  }
}

/**
 * 只读安全打开外部运行中 App 的 WAL SQLite 数据库（兼容 Windows 严格文件锁、WSL 共享与 macOS）。
 * Node >= 22.5 下优先使用内置原生 C++ 同步引擎 node:sqlite（10x+ 提速，零线程池跳转），旧 Node 自动回退 sqlite3。
 */
export async function openExternalSqliteReadOnly(dbPath: string): Promise<ExternalSqliteConn | null> {
  if (!(await safeStat(dbPath))) return null;

  const staged = await stageSqliteSnapshotIfWsl(dbPath);

  try {
    let mod: {
      DatabaseSync?: new (
        filename: string,
        options?: { readOnly?: boolean; timeout?: number }
      ) => {
        prepare(sql: string): {
          all(...args: unknown[]): unknown[];
          get(...args: unknown[]): unknown;
        };
        exec(sql: string): void;
        close(): void;
      };
    } | null = null;
    try {
      const req = eval('require') as NodeRequire;
      mod = req('node:sqlite');
    } catch {
      const sqliteSpec = `node:${'sqlite'}`;
      mod = (await import(/* webpackIgnore: true */ sqliteSpec)) as typeof mod;
    }
    if (mod?.DatabaseSync) {
      // 临时复制的 WSL 快照不含 -shm 文件，若以 readOnly 打开 WAL 库会报 SQLITE_CANTOPEN；
      // 对临时副本以读写打开并立刻启用 PRAGMA query_only = ON，既兼容 WAL 又确保只读
      const nativeDb = new mod.DatabaseSync(staged.targetPath, {
        readOnly: !staged.isSnapshot,
        timeout: 1500,
      });
      try {
        nativeDb.exec('PRAGMA query_only = ON;');
      } catch {}
      return {
        async all<T = Array<Record<string, unknown>>>(sql: string, params?: unknown[]) {
          const stmt = nativeDb.prepare(sql);
          const rows = params && params.length > 0 ? stmt.all(...params) : stmt.all();
          return rows as unknown as T;
        },
        async get<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          const stmt = nativeDb.prepare(sql);
          const row = params && params.length > 0 ? stmt.get(...params) : stmt.get();
          return row as T | undefined;
        },
        async exec(sql: string) {
          nativeDb.exec(sql);
        },
        async close() {
          try {
            nativeDb.close();
          } catch {}
          await staged.cleanup();
        },
      };
    }
  } catch {
    // fallback to sqlite3 below
  }

  try {
    const sqlite3 = (await import('sqlite3')).default;
    const { open } = await import('sqlite');
    const conn = await open({
      filename: staged.targetPath,
      driver: sqlite3.Database,
      mode: staged.isSnapshot ? sqlite3.OPEN_READWRITE : sqlite3.OPEN_READONLY,
    });
    await conn.exec('PRAGMA busy_timeout = 1500; PRAGMA query_only = ON;').catch(() => {});
    const wrapped: ExternalSqliteConn = {
      all: (sql, params) => conn.all(sql, params),
      get: (sql, params) => conn.get(sql, params),
      exec: (sql) => conn.exec(sql),
      close: async () => {
        try {
          await conn.close();
        } catch {}
        await staged.cleanup();
      },
    };
    return wrapped;
  } catch {
    await staged.cleanup();
    return null;
  }
}

async function safeReadUtf8(filePath: string, maxBytes = MAX_READ_BYTES): Promise<string> {
  const st = await safeStat(filePath);
  if (!st || !st.isFile()) return '';
  if (st.size <= maxBytes) {
    return fs.readFile(filePath, 'utf8');
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const start = Math.max(0, st.size - maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const firstNewline = text.indexOf('\n');
    return firstNewline !== -1 ? text.slice(firstNewline + 1) : text;
  } finally {
    await fh.close();
  }
}

async function safeReadHeadUtf8(filePath: string, maxBytes = DISCOVER_READ_BYTES): Promise<string> {
  const st = await safeStat(filePath);
  if (!st || !st.isFile()) return '';
  if (st.size <= maxBytes) {
    return fs.readFile(filePath, 'utf8');
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

/**
 * 递归枚举匹配文件并按 mtimeMs 降序返回前 maxFiles 条。
 * 修复原实现在排序前按 maxFiles 截断导致旧目录占满配额、漏扫最新会话的问题（对齐 Magpie 全量枚举设计）。
 */
export async function walkFiles(
  rootDir: string,
  predicate: (fullPath: string, name: string) => boolean,
  maxDepth = 5,
  maxFiles = 1200
): Promise<Array<{ fullPath: string; mtimeMs: number }>> {
  const walkCap = Math.max(maxFiles * 12, 20_000);
  const results: Array<{ fullPath: string; mtimeMs: number }> = [];

  async function visit(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || results.length >= walkCap) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const subdirs: string[] = [];
    const matchedFiles: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          entry.name === 'node_modules' ||
          entry.name === '.git' ||
          entry.name === 'subagents'
        ) {
          continue;
        }
        subdirs.push(fullPath);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        matchedFiles.push(fullPath);
      }
    }

    if (matchedFiles.length > 0 && results.length < walkCap) {
      const slice = matchedFiles.slice(0, walkCap - results.length);
      const stats = await mapWithConcurrency(slice, 24, async (fp) => {
        const st = await safeStat(fp);
        return st ? { fullPath: fp, mtimeMs: st.mtimeMs } : null;
      });
      for (const s of stats) {
        if (s && results.length < walkCap) results.push(s);
      }
    }

    if (subdirs.length > 0 && depth < maxDepth && results.length < walkCap) {
      await mapWithConcurrency(subdirs, 12, (sub) => visit(sub, depth + 1));
    }
  }

  await visit(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, maxFiles);
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        if (item.trim()) parts.push(item.trim());
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (
          obj.type === 'tool_use' ||
          obj.type === 'tool_result' ||
          obj.type === 'thinking' ||
          obj.type === 'reasoning'
        ) {
          continue;
        }
        if (typeof obj.text === 'string' && obj.text.trim()) {
          parts.push(obj.text.trim());
        } else if (typeof obj.input_text === 'string' && obj.input_text.trim()) {
          parts.push(obj.input_text.trim());
        } else if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
          parts.push(obj.output_text.trim());
        }
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function cleanUserPromptNoise(text: string): string {
  // If wrapped in <USER_REQUEST> or <user_query>, prefer the user's actual words directly
  const userReq = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (userReq?.[1]?.trim()) {
    return userReq[1].trim();
  }
  const userQuery = text.match(/<user_query>([\s\S]*?)<\/user_query>/i);
  if (userQuery?.[1]?.trim()) {
    return userQuery[1].trim();
  }

  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .replace(/<user_info>[\s\S]*?<\/user_info>/gi, '')
    .replace(/<rules>[\s\S]*?<\/rules>/gi, '')
    .replace(/<\/?USER_REQUEST>/gi, '')
    .replace(/<\/?user_query>/gi, '')
    .trim();
}

function deriveTitle(turns: TranscriptTurn[], fallback: string): string {
  const firstUser = turns.find((t) => t.role === 'user' && t.text.trim().length > 1);
  if (!firstUser) return fallback;
  const firstLine = firstUser.text.split('\n')[0].trim().replace(/\s+/g, ' ');
  return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
}

function parseJsonlLines(raw: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      // tolerate half-written last line
    }
  }
  return out;
}

function fileUriToLocalPath(uri: string): string {
  const raw = uri.trim();
  if (!raw) return '';
  if (!raw.startsWith('file://')) return raw;
  try {
    const u = new URL(raw);
    let p = decodeURIComponent(u.pathname);
    // Windows UNC: file://server/share/path -> \\server\share\path
    if (process.platform === 'win32' && u.hostname && u.hostname.toLowerCase() !== 'localhost') {
      return `\\\\${u.hostname}${p.replace(/\//g, '\\')}`;
    }
    // Windows drive URI: file:///C:/... -> C:\... (on win32) or C:/...
    if (/^\/[A-Za-z]:\//.test(p)) {
      p = p.slice(1);
      if (process.platform === 'win32') {
        p = p.replace(/\//g, '\\');
      }
    }
    return p;
  } catch {
    return raw.replace(/^file:\/\//, '');
  }
}

function getClaudeProjectRoots(): string[] {
  const home = getRuntimeHomeDir();
  const candidates: string[] = [];
  const envDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (envDir) {
    candidates.push(joinRuntimePath(expandHome(envDir), 'projects'));
  }
  candidates.push(joinRuntimePath(home, '.claude', 'projects'));
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    candidates.push(joinRuntimePath(expandHome(xdgConfig), 'claude', 'projects'));
  }
  candidates.push(joinRuntimePath(home, '.config', 'claude', 'projects'));
  return Array.from(new Set(candidates));
}

async function getClaudeProjectRootsWithWsl(): Promise<string[]> {
  const roots = getClaudeProjectRoots();
  const wslHomes = await getRunningWslHomes();
  for (const w of wslHomes) {
    roots.push(joinWslPath(w.windowsHome, '.claude', 'projects'));
  }
  return Array.from(new Set(roots));
}

// -----------------------------------------------------------------------------
// 1. Claude Code Adapter (参考 Magpie claude.go & claude_dirs.go & wsl.go，兼容 macOS / Windows / WSL)
// -----------------------------------------------------------------------------
export const claudeCodeAdapter: LocalSessionAdapter = {
  agentType: 'claude_code',
  async discover({ sinceMs, maxSessions }) {
    const roots = await getClaudeProjectRootsWithWsl();
    const allFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const root of roots) {
      const files = await walkFiles(
        root,
        (fp, name) =>
          name.endsWith('.jsonl') &&
          !name.startsWith('agent-') &&
          !fp.includes(`${path.sep}subagents${path.sep}`),
        4,
        maxSessions * 2
      );
      allFiles.push(...files);
    }
    allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const sessions: DiscoveredSession[] = [];
    const seenIds = new Set<string>();

    for (const file of allFiles) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const externalId = path.basename(file.fullPath, '.jsonl');
      if (seenIds.has(externalId)) continue;

      const raw = await safeReadHeadUtf8(file.fullPath, DISCOVER_READ_BYTES);
      const rows = parseJsonlLines(raw);
      let cwd = '';
      let customTitle = '';
      let aiTitle = '';
      let summaryTitle = '';

      for (const r of rows) {
        if (!cwd && typeof r.cwd === 'string' && r.cwd.trim()) cwd = r.cwd.trim();
        if (r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) {
          customTitle = r.customTitle.trim();
        }
        if (r.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) {
          aiTitle = r.aiTitle.trim();
        }
        if (r.type === 'summary' && typeof r.summary === 'string' && r.summary.trim()) {
          summaryTitle = r.summary.trim();
        }
      }

      const turns = extractClaudeTurns(rows);
      if (turns.length === 0 && !customTitle && !aiTitle && !summaryTitle) continue;
      seenIds.add(externalId);

      sessions.push({
        agentType: 'claude_code',
        externalId,
        filePath: file.fullPath,
        projectCwd: cwd,
        title:
          customTitle ||
          aiTitle ||
          summaryTitle ||
          deriveTitle(turns, `Claude Code · ${externalId.slice(0, 8)}`),
        messageCount: turns.length,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    }
    return sessions;
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractClaudeTurns(parseJsonlLines(raw));
  },
};

function extractClaudeTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    if (row.isMeta === true || row.isSidechain === true) continue;
    const type = String(row.type || '');
    const msg = row.message as Record<string, unknown> | undefined;
    const role =
      type === 'user' || msg?.role === 'user'
        ? 'user'
        : type === 'assistant' || msg?.role === 'assistant'
        ? 'assistant'
        : null;
    if (!role) continue;

    const rawText = extractTextFromContent(msg?.content ?? row.content);
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) continue;
    turns.push({
      index: turns.length,
      role,
      text: text.slice(0, 6000),
      timestamp: typeof row.timestamp === 'string' ? row.timestamp : undefined,
    });
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 1b. Claude Desktop Adapter (参考 Magpie desktopdir.go & desktop_titles.go)
// 兼容 macOS (~/Library/Application Support/Claude[-3p])、
// Windows (%APPDATA%\Claude、%LOCALAPPDATA%\Claude[-3p] 及 MSIX Packages\Claude_*\LocalCache\...)
// 与 Linux ($XDG_CONFIG_HOME/Claude[-3p])
// -----------------------------------------------------------------------------
async function getClaudeDesktopBaseDirs(): Promise<string[]> {
  const home = getRuntimeHomeDir();
  const dirs: string[] = [];

  if (process.platform === 'darwin') {
    const base = joinRuntimePath(home, 'Library', 'Application Support');
    dirs.push(joinRuntimePath(base, 'Claude'), joinRuntimePath(base, 'Claude-3p'));
  } else if (process.platform === 'win32') {
    const appData = getAppDataDir();
    const localAppData = getLocalAppDataDir();
    dirs.push(
      joinRuntimePath(appData, 'Claude'),
      joinRuntimePath(localAppData, 'Claude'),
      joinRuntimePath(localAppData, 'Claude-3p')
    );

    // Windows MSIX / Microsoft Store 安装包目录：
    // %LOCALAPPDATA%\Packages\Claude_<publisher>\LocalCache\{Roaming,Local}\Claude(-3p)
    const packagesDir = joinRuntimePath(localAppData, 'Packages');
    try {
      const entries = await fs.readdir(packagesDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (!/^(?:AnthropicPBC\.)?Claude_/i.test(e.name)) continue;
        const localCache = joinRuntimePath(packagesDir, e.name, 'LocalCache');
        dirs.push(
          joinRuntimePath(localCache, 'Roaming', 'Claude'),
          joinRuntimePath(localCache, 'Local', 'Claude'),
          joinRuntimePath(localCache, 'Local', 'Claude-3p')
        );
      }
    } catch {}
  } else {
    const cfg = getAppDataDir();
    dirs.push(joinRuntimePath(cfg, 'Claude'), joinRuntimePath(cfg, 'Claude-3p'));
  }

  const existing: string[] = [];
  for (const d of dirs) {
    if (!(await safeStat(d))) continue;
    let dup = false;
    for (const prev of existing) {
      if (await isSamePath(prev, d)) {
        dup = true;
        break;
      }
    }
    if (!dup) existing.push(d);
  }
  return existing;
}

export const claudeDesktopAdapter: LocalSessionAdapter = {
  agentType: 'claude_desktop',
  async discover({ sinceMs, maxSessions }) {
    const metaFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const baseDir of await getClaudeDesktopBaseDirs()) {
      for (const sub of ['claude-code-sessions', 'local-agent-mode-sessions']) {
        const found = await walkFiles(
          path.join(baseDir, sub),
          (_fp, name) => name.startsWith('local_') && name.endsWith('.json'),
          5,
          maxSessions * 2
        );
        metaFiles.push(...found);
      }
    }
    if (metaFiles.length === 0) return [];
    metaFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const claudeJsonlById = new Map<string, string>();
    for (const root of getClaudeProjectRoots()) {
      const files = await walkFiles(
        root,
        (fp, name) =>
          name.endsWith('.jsonl') &&
          !name.startsWith('agent-') &&
          !fp.includes(`${path.sep}subagents${path.sep}`),
        4,
        600
      );
      for (const f of files) {
        const id = path.basename(f.fullPath, '.jsonl');
        if (!claudeJsonlById.has(id)) {
          claudeJsonlById.set(id, f.fullPath);
        }
      }
    }

    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    for (const file of metaFiles) {
      if (sessions.length >= maxSessions) break;
      let meta: Record<string, unknown>;
      try {
        meta = JSON.parse(await fs.readFile(file.fullPath, 'utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }

      const sessionId =
        typeof meta.sessionId === 'string' && meta.sessionId.trim()
          ? meta.sessionId.trim()
          : path.basename(file.fullPath, '.json');
      if (seen.has(sessionId)) continue;

      const updatedMs = Math.max(
        Number(meta.lastActivityAt || 0),
        Number(meta.createdAt || 0),
        file.mtimeMs
      );
      if (updatedMs < sinceMs) continue;

      // 参考 Magpie desktop_titles.go：依次尝试 cliSessionId / unarchivedCliSessionId / preClearCliSessionId / 去 local_ 前缀
      const candidateCliIds = [
        meta.cliSessionId,
        meta.unarchivedCliSessionId,
        meta.preClearCliSessionId,
        sessionId.replace(/^local_/, ''),
      ]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim());

      const cwd =
        (typeof meta.cwd === 'string' && meta.cwd.trim()) ||
        (typeof meta.originCwd === 'string' && meta.originCwd.trim()) ||
        '';
      const rawTitle = typeof meta.title === 'string' ? meta.title.trim() : '';

      let transcriptPath = '';
      for (const cid of candidateCliIds) {
        const hit = claudeJsonlById.get(cid);
        if (hit) {
          transcriptPath = hit;
          break;
        }
      }
      if (!transcriptPath) {
        const siblingDir = file.fullPath.replace(/\.json$/, '');
        for (const candidateName of ['audit.jsonl', 'transcript.jsonl']) {
          const p = path.join(siblingDir, candidateName);
          if (await safeStat(p)) {
            transcriptPath = p;
            break;
          }
        }
      }

      let turns: TranscriptTurn[] = [];
      if (transcriptPath) {
        const raw = await safeReadHeadUtf8(transcriptPath, DISCOVER_READ_BYTES);
        turns = extractClaudeTurns(parseJsonlLines(raw));
      }

      const completedTurns = Number(meta.completedTurns || 0);
      if (turns.length === 0 && !rawTitle && completedTurns === 0) continue;
      seen.add(sessionId);

      sessions.push({
        agentType: 'claude_desktop',
        externalId: sessionId,
        filePath: transcriptPath || file.fullPath,
        projectCwd: cwd,
        title: rawTitle || deriveTitle(turns, `Claude Desktop · ${sessionId.slice(0, 10)}`),
        messageCount: turns.length || completedTurns || 1,
        updatedAt: new Date(updatedMs).toISOString(),
      });
    }

    return sessions;
  },
  async readTurns(filePath) {
    if (!filePath || !filePath.endsWith('.jsonl')) return [];
    const raw = await safeReadUtf8(filePath);
    return extractClaudeTurns(parseJsonlLines(raw));
  },
};

// -----------------------------------------------------------------------------
// 2. Codex Adapter (兼容新版 SQLite state_*.sqlite + thread_history_*.sqlite 与旧版 JSONL)
// 严格过滤 subagent 子线程
// -----------------------------------------------------------------------------
async function findLatestVersionedSqlite(dir: string, prefix: string): Promise<string | null> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const re = new RegExp(`^${prefix}(\\d+)\\.sqlite$`);
    let bestVer = -1;
    let bestPath: string | null = null;
    for (const e of entries) {
      if (!e.isFile()) continue;
      const m = e.name.match(re);
      if (!m) continue;
      const ver = Number(m[1]);
      if (ver > bestVer) {
        bestVer = ver;
        bestPath = path.join(dir, e.name);
      }
    }
    return bestPath;
  } catch {
    return null;
  }
}

function parseCodexSqliteItem(itemType: string, itemJson: string): TranscriptTurn | null {
  try {
    const obj = JSON.parse(itemJson) as Record<string, unknown>;
    const role: 'user' | 'assistant' | null =
      itemType === 'userMessage'
        ? 'user'
        : itemType === 'agentMessage' || itemType === 'assistantMessage'
        ? 'assistant'
        : null;
    if (!role) return null;

    const rawText =
      extractTextFromContent(obj.content ?? obj.text ?? obj.message) ||
      (typeof obj.text === 'string' ? obj.text.trim() : '');
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) return null;
    return {
      index: 0,
      role,
      text: text.slice(0, 6000),
    };
  } catch {
    return null;
  }
}

async function discoverCodexSqliteSessions(
  codexHome: string,
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const [stateDbPath, historyDbPath] = await Promise.all([
    findLatestVersionedSqlite(codexHome, 'state_'),
    findLatestVersionedSqlite(codexHome, 'thread_history_'),
  ]);
  if (!stateDbPath) return [];

  // 1. 批量统计 thread_history 中的真实对话轮次数（仅 userMessage / agentMessage）
  const msgCountMap = new Map<string, number>();
  if (historyDbPath) {
    const hConn = await openExternalSqliteReadOnly(historyDbPath);
    if (hConn) {
      try {
        const countRows = (await hConn.all(
          `SELECT thread_id, COUNT(*) AS cnt
           FROM thread_items
           WHERE item_type IN ('userMessage', 'agentMessage')
           GROUP BY thread_id`
        )) as Array<{ thread_id: string; cnt: number }>;
        for (const r of countRows) {
          msgCountMap.set(String(r.thread_id), Number(r.cnt || 0));
        }
      } catch {
        // ignore if locked/unavailable
      } finally {
        try {
          await hConn.close();
        } catch {}
      }
    }
  }

  // 2. 读取 state_*.sqlite 中的非 subagent 主线程
  const sConn = await openExternalSqliteReadOnly(stateDbPath);
  if (!sConn) return [];
  const sessions: DiscoveredSession[] = [];
  try {
    const rows = (await sConn.all(
      `SELECT id, rollout_path, cwd, title, first_user_message, preview, name,
              created_at, updated_at, created_at_ms, updated_at_ms, recency_at_ms,
              source, history_mode, attached_thread_parent_id
       FROM threads
       WHERE source NOT LIKE '{%subagent%'
         AND (attached_thread_parent_id IS NULL OR attached_thread_parent_id = '')
       ORDER BY COALESCE(NULLIF(recency_at_ms, 0), updated_at_ms, updated_at * 1000) DESC
       LIMIT ?`,
      [options.maxSessions * 2]
    )) as Array<Record<string, unknown>>;

    for (const r of rows) {
      if (sessions.length >= options.maxSessions) break;
      const id = String(r.id || '').trim();
      if (!id) continue;

      const updatedMs =
        Number(r.recency_at_ms || 0) ||
        Number(r.updated_at_ms || 0) ||
        Number(r.updated_at || 0) * 1000 ||
        Number(r.created_at_ms || 0) ||
        Number(r.created_at || 0) * 1000;
      if (updatedMs > 0 && updatedMs < options.sinceMs) continue;

      const msgCount = msgCountMap.get(id) ?? 0;
      const rawTitle =
        (typeof r.name === 'string' && r.name.trim()) ||
        (typeof r.title === 'string' && r.title.trim()) ||
        (typeof r.first_user_message === 'string' && cleanUserPromptNoise(r.first_user_message)) ||
        (typeof r.preview === 'string' && cleanUserPromptNoise(r.preview)) ||
        '';

      // 若 SQLite 中没有消息且旧版 rollout jsonl 也不存在，跳过空线程
      const rolloutPath = typeof r.rollout_path === 'string' ? r.rollout_path.trim() : '';
      const hasRolloutFile = rolloutPath ? Boolean(await safeStat(rolloutPath)) : false;
      if (msgCount === 0 && !hasRolloutFile) continue;

      const cleanTitle = rawTitle.split('\n')[0].trim().replace(/\s+/g, ' ');
      const title = cleanTitle
        ? cleanTitle.length > 76
          ? `${cleanTitle.slice(0, 76)}…`
          : cleanTitle
        : `Codex · ${id.slice(0, 10)}`;

      sessions.push({
        agentType: 'codex',
        externalId: id,
        filePath: msgCount > 0 && historyDbPath ? historyDbPath : rolloutPath,
        projectCwd: typeof r.cwd === 'string' ? r.cwd.trim() : '',
        title,
        messageCount: msgCount || 1,
        updatedAt: new Date(updatedMs || Date.now()).toISOString(),
      });
    }
  } catch {
    // ignore if locked
  } finally {
    if (sConn) {
      try {
        await sConn.close();
      } catch {}
    }
  }

  return sessions;
}

async function readCodexSqliteTurns(
  historyDbPath: string,
  threadId: string
): Promise<TranscriptTurn[]> {
  const conn = await openExternalSqliteReadOnly(historyDbPath);
  if (!conn) return [];
  try {
    const rows = (await conn.all(
      `SELECT item_type, item_json, created_at_ms
       FROM thread_items
       WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage')
       ORDER BY rollout_ordinal ASC
       LIMIT 600`,
      [threadId]
    )) as Array<{ item_type: string; item_json: string; created_at_ms?: number }>;

    const turns: TranscriptTurn[] = [];
    for (const r of rows) {
      const parsed = parseCodexSqliteItem(r.item_type, r.item_json);
      if (!parsed) continue;
      turns.push({
        index: turns.length,
        role: parsed.role,
        text: parsed.text,
        timestamp:
          r.created_at_ms && Number(r.created_at_ms) > 0
            ? new Date(Number(r.created_at_ms)).toISOString()
            : undefined,
      });
    }
    return turns;
  } catch {
    return [];
  } finally {
    if (conn) {
      try {
        await conn.close();
      } catch {}
    }
  }
}

async function isCodexHomeDir(dir: string): Promise<boolean> {
  const [authStat, sessStat] = await Promise.all([
    safeStat(path.join(dir, 'auth.json')),
    safeStat(path.join(dir, 'sessions')),
  ]);
  return Boolean(authStat?.isFile() || sessStat?.isDirectory());
}

/**
 * 对齐 Magpie internal/appdir/codex.go 的 CodexHomesIn：
 * 1. $CODEX_HOME 或 ~/.codex
 * 2. home 及 $CODEX_HOME 同级下以 codex / .codex 开头的目录（及下一级子目录，如 ~/.codex-profiles/work）
 * 3. Windows 下运行中的 WSL 发行版 ~/.codex
 */
export async function getCodexHomes(): Promise<string[]> {
  const home = getRuntimeHomeDir();
  const main = process.env.CODEX_HOME?.trim()
    ? expandHome(process.env.CODEX_HOME)
    : joinRuntimePath(home, '.codex');

  const rawCandidates: string[] = [main];
  const scanRoots = [home];
  const mainParent = path.dirname(main);
  if (mainParent && mainParent !== home) {
    scanRoots.push(mainParent);
  }

  for (const root of scanRoots) {
    let entries;
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const cleanName = e.name.replace(/^\.+/, '').toLowerCase();
      if (!cleanName.startsWith('codex')) continue;
      const dir = path.join(root, e.name);
      if (await isCodexHomeDir(dir)) {
        rawCandidates.push(dir);
        continue;
      }
      // 一级子目录（如 ~/.codex-profiles/work）
      try {
        const subs = await fs.readdir(dir, { withFileTypes: true });
        for (const s of subs) {
          if (!s.isDirectory() && !s.isSymbolicLink()) continue;
          const sub = path.join(dir, s.name);
          if (await isCodexHomeDir(sub)) {
            rawCandidates.push(sub);
          }
        }
      } catch {}
    }
  }

  const wslHomes = await getRunningWslHomes();
  for (const w of wslHomes) {
    rawCandidates.push(joinWslPath(w.windowsHome, '.codex'));
  }

  const deduped: string[] = [];
  for (const c of rawCandidates) {
    if (!(await safeStat(c))) continue;
    let dup = false;
    for (const prev of deduped) {
      if (await isSamePath(prev, c)) {
        dup = true;
        break;
      }
    }
    if (!dup) deduped.push(c);
  }
  return deduped;
}

function isCodexRolloutName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.jsonl') || lower.endsWith('.jsonl.zst') || lower.endsWith('.jsonl.zstd');
}

function stripCodexRolloutExt(filePath: string): string {
  return path.basename(filePath).replace(/\.jsonl(?:\.(?:zst|zstd))?$/i, '');
}

async function readCodexRolloutRows(filePath: string, discoveryOnly: boolean): Promise<Array<Record<string, unknown>>> {
  if (isPackedZstdPath(filePath)) {
    const lines = await readTextLinesMaybeZstd(filePath, {
      maxDecompressedBytes: discoveryOnly ? DISCOVER_READ_BYTES : MAX_READ_BYTES,
    });
    const out: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') out.push(obj as Record<string, unknown>);
      } catch {}
    }
    return out;
  }
  const raw = discoveryOnly
    ? await safeReadHeadUtf8(filePath, DISCOVER_READ_BYTES)
    : await safeReadUtf8(filePath);
  return parseJsonlLines(raw);
}

export const codexAdapter: LocalSessionAdapter = {
  agentType: 'codex',
  async discover({ sinceMs, maxSessions }) {
    const codexHomes = await getCodexHomes();
    if (codexHomes.length === 0) return [];

    // 1. 优先读取所有 Codex Home 中的新版 SQLite 线程库（过滤 subagent）
    const sqliteLists = await Promise.all(
      codexHomes.map((h) => discoverCodexSqliteSessions(h, { sinceMs, maxSessions }))
    );

    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();
    for (const list of sqliteLists) {
      for (const s of list) {
        if (seen.has(s.externalId)) continue;
        seen.add(s.externalId);
        sessions.push(s);
      }
    }

    // 2. 补充扫描 JSONL 及 Codex App 压缩后的 .jsonl.zst / .jsonl.zstd 会话文件（对齐 Magpie codexFiles）
    const roots: string[] = [];
    for (const h of codexHomes) {
      roots.push(path.join(h, 'sessions'), path.join(h, 'archived_sessions'));
    }
    const rootResults = await Promise.all(
      roots.map((root) =>
        walkFiles(root, (_fp, name) => isCodexRolloutName(name), 5, maxSessions * 3)
      )
    );
    const rawFiles = rootResults.flat();

    // 压缩进行中优先保留同名明文 .jsonl（对齐 Magpie rolloutTwin）
    const plainPaths = new Set<string>();
    for (const f of rawFiles) {
      if (!isPackedZstdPath(f.fullPath)) {
        plainPaths.add(f.fullPath.toLowerCase());
      }
    }
    const allFiles = rawFiles.filter((f) => {
      if (!isPackedZstdPath(f.fullPath)) return true;
      const plainTwin = f.fullPath.replace(/\.(?:zst|zstd)$/i, '').toLowerCase();
      return !plainPaths.has(plainTwin);
    });
    allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const parsedCutoff =
      sessions.length >= maxSessions ? Date.parse(sessions[maxSessions - 1].updatedAt) : 0;
    const minRolloutMs = Math.max(sinceMs, Number.isFinite(parsedCutoff) ? parsedCutoff : 0);

    const candidateFiles: Array<{ fullPath: string; mtimeMs: number; externalId: string }> = [];
    for (const file of allFiles) {
      if (file.mtimeMs < minRolloutMs) break;
      if (candidateFiles.length >= maxSessions) break;
      const baseName = stripCodexRolloutExt(file.fullPath);
      const uuidMatch = baseName.match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-z-]+)?$/i
      );
      const externalId = uuidMatch?.[1] || baseName;
      if (seen.has(externalId) || seen.has(baseName)) continue;
      seen.add(externalId);
      candidateFiles.push({ ...file, externalId });
    }

    const parsedJsonl = await mapWithConcurrency(candidateFiles, 12, async (file) => {
      const cacheKey = `codex:${file.fullPath}`;
      const cached = getCachedDiscoveredFile(cacheKey, file.mtimeMs);
      if (cached.hit) return cached.session;

      const rows = await readCodexRolloutRows(file.fullPath, true);
      let cwd = '';
      for (const r of rows) {
        const payload = r.payload as Record<string, unknown> | undefined;
        if (typeof payload?.cwd === 'string' && payload.cwd.trim()) {
          cwd = payload.cwd.trim();
          break;
        }
        if (typeof r.cwd === 'string' && r.cwd.trim()) {
          cwd = r.cwd.trim();
          break;
        }
      }
      const turns = extractCodexTurns(rows);
      const session: DiscoveredSession | null =
        turns.length === 0
          ? null
          : {
              agentType: 'codex',
              externalId: file.externalId,
              filePath: file.fullPath,
              projectCwd: cwd,
              title: deriveTitle(turns, `Codex · ${file.externalId.slice(0, 10)}`),
              messageCount: turns.length,
              updatedAt: new Date(file.mtimeMs).toISOString(),
            };
      setCachedDiscoveredFile(cacheKey, file.mtimeMs, session);
      return session;
    });

    for (const s of parsedJsonl) {
      if (s) sessions.push(s);
    }

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sessions.slice(0, maxSessions);
  },
  async readTurns(filePath, externalId) {
    if (filePath.endsWith('.sqlite')) {
      return readCodexSqliteTurns(filePath, externalId);
    }
    const rows = await readCodexRolloutRows(filePath, false);
    return extractCodexTurns(rows);
  },
};

function extractCodexTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const payload = (row.payload as Record<string, unknown> | undefined) ?? row;
    const kind = String(row.type || '');

    if (
      kind === 'event_msg' &&
      payload.type === 'user_message' &&
      typeof payload.message === 'string'
    ) {
      const text = cleanUserPromptNoise(payload.message);
      if (text) {
        turns.push({ index: turns.length, role: 'user', text: text.slice(0, 6000) });
      }
      continue;
    }

    if (kind === 'response_item' || payload.type === 'message') {
      const role =
        payload.role === 'user' ? 'user' : payload.role === 'assistant' ? 'assistant' : null;
      if (!role) continue;
      const rawText = extractTextFromContent(payload.content);
      const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
      if (!text) continue;
      turns.push({
        index: turns.length,
        role,
        text: text.slice(0, 6000),
        timestamp: typeof row.timestamp === 'string' ? row.timestamp : undefined,
      });
    }
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 3. Antigravity Adapter (参考 Magpie agy.go + antigravity_app.go)
// 读取 conversation_summaries.db（真实标题、项目路径、过滤子 Agent）
// 以及 brain/<id>/.system_generated/logs/transcript_full.jsonl（真实 step 格式）
// -----------------------------------------------------------------------------
interface AgySummaryRow {
  title: string;
  preview: string;
  cwd: string;
  source: string;
  lastModifiedMs: number;
  parentConversationId: string;
}

async function readAntigravitySummaries(baseDir: string): Promise<Map<string, AgySummaryRow>> {
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  const map = new Map<string, AgySummaryRow>();
  const conn = await openExternalSqliteReadOnly(dbPath);
  if (!conn) return map;
  try {

    let rows: Array<Record<string, unknown>> = [];
    const queries = [
      'SELECT conversation_id, title, preview, workspace_uris, source, last_modified_time, parent_conversation_id FROM conversation_summaries',
      "SELECT conversation_id, title, preview, workspace_uris, '' AS source, last_modified_time, parent_conversation_id FROM conversation_summaries",
      "SELECT conversation_id, title, preview, workspace_uris, '' AS source, last_modified_time, '' AS parent_conversation_id FROM conversation_summaries",
      "SELECT conversation_id, title, '' AS preview, workspace_uris, '' AS source, last_modified_time, '' AS parent_conversation_id FROM conversation_summaries",
    ];
    for (const q of queries) {
      try {
        rows = (await conn.all(q)) as Array<Record<string, unknown>>;
        break;
      } catch {
        continue;
      }
    }

    for (const r of rows) {
      const id = String(r.conversation_id || '').trim();
      if (!id) continue;
      let cwd = '';
      if (typeof r.workspace_uris === 'string' && r.workspace_uris.trim()) {
        try {
          const uris = JSON.parse(r.workspace_uris) as unknown[];
          if (Array.isArray(uris)) {
            for (const u of uris) {
              if (typeof u === 'string' && u.trim()) {
                cwd = fileUriToLocalPath(u);
                if (cwd) break;
              }
            }
          }
        } catch {}
      }

      let lastMs = 0;
      const rawTime = r.last_modified_time;
      if (typeof rawTime === 'number') {
        lastMs = rawTime > 1e12 ? rawTime : rawTime * 1000;
      } else if (typeof rawTime === 'string' && rawTime.trim()) {
        const parsed = Date.parse(rawTime);
        if (!Number.isNaN(parsed) && parsed > 0) lastMs = parsed;
      }

      map.set(id, {
        title: String(r.title || '').trim(),
        preview: String(r.preview || '').trim(),
        cwd,
        source: String(r.source || '').trim(),
        lastModifiedMs: lastMs,
        parentConversationId: String(r.parent_conversation_id || '').trim(),
      });
    }
  } catch {
    // ignore if db locked or absent
  } finally {
    if (conn) {
      try {
        await conn.close();
      } catch {}
    }
  }
  return map;
}

async function discoverAntigravityRoots(
  agentType: 'antigravity' | 'antigravity_cli',
  roots: Array<{ dir: string; prefix: string; cliOnly?: boolean; skipCliSource?: boolean }>,
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const candidates: Array<{
    externalId: string;
    transcriptPath: string;
    mtimeMs: number;
    summary?: AgySummaryRow;
  }> = [];

  for (const root of roots) {
    const summaries = await readAntigravitySummaries(root.dir);
    const brainDir = path.join(root.dir, 'brain');
    const convDir = path.join(root.dir, 'conversations');

    const seenConvIds = new Set<string>();
    const matchesSource = (summary?: AgySummaryRow) => {
      const isCliSrc = summary?.source === 'CORTEX_TRAJECTORY_SOURCE_CLI';
      if (root.cliOnly && !isCliSrc) return false;
      if (root.skipCliSource && isCliSrc) return false;
      return true;
    };

    // 1. Scan brain/<convId> folders for plain-text transcripts (strictly skip subagent conversations)
    try {
      const dirs = await fs.readdir(brainDir, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const convId = d.name;
        const summary = summaries.get(convId);
        if (summary?.parentConversationId) continue;
        if (!matchesSource(summary)) continue;

        const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
        const fullPath = path.join(logsDir, 'transcript_full.jsonl');
        const compactPath = path.join(logsDir, 'transcript.jsonl');
        const fullStat = await safeStat(fullPath);
        const compactStat = !fullStat ? await safeStat(compactPath) : null;
        const chosenPath = fullStat ? fullPath : compactStat ? compactPath : '';
        const chosenStat = fullStat || compactStat;

        if (!chosenStat || !chosenStat.isFile()) continue;
        const mtimeMs = Math.max(chosenStat.mtimeMs, summary?.lastModifiedMs || 0);
        if (mtimeMs < options.sinceMs) continue;

        seenConvIds.add(convId);
        candidates.push({
          externalId: `${root.prefix}${convId}`,
          transcriptPath: chosenPath,
          mtimeMs,
          summary,
        });
      }
    } catch {}

    // 2. Also include non-subagent conversations with summary title/preview
    try {
      const entries = await fs.readdir(convDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.db')) continue;
        const convId = e.name.slice(0, -3);
        if (seenConvIds.has(convId)) continue;
        const summary = summaries.get(convId);
        if (!summary || summary.parentConversationId) continue;
        if (!matchesSource(summary)) continue;
        if (!summary.title && !summary.preview) continue;
        const st = await safeStat(path.join(convDir, e.name));
        const mtimeMs = Math.max(st?.mtimeMs || 0, summary.lastModifiedMs || 0);
        if (mtimeMs < options.sinceMs) continue;

        candidates.push({
          externalId: `${root.prefix}${convId}`,
          transcriptPath: '',
          mtimeMs,
          summary,
        });
      }
    } catch {}
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const labelPrefix = agentType === 'antigravity_cli' ? 'Antigravity CLI' : 'Antigravity';
  const parsed = await mapWithConcurrency(
    candidates.slice(0, options.maxSessions),
    12,
    async (c): Promise<DiscoveredSession | null> => {
      if (c.transcriptPath) {
        const cacheKey = `${agentType}:${c.transcriptPath}:${c.summary?.title || ''}`;
        const cached = getCachedDiscoveredFile(cacheKey, c.mtimeMs);
        if (cached.hit) return cached.session;

        const raw = await safeReadHeadUtf8(c.transcriptPath, DISCOVER_READ_BYTES);
        const rows = parseJsonlLines(raw);
        const turns = extractAntigravityTurns(rows);
        let fallbackCwd = '';

        if (!c.summary?.cwd) {
          for (const r of rows.slice(0, 6)) {
            const contentStr = typeof r.content === 'string' ? r.content : '';
            const wsMatch = contentStr.match(
              /Active Workspaces:[\s\S]{0,160}?-\s*((?:\/|[A-Za-z]:[\\/])[^\r\n]+)/
            );
            if (wsMatch?.[1]) {
              fallbackCwd = wsMatch[1].trim();
              break;
            }
          }
        }

        const title =
          c.summary?.title ||
          c.summary?.preview ||
          deriveTitle(turns, `${labelPrefix} · ${c.externalId.slice(0, 8)}`);

        const session: DiscoveredSession | null =
          turns.length === 0 && !c.summary?.title && !c.summary?.preview
            ? null
            : {
                agentType,
                externalId: c.externalId,
                filePath: c.transcriptPath,
                projectCwd: c.summary?.cwd || fallbackCwd,
                title: title.length > 76 ? `${title.slice(0, 76)}…` : title,
                messageCount: turns.length || (c.summary?.preview ? 1 : 0),
                updatedAt: new Date(c.mtimeMs).toISOString(),
              };
        setCachedDiscoveredFile(cacheKey, c.mtimeMs, session);
        return session;
      }

      const title = c.summary?.title || c.summary?.preview || '';
      if (!title) return null;
      return {
        agentType,
        externalId: c.externalId,
        filePath: '',
        projectCwd: c.summary?.cwd || '',
        title: title.length > 76 ? `${title.slice(0, 76)}…` : title,
        messageCount: c.summary?.preview ? 1 : 0,
        updatedAt: new Date(c.mtimeMs).toISOString(),
      };
    }
  );

  return parsed.filter((s): s is DiscoveredSession => Boolean(s));
}

export const antigravityAdapter: LocalSessionAdapter = {
  agentType: 'antigravity',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const roots: Array<{ dir: string; prefix: string; cliOnly?: boolean; skipCliSource?: boolean }> = [
      { dir: joinRuntimePath(home, '.gemini', 'antigravity'), prefix: '', skipCliSource: true },
      {
        dir: joinRuntimePath(home, '.gemini', 'antigravity-insiders'),
        prefix: 'insiders-',
        skipCliSource: true,
      },
    ];
    const wslHomes = await getRunningWslHomes();
    for (const w of wslHomes) {
      roots.push(
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity'),
          prefix: `wsl-${w.distro}-`,
          skipCliSource: true,
        },
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity-insiders'),
          prefix: `wsl-${w.distro}-insiders-`,
          skipCliSource: true,
        }
      );
    }
    return discoverAntigravityRoots('antigravity', roots, options);
  },
  async readTurns(filePath) {
    if (!filePath) return [];
    const raw = await safeReadUtf8(filePath);
    return extractAntigravityTurns(parseJsonlLines(raw));
  },
};

export const antigravityCliAdapter: LocalSessionAdapter = {
  agentType: 'antigravity_cli',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const roots: Array<{ dir: string; prefix: string; cliOnly?: boolean; skipCliSource?: boolean }> = [
      { dir: joinRuntimePath(home, '.gemini', 'antigravity-cli'), prefix: '' },
      { dir: joinRuntimePath(home, '.gemini', 'antigravity'), prefix: 'appcli-', cliOnly: true },
    ];
    const wslHomes = await getRunningWslHomes();
    for (const w of wslHomes) {
      roots.push(
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity-cli'),
          prefix: `wsl-${w.distro}-`,
        },
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity'),
          prefix: `wsl-${w.distro}-appcli-`,
          cliOnly: true,
        }
      );
    }
    return discoverAntigravityRoots('antigravity_cli', roots, options);
  },
  async readTurns(filePath) {
    if (!filePath) return [];
    const raw = await safeReadUtf8(filePath);
    return extractAntigravityTurns(parseJsonlLines(raw));
  },
};

function extractAntigravityTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  // Deduplicate by step_index (latest entry wins, matching Magpie agyStepsIn)
  const stepOrder: number[] = [];
  const byStep = new Map<number, Record<string, unknown>>();
  let fallbackIdx = -1;

  for (const row of rows) {
    const idx =
      typeof row.step_index === 'number'
        ? row.step_index
        : fallbackIdx--;
    if (!byStep.has(idx)) {
      stepOrder.push(idx);
    }
    byStep.set(idx, row);
  }

  const turns: TranscriptTurn[] = [];
  for (const idx of stepOrder) {
    const row = byStep.get(idx);
    if (!row) continue;

    const source = String(row.source || '').toUpperCase();
    const type = String(row.type || '').toUpperCase();
    const rawRole = String(row.role || '').toLowerCase();

    let role: 'user' | 'assistant' | null = null;
    if (source === 'USER_EXPLICIT' || type === 'USER_INPUT' || rawRole === 'user' || rawRole === 'human') {
      role = 'user';
    } else if (
      (source === 'MODEL' && (type === 'PLANNER_RESPONSE' || type === 'RESPONSE')) ||
      rawRole === 'assistant' ||
      rawRole === 'model'
    ) {
      role = 'assistant';
    }

    if (!role) continue;

    const rawText = extractTextFromContent(row.content ?? row.text ?? row.message ?? row.parts);
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text || text.length < 2) continue;

    turns.push({
      index: turns.length,
      role,
      text: text.slice(0, 6000),
      timestamp: typeof row.created_at === 'string' ? row.created_at : undefined,
    });
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 4 & 5. WorkBuddy & CodeBuddy Adapters (参考 Magpie workbuddy.go + transcript_workbuddy.go)
// -----------------------------------------------------------------------------
async function discoverBuddySessions(
  agentType: 'workbuddy' | 'workbuddy_ai' | 'codebuddy',
  baseDirs: string[],
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const allFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
  for (const dir of baseDirs) {
    const found = await walkFiles(
      path.join(dir, 'projects'),
      (fp, name) =>
        name.endsWith('.jsonl') && !fp.includes(`${path.sep}subagents${path.sep}`),
      5,
      options.maxSessions * 2
    );
    allFiles.push(...found);
  }
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const seen = new Set<string>();
  const candidateFiles: Array<{ fullPath: string; mtimeMs: number; externalId: string }> = [];
  for (const file of allFiles) {
    if (file.mtimeMs < options.sinceMs) continue;
    if (candidateFiles.length >= options.maxSessions) break;
    const externalId = path.basename(file.fullPath, '.jsonl');
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    candidateFiles.push({ ...file, externalId });
  }

  const prefix =
    agentType === 'workbuddy_ai'
      ? 'WorkBuddy AI'
      : agentType === 'workbuddy'
      ? 'WorkBuddy'
      : 'CodeBuddy';

  const parsed = await mapWithConcurrency(candidateFiles, 12, async (file) => {
    const cacheKey = `${agentType}:${file.fullPath}`;
    const cached = getCachedDiscoveredFile(cacheKey, file.mtimeMs);
    if (cached.hit) return cached.session;

    const raw = await safeReadHeadUtf8(file.fullPath, DISCOVER_READ_BYTES);
    const rows = parseJsonlLines(raw);

    let cwd = '';
    let customTitle = '';
    let aiTitle = '';

    for (const r of rows) {
      if (!cwd && typeof r.cwd === 'string' && r.cwd.trim()) cwd = r.cwd.trim();
      if (r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) {
        customTitle = r.customTitle.trim();
      }
      if (r.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) {
        aiTitle = r.aiTitle.trim();
      }
      if (r.type === 'custom-title' && typeof r.title === 'string' && r.title.trim()) {
        customTitle = r.title.trim();
      }
      if (r.type === 'ai-title' && typeof r.title === 'string' && r.title.trim()) {
        aiTitle = r.title.trim();
      }
    }

    if (!cwd || (!customTitle && !aiTitle)) {
      const metaPath = file.fullPath.replace(/\.jsonl$/, '.meta.json');
      try {
        const metaRaw = await fs.readFile(metaPath, 'utf8');
        const meta = JSON.parse(metaRaw) as Record<string, unknown>;
        if (!cwd && typeof meta.cwd === 'string') cwd = meta.cwd.trim();
        if (!aiTitle && typeof meta.title === 'string') aiTitle = meta.title.trim();
      } catch {}
    }

    const turns = extractWorkBuddyTurns(rows);
    const session: DiscoveredSession | null =
      turns.length === 0 && !customTitle && !aiTitle
        ? null
        : {
            agentType,
            externalId: file.externalId,
            filePath: file.fullPath,
            projectCwd: cwd,
            title:
              customTitle ||
              aiTitle ||
              deriveTitle(turns, `${prefix} · ${file.externalId.slice(0, 8)}`),
            messageCount: turns.length,
            updatedAt: new Date(file.mtimeMs).toISOString(),
          };
    setCachedDiscoveredFile(cacheKey, file.mtimeMs, session);
    return session;
  });

  return parsed.filter((s): s is DiscoveredSession => Boolean(s));
}

function extractWorkBuddyTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const type = String(row.type || '');
    if (type !== 'message') continue;
    const role = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;

    const rawText = extractTextFromContent(row.content);
    if (!rawText) continue;
    if (role === 'user' && /^@scene:/i.test(rawText.trim())) continue;

    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) continue;

    let ts: string | undefined;
    if (typeof row.timestamp === 'number') {
      ts = new Date(row.timestamp).toISOString();
    } else if (typeof row.timestamp === 'string') {
      ts = row.timestamp;
    }

    turns.push({
      index: turns.length,
      role,
      text: text.slice(0, 6000),
      timestamp: ts,
    });
  }
  return turns;
}

export const workbuddyAdapter: LocalSessionAdapter = {
  agentType: 'workbuddy',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const mainDir = process.env.WORKBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.WORKBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.workbuddy');
    return discoverBuddySessions('workbuddy', [mainDir], options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

export const workbuddyAiAdapter: LocalSessionAdapter = {
  agentType: 'workbuddy_ai',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const mainDir = process.env.WORKBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.WORKBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.workbuddy');
    const intlDir = joinRuntimePath(home, '.workbuddy-ai');
    if (await isSamePath(mainDir, intlDir)) {
      return [];
    }
    return discoverBuddySessions('workbuddy_ai', [intlDir], options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

export const codebuddyAdapter: LocalSessionAdapter = {
  agentType: 'codebuddy',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const wbDir = process.env.WORKBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.WORKBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.workbuddy');
    const cbDir = process.env.CODEBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.CODEBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.codebuddy');
    if (await isSamePath(wbDir, cbDir)) {
      return [];
    }
    return discoverBuddySessions('codebuddy', [cbDir], options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

// -----------------------------------------------------------------------------
// 6. Cursor Adapter (与 Magpie cursor.go + cursor_editor.go 完整对齐)
// 同时支持：
// - Cursor CLI (cursor-agent): $CURSOR_CONFIG_DIR / $XDG_CONFIG_HOME/cursor / ~/.cursor 下的 chats/<md5>/<id>/store.db + meta.json
// - Cursor Editor 新版: ~/.cursor/projects/*/agent-transcripts/**/*.jsonl
// - Cursor Editor 老版: globalStorage/state.vscdb cursorDiskKV (composerData: + bubbleId:)
// -----------------------------------------------------------------------------
function getCursorConfigDir(): string {
  const home = getRuntimeHomeDir();
  if (process.platform === 'darwin') {
    return joinRuntimePath(home, 'Library', 'Application Support', 'Cursor', 'User');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || joinRuntimePath(home, 'AppData', 'Roaming');
    return joinRuntimePath(appData, 'Cursor', 'User');
  }
  return joinRuntimePath(home, '.config', 'Cursor', 'User');
}

function getCursorCliDir(): string {
  if (process.env.CURSOR_CONFIG_DIR?.trim()) {
    return expandHome(process.env.CURSOR_CONFIG_DIR);
  }
  if (process.env.XDG_CONFIG_HOME?.trim()) {
    return joinRuntimePath(expandHome(process.env.XDG_CONFIG_HOME), 'cursor');
  }
  return joinRuntimePath(getRuntimeHomeDir(), '.cursor');
}

/**
 * 极简 protobuf wire-type 2（bytes）字段提取器，对应 Magpie cursor.go 的 pbFields。
 */
function extractProtobufBytesFields(buf: Uint8Array, targetField: number): Buffer[] {
  const out: Buffer[] = [];
  let pos = 0;
  const readVarint = (): number | null => {
    let result = 0;
    let multiplier = 1;
    let count = 0;
    while (pos < buf.length && count < 10) {
      const b = buf[pos++];
      if (count < 7) {
        result += (b & 0x7f) * multiplier;
        multiplier *= 128;
      }
      count++;
      if ((b & 0x80) === 0) return result;
    }
    return null;
  };

  while (pos < buf.length) {
    const key = readVarint();
    if (key === null) break;
    const fieldNum = Math.floor(key / 8);
    const wireType = key & 7;
    if (wireType === 0) {
      if (readVarint() === null) break;
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) break;
      pos += 8;
    } else if (wireType === 2) {
      const len = readVarint();
      if (len === null || len < 0 || pos + len > buf.length) break;
      if (fieldNum === targetField) {
        out.push(Buffer.from(buf.subarray(pos, pos + len)));
      }
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) break;
      pos += 4;
    } else {
      break;
    }
  }
  return out;
}

interface CursorCliMetaRow {
  agentId?: string;
  name?: string;
  createdAt?: number;
  latestRootBlobId?: string;
  subagentInfo?: { parentAgentId?: string; rootParentAgentId?: string } | null;
}

async function readCursorCliMetaRow(conn: ExternalSqliteConn): Promise<CursorCliMetaRow | null> {
  try {
    const row = (await conn.get(`SELECT value FROM meta WHERE key = '0'`)) as
      | { value?: string | Uint8Array }
      | undefined;
    if (!row?.value) return null;
    const rawStr =
      typeof row.value === 'string' ? row.value.trim() : Buffer.from(row.value).toString('utf8').trim();
    if (!rawStr) return null;
    const jsonText = rawStr.startsWith('{')
      ? rawStr
      : Buffer.from(rawStr, 'hex').toString('utf8');
    return JSON.parse(jsonText) as CursorCliMetaRow;
  } catch {
    return null;
  }
}

async function readCursorCliTurns(storeDbPath: string): Promise<TranscriptTurn[]> {
  const conn = await openExternalSqliteReadOnly(storeDbPath);
  if (!conn) return [];
  try {
    const meta = await readCursorCliMetaRow(conn);
    const rootHex = meta?.latestRootBlobId?.trim();
    if (!rootHex) return [];

    const readBlob = async (hexId: string): Promise<Buffer | null> => {
      const row = (await conn.get(`SELECT data FROM blobs WHERE id = ?`, [hexId])) as
        | { data?: Uint8Array | Buffer | string }
        | undefined;
      if (!row?.data) return null;
      if (Buffer.isBuffer(row.data)) return row.data;
      if (row.data instanceof Uint8Array) return Buffer.from(row.data);
      return Buffer.from(String(row.data), 'utf8');
    };

    const stateBuf = await readBlob(rootHex);
    if (!stateBuf) return [];

    // 对应 Magpie cursorMessages: 先读 field 13 (summary_archives -> field 1)，再读 field 1 (root_prompt_messages_json)
    const msgIdHexes: string[] = [];
    const archives = extractProtobufBytesFields(stateBuf, 13);
    for (const archIdBuf of archives) {
      const archBuf = await readBlob(archIdBuf.toString('hex'));
      if (archBuf) {
        for (const idBuf of extractProtobufBytesFields(archBuf, 1)) {
          msgIdHexes.push(idBuf.toString('hex'));
        }
      }
    }
    for (const idBuf of extractProtobufBytesFields(stateBuf, 1)) {
      msgIdHexes.push(idBuf.toString('hex'));
    }

    const turns: TranscriptTurn[] = [];
    for (const hexId of msgIdHexes) {
      const dataBuf = await readBlob(hexId);
      if (!dataBuf) continue;
      try {
        const msg = JSON.parse(dataBuf.toString('utf8')) as {
          role?: string;
          content?: unknown;
        };
        const role = msg.role === 'user' ? 'user' : msg.role === 'assistant' ? 'assistant' : null;
        if (!role) continue;
        const rawText = extractTextFromContent(msg.content);
        const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
        if (!text) continue;
        turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
      } catch {}
    }
    return turns;
  } catch {
    return [];
  } finally {
    await conn.close().catch(() => {});
  }
}

interface CursorComposerInfo {
  id: string;
  name: string;
  cwd: string;
  updatedMs: number;
  headerIds: string[];
}

async function readCursorGlobalComposers(globalDbPath: string): Promise<CursorComposerInfo[]> {
  const conn = await openExternalSqliteReadOnly(globalDbPath);
  if (!conn) return [];
  try {
    // Indexed range scan matching Magpie cursor_editor.go
    const rows = (await conn.all(
      `SELECT value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' LIMIT 500`
    )) as Array<{ value: string }>;

    const out: CursorComposerInfo[] = [];
    for (const r of rows) {
      try {
        const m = JSON.parse(r.value) as {
          composerId?: string;
          name?: string;
          lastUpdatedAt?: number;
          createdAt?: number;
          fullConversationHeadersOnly?: Array<{ bubbleId?: string }>;
          workspaceIdentifier?: { uri?: { fsPath?: string } };
        };
        if (!m.composerId) continue;
        const headerIds = Array.isArray(m.fullConversationHeadersOnly)
          ? m.fullConversationHeadersOnly
              .map((h) => (typeof h?.bubbleId === 'string' ? h.bubbleId.trim() : ''))
              .filter(Boolean)
          : [];
        out.push({
          id: m.composerId,
          name: (m.name || '').trim(),
          cwd: (m.workspaceIdentifier?.uri?.fsPath || '').trim(),
          updatedMs: Number(m.lastUpdatedAt || m.createdAt || 0),
          headerIds,
        });
      } catch {}
    }
    return out;
  } catch {
    return [];
  } finally {
    await conn.close().catch(() => {});
  }
}

async function readCursorEditorVscdbTurns(
  globalDbPath: string,
  composerId: string
): Promise<TranscriptTurn[]> {
  const conn = await openExternalSqliteReadOnly(globalDbPath);
  if (!conn) return [];
  try {
    const row = (await conn.get(`SELECT value FROM cursorDiskKV WHERE key = ?`, [
      `composerData:${composerId}`,
    ])) as { value?: string } | undefined;
    if (!row?.value) return [];

    const meta = JSON.parse(row.value) as {
      fullConversationHeadersOnly?: Array<{ bubbleId?: string }>;
    };
    const headerIds = (meta.fullConversationHeadersOnly ?? [])
      .map((h) => (typeof h?.bubbleId === 'string' ? h.bubbleId.trim() : ''))
      .filter(Boolean);
    if (headerIds.length === 0) return [];

    const turns: TranscriptTurn[] = [];
    const prefix = `bubbleId:${composerId}:`;
    const CHUNK = 150;
    for (let i = 0; i < headerIds.length; i += CHUNK) {
      const slice = headerIds.slice(i, i + CHUNK);
      const uniqueKeys = Array.from(new Set(slice.map((bid) => `${prefix}${bid}`)));
      const placeholders = uniqueKeys.map(() => '?').join(',');
      const bRows = (await conn.all(
        `SELECT key, value FROM cursorDiskKV WHERE key IN (${placeholders})`,
        uniqueKeys
      )) as Array<{ key: string; value: string }>;

      const byKey = new Map<string, string>();
      for (const br of bRows) {
        byKey.set(String(br.key), String(br.value || ''));
      }

      for (const bid of slice) {
        const raw = byKey.get(`${prefix}${bid}`);
        if (!raw) continue;
        try {
          const b = JSON.parse(raw) as { type?: number; text?: string; createdAt?: string };
          const role = b.type === 1 ? 'user' : b.type === 2 ? 'assistant' : null;
          if (!role || typeof b.text !== 'string') continue;
          const text = role === 'user' ? cleanUserPromptNoise(b.text) : b.text.trim();
          if (!text) continue;
          turns.push({
            index: turns.length,
            role,
            text: text.slice(0, 6000),
            timestamp: typeof b.createdAt === 'string' ? b.createdAt : undefined,
          });
        } catch {}
      }
    }
    return turns;
  } catch {
    return [];
  } finally {
    await conn.close().catch(() => {});
  }
}

async function discoverCursorCliSessions(options: {
  sinceMs: number;
  maxSessions: number;
}): Promise<DiscoveredSession[]> {
  const chatsRoot = path.join(getCursorCliDir(), 'chats');
  const storeFiles = await walkFiles(
    chatsRoot,
    (_fp, name) => name === 'store.db',
    4,
    options.maxSessions * 2
  );
  if (storeFiles.length === 0) return [];

  const parsed = await mapWithConcurrency(storeFiles, 8, async (f): Promise<DiscoveredSession | null> => {
    const dir = path.dirname(f.fullPath);
    const id = path.basename(dir);
    let mtimeMs = f.mtimeMs;
    const [walStat, metaStat] = await Promise.all([
      safeStat(`${f.fullPath}-wal`),
      safeStat(path.join(dir, 'meta.json')),
    ]);
    if (walStat && walStat.mtimeMs > mtimeMs) mtimeMs = walStat.mtimeMs;
    if (metaStat && metaStat.mtimeMs > mtimeMs) mtimeMs = metaStat.mtimeMs;
    if (mtimeMs < options.sinceMs) return null;

    let metaJson: {
      title?: string;
      cwd?: string;
      isSubagent?: boolean;
      createdAtMs?: number;
      updatedAtMs?: number;
    } | null = null;
    try {
      metaJson = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
    } catch {}
    if (metaJson?.isSubagent) return null;

    const cacheKey = `cursor-cli:${f.fullPath}`;
    const cached = getCachedDiscoveredFile(cacheKey, mtimeMs);
    if (cached.hit) return cached.session;

    const conn = await openExternalSqliteReadOnly(f.fullPath);
    if (!conn) return null;
    let metaRow: CursorCliMetaRow | null = null;
    try {
      metaRow = await readCursorCliMetaRow(conn);
    } finally {
      await conn.close().catch(() => {});
    }
    if (metaRow?.subagentInfo) {
      setCachedDiscoveredFile(cacheKey, mtimeMs, null);
      return null;
    }

    const turns = await readCursorCliTurns(f.fullPath);
    const rawName = (metaJson?.title || metaRow?.name || '').trim();
    const cleanName = rawName && rawName !== 'New Agent' ? rawName : '';
    if (turns.length === 0 && !cleanName) {
      setCachedDiscoveredFile(cacheKey, mtimeMs, null);
      return null;
    }

    const updatedMs = Math.max(
      mtimeMs,
      Number(metaJson?.updatedAtMs || metaJson?.createdAtMs || 0),
      Number(metaRow?.createdAt || 0)
    );
    const session: DiscoveredSession = {
      agentType: 'cursor',
      externalId: metaRow?.agentId?.trim() || id,
      filePath: f.fullPath,
      projectCwd: (metaJson?.cwd || '').trim(),
      title: cleanName || deriveTitle(turns, `Cursor · ${id.slice(0, 8)}`),
      messageCount: turns.length || 1,
      updatedAt: new Date(updatedMs).toISOString(),
    };
    setCachedDiscoveredFile(cacheKey, mtimeMs, session);
    return session;
  });

  return parsed.filter((s): s is DiscoveredSession => Boolean(s));
}

export const cursorAdapter: LocalSessionAdapter = {
  agentType: 'cursor',
  async discover({ sinceMs, maxSessions }) {
    const cursorDataRoot = process.env.CURSOR_DATA_DIR?.trim()
      ? expandHome(process.env.CURSOR_DATA_DIR)
      : joinRuntimePath(getRuntimeHomeDir(), '.cursor');
    const globalDbPath = joinRuntimePath(getCursorConfigDir(), 'globalStorage', 'state.vscdb');

    const [cliSessions, composers, transcriptFiles] = await Promise.all([
      discoverCursorCliSessions({ sinceMs, maxSessions }),
      readCursorGlobalComposers(globalDbPath),
      walkFiles(
        path.join(cursorDataRoot, 'projects'),
        (fp, name) =>
          name.endsWith('.jsonl') &&
          fp.includes(`${path.sep}agent-transcripts${path.sep}`) &&
          !fp.includes(`${path.sep}subagents${path.sep}`),
        5,
        maxSessions * 2
      ),
    ]);

    const composerMap = new Map(composers.map((c) => [c.id, c]));
    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    // 1. Cursor CLI (cursor-agent) sessions
    for (const s of cliSessions) {
      if (seen.has(s.externalId)) continue;
      seen.add(s.externalId);
      sessions.push(s);
    }

    // 2. Cursor Editor newer ~/.cursor/projects/*/agent-transcripts/**/*.jsonl
    for (const f of transcriptFiles) {
      if (f.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const id = path.basename(f.fullPath, '.jsonl');
      if (seen.has(id)) continue;

      const cacheKey = `cursor-tr:${f.fullPath}`;
      const cached = getCachedDiscoveredFile(cacheKey, f.mtimeMs);
      let session: DiscoveredSession | null;
      if (cached.hit) {
        session = cached.session;
      } else {
        const raw = await safeReadHeadUtf8(f.fullPath, DISCOVER_READ_BYTES);
        const turns = extractCursorTranscriptTurns(parseJsonlLines(raw));
        const meta = composerMap.get(id);
        session =
          turns.length === 0
            ? null
            : {
                agentType: 'cursor',
                externalId: id,
                filePath: f.fullPath,
                projectCwd: meta?.cwd || '',
                title: meta?.name || deriveTitle(turns, `Cursor · ${id.slice(0, 8)}`),
                messageCount: turns.length,
                updatedAt: new Date(Math.max(f.mtimeMs, meta?.updatedMs || 0)).toISOString(),
              };
        setCachedDiscoveredFile(cacheKey, f.mtimeMs, session);
      }
      if (!session) continue;
      seen.add(id);
      sessions.push(session);
    }

    // 3. Cursor Editor older state.vscdb Composer chats without transcript files (Magpie cursor_editor.go)
    const sortedComposers = [...composers].sort((a, b) => b.updatedMs - a.updatedMs);
    for (const c of sortedComposers) {
      if (sessions.length >= maxSessions) break;
      if (seen.has(c.id) || c.headerIds.length === 0) continue;
      if (c.updatedMs > 0 && c.updatedMs < sinceMs) continue;
      seen.add(c.id);
      sessions.push({
        agentType: 'cursor',
        externalId: c.id,
        filePath: globalDbPath,
        projectCwd: c.cwd,
        title: c.name || `Cursor · ${c.id.slice(0, 8)}`,
        messageCount: c.headerIds.length,
        updatedAt: new Date(c.updatedMs || Date.now()).toISOString(),
      });
    }

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sessions.slice(0, maxSessions);
  },
  async readTurns(filePath, externalId) {
    if (!filePath) return [];
    if (path.basename(filePath).toLowerCase() === 'store.db') {
      return readCursorCliTurns(filePath);
    }
    if (filePath.toLowerCase().endsWith('.vscdb')) {
      return readCursorEditorVscdbTurns(filePath, externalId);
    }
    if (!filePath.endsWith('.jsonl')) return [];
    const raw = await safeReadUtf8(filePath);
    return extractCursorTranscriptTurns(parseJsonlLines(raw));
  },
};

function extractCursorTranscriptTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const role = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    const rawText = extractTextFromContent(
      (row.message as Record<string, unknown> | undefined)?.content ?? row.content ?? row.text
    );
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) continue;
    turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 7. OpenCode Adapter (参考 Magpie opencode.go：兼容 1.2+ / 2.0 SQLite opencode.db 与旧版 JSON，
// macOS / Windows / Linux 统一读取 $XDG_DATA_HOME/opencode 或 ~/.local/share/opencode，过滤子会话)
// -----------------------------------------------------------------------------
function getOpenCodeDataDir(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) return joinRuntimePath(expandHome(xdg), 'opencode');
  return joinRuntimePath(getRuntimeHomeDir(), '.local', 'share', 'opencode');
}

function getOpenCodeDbPath(): string {
  const envDb = process.env.OPENCODE_DB?.trim();
  if (envDb && envDb !== ':memory:') {
    const expanded = expandHome(envDb);
    return path.isAbsolute(expanded) ? expanded : path.join(getOpenCodeDataDir(), expanded);
  }
  return path.join(getOpenCodeDataDir(), 'opencode.db');
}

async function discoverOpenCodeInRoot(
  dataDir: string,
  explicitDbPath: string | null,
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const dbPath = explicitDbPath || path.join(dataDir, 'opencode.db');
  const conn = await openExternalSqliteReadOnly(dbPath);
  if (conn) {
    try {
      const tableRows = (await conn.all(
        `SELECT name FROM sqlite_master WHERE type = 'table'`
      )) as Array<{ name: string }>;
      const tables = new Set(tableRows.map((t) => t.name));

      const sessions: DiscoveredSession[] = [];
      const seen = new Set<string>();

      if (tables.has('session_v2') && tables.has('session_message')) {
        const countRows = (await conn.all(
          `SELECT session_id, COUNT(*) AS cnt
           FROM session_message
           WHERE type IN ('user', 'assistant')
           GROUP BY session_id`
        )) as Array<{ session_id: string; cnt: number }>;
        const countMap = new Map(countRows.map((r) => [String(r.session_id), Number(r.cnt || 0)]));

        const rows = (await conn.all(
          `SELECT id, directory, title, time_created, time_updated
           FROM session_v2
           WHERE (parent_id IS NULL OR parent_id = '')
           ORDER BY time_updated DESC
           LIMIT ?`,
          [options.maxSessions]
        )) as Array<Record<string, unknown>>;

        for (const r of rows) {
          const id = String(r.id || '').trim();
          if (!id || seen.has(id)) continue;
          const rawUpdated = Number(r.time_updated || r.time_created || 0);
          const updatedMs = rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000;
          if (updatedMs > 0 && updatedMs < options.sinceMs) continue;
          const msgCount = countMap.get(id) ?? 0;
          const title = String(r.title || '').trim();
          if (msgCount === 0 && !title) continue;
          seen.add(id);
          sessions.push({
            agentType: 'opencode',
            externalId: id,
            filePath: dbPath,
            projectCwd: typeof r.directory === 'string' ? r.directory.trim() : '',
            title: title || `OpenCode · ${id.slice(0, 8)}`,
            messageCount: msgCount || 1,
            updatedAt: new Date(updatedMs || Date.now()).toISOString(),
          });
        }
      }

      if (tables.has('session') && tables.has('message')) {
        const countRows = (await conn.all(
          `SELECT session_id, COUNT(*) AS cnt FROM message GROUP BY session_id`
        )) as Array<{ session_id: string; cnt: number }>;
        const countMap = new Map(countRows.map((r) => [String(r.session_id), Number(r.cnt || 0)]));

        const rows = (await conn.all(
          `SELECT id, directory, title, time_created, time_updated
           FROM session
           WHERE (parent_id IS NULL OR parent_id = '')
           ORDER BY time_updated DESC
           LIMIT ?`,
          [options.maxSessions]
        )) as Array<Record<string, unknown>>;

        for (const r of rows) {
          if (sessions.length >= options.maxSessions) break;
          const id = String(r.id || '').trim();
          if (!id || seen.has(id)) continue;
          const rawUpdated = Number(r.time_updated || r.time_created || 0);
          const updatedMs = rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000;
          if (updatedMs > 0 && updatedMs < options.sinceMs) continue;
          const msgCount = countMap.get(id) ?? 0;
          const title = String(r.title || '').trim();
          if (msgCount === 0 && !title) continue;
          seen.add(id);
          sessions.push({
            agentType: 'opencode',
            externalId: id,
            filePath: dbPath,
            projectCwd: typeof r.directory === 'string' ? r.directory.trim() : '',
            title: title || `OpenCode · ${id.slice(0, 8)}`,
            messageCount: msgCount || 1,
            updatedAt: new Date(updatedMs || Date.now()).toISOString(),
          });
        }
      }

      return sessions;
    } catch {
      return [];
    } finally {
      await conn.close().catch(() => {});
    }
  }

  const baseDir = path.join(dataDir, 'storage', 'session');
  const files = await walkFiles(baseDir, (_fp, name) => name.endsWith('.json'), 4, options.maxSessions * 2);

  const sessions: DiscoveredSession[] = [];
  for (const file of files) {
    if (file.mtimeMs < options.sinceMs) continue;
    if (sessions.length >= options.maxSessions) break;
    const raw = await safeReadHeadUtf8(file.fullPath, 256 * 1024);
    try {
      const meta = JSON.parse(raw) as Record<string, unknown>;
      if (typeof meta.parentID === 'string' && meta.parentID.trim()) continue;
      if (typeof meta.parent_id === 'string' && meta.parent_id.trim()) continue;
      const id = String(meta.id || path.basename(file.fullPath, '.json'));
      const cwd = typeof meta.directory === 'string' ? meta.directory : '';
      const title =
        typeof meta.title === 'string' && meta.title.trim()
          ? meta.title.trim()
          : `OpenCode · ${id.slice(0, 8)}`;
      sessions.push({
        agentType: 'opencode',
        externalId: id,
        filePath: file.fullPath,
        projectCwd: cwd,
        title,
        messageCount: 1,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    } catch {
      continue;
    }
  }
  return sessions;
}

export const opencodeAdapter: LocalSessionAdapter = {
  agentType: 'opencode',
  async discover({ sinceMs, maxSessions }) {
    const hostDir = getOpenCodeDataDir();
    const hostDb = getOpenCodeDbPath();
    const roots: Array<{ dir: string; dbPath: string | null }> = [{ dir: hostDir, dbPath: hostDb }];
    const wslHomes = await getRunningWslHomes();
    for (const w of wslHomes) {
      roots.push({ dir: joinWslPath(w.windowsHome, '.local', 'share', 'opencode'), dbPath: null });
    }

    const lists = await Promise.all(
      roots.map((r) => discoverOpenCodeInRoot(r.dir, r.dbPath, { sinceMs, maxSessions }))
    );
    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();
    for (const list of lists) {
      for (const s of list) {
        if (seen.has(s.externalId)) continue;
        seen.add(s.externalId);
        sessions.push(s);
      }
    }
    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sessions.slice(0, maxSessions);
  },
  async readTurns(filePath, externalId) {
    if (filePath.endsWith('.db') || filePath.endsWith('.sqlite')) {
      const conn = await openExternalSqliteReadOnly(filePath);
      if (!conn) return [];
      try {
        const tableRows = (await conn.all(
          `SELECT name FROM sqlite_master WHERE type = 'table'`
        )) as Array<{ name: string }>;
        const tables = new Set(tableRows.map((t) => t.name));

        if (tables.has('session_message')) {
          const rows = (await conn.all(
            `SELECT type, data, time_created FROM session_message
             WHERE session_id = ? AND type IN ('user', 'assistant')
             ORDER BY seq ASC
             LIMIT 400`,
            [externalId]
          )) as Array<{ type: string; data: string; time_created?: number }>;
          if (rows.length > 0) {
            const turns: TranscriptTurn[] = [];
            for (const r of rows) {
              const role = r.type === 'user' ? 'user' : 'assistant';
              let rawText = '';
              try {
                const obj = JSON.parse(r.data) as Record<string, unknown>;
                rawText = extractTextFromContent(obj.content ?? obj.text);
              } catch {}
              const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
              if (!text) continue;
              const tsMs = Number(r.time_created || 0);
              turns.push({
                index: turns.length,
                role,
                text: text.slice(0, 6000),
                timestamp:
                  tsMs > 0 ? new Date(tsMs > 1e12 ? tsMs : tsMs * 1000).toISOString() : undefined,
              });
            }
            return turns;
          }
        }

        if (tables.has('message') && tables.has('part')) {
          const msgRows = (await conn.all(
            `SELECT id, data, time_created FROM message
             WHERE session_id = ?
             ORDER BY time_created ASC, id ASC
             LIMIT 400`,
            [externalId]
          )) as Array<{ id: string; data: string; time_created?: number }>;
          const partRows = (await conn.all(
            `SELECT message_id, data FROM part
             WHERE session_id = ?
             ORDER BY time_created ASC, id ASC`,
            [externalId]
          )) as Array<{ message_id: string; data: string }>;

          const partsByMsg = new Map<string, string[]>();
          for (const pr of partRows) {
            try {
              const obj = JSON.parse(pr.data) as Record<string, unknown>;
              if (obj.type === 'text' && typeof obj.text === 'string' && obj.text.trim()) {
                const arr = partsByMsg.get(pr.message_id) ?? [];
                arr.push(obj.text.trim());
                partsByMsg.set(pr.message_id, arr);
              }
            } catch {}
          }

          const turns: TranscriptTurn[] = [];
          for (const mr of msgRows) {
            let role: 'user' | 'assistant' | null = null;
            try {
              const meta = JSON.parse(mr.data) as Record<string, unknown>;
              if (meta.role === 'user') role = 'user';
              else if (meta.role === 'assistant') role = 'assistant';
            } catch {}
            if (!role) continue;
            const rawText = (partsByMsg.get(mr.id) ?? []).join('\n').trim();
            const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
            if (!text) continue;
            const tsMs = Number(mr.time_created || 0);
            turns.push({
              index: turns.length,
              role,
              text: text.slice(0, 6000),
              timestamp:
                tsMs > 0 ? new Date(tsMs > 1e12 ? tsMs : tsMs * 1000).toISOString() : undefined,
            });
          }
          return turns;
        }
        return [];
      } catch {
        return [];
      } finally {
        try {
          await conn.close();
        } catch {}
      }
    }

    const storageRoot = path.join(getOpenCodeDataDir(), 'storage');
    const msgDir = path.join(storageRoot, 'message', externalId);
    const msgFiles = await walkFiles(msgDir, (_fp, name) => name.endsWith('.json'), 2, 200);
    msgFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const turns: TranscriptTurn[] = [];
    for (const mf of msgFiles) {
      const raw = await safeReadUtf8(mf.fullPath, 64 * 1024);
      try {
        const obj = JSON.parse(raw) as Record<string, unknown>;
        const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
        if (!role) continue;
        const text = extractTextFromContent(obj.content ?? obj.text ?? obj.summary);
        if (!text) continue;
        turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
      } catch {}
    }
    if (turns.length === 0) {
      const raw = await safeReadUtf8(filePath, 512 * 1024);
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (Array.isArray(parsed.messages)) {
          for (const m of parsed.messages) {
            if (!m || typeof m !== 'object') continue;
            const obj = m as Record<string, unknown>;
            const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
            if (!role) continue;
            const text = extractTextFromContent(obj.content ?? obj.text);
            if (text) turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
          }
        }
      } catch {}
    }
    return turns;
  },
};

// -----------------------------------------------------------------------------
// 8. Cline / RooCode Adapter (对齐 Magpie cline.go + transcript_cline.go，同时兼容旧版 VS Code 插件)
// - 新版 Cline CLI: $CLINE_SESSION_DATA_DIR -> $CLINE_DATA_DIR/sessions -> $CLINE_DIR/data/sessions -> ~/.cline/data/sessions/*/<id>.messages.json
// - 旧版 VS Code/Cursor 插件: globalStorage/{saoudrizwan.claude-dev,rooveterinaryinc.roo-cline}/tasks/*/api_conversation_history.json
// -----------------------------------------------------------------------------
function getClineCliSessionDir(): string {
  if (process.env.CLINE_SESSION_DATA_DIR?.trim()) {
    return expandHome(process.env.CLINE_SESSION_DATA_DIR);
  }
  if (process.env.CLINE_DATA_DIR?.trim()) {
    return path.join(expandHome(process.env.CLINE_DATA_DIR), 'sessions');
  }
  const dir = process.env.CLINE_DIR?.trim()
    ? expandHome(process.env.CLINE_DIR)
    : joinRuntimePath(getRuntimeHomeDir(), '.cline');
  return path.join(dir, 'data', 'sessions');
}

const CLINE_INTERNAL_KINDS = new Set([
  'compaction',
  'compaction_summary',
  'auto_compaction',
  'manual_compaction',
  'compaction_budget_emergency',
  'completion_reminder',
  'loop_detection_notice',
  'mistake_stop_notice',
  'recovery_notice',
]);

function extractClineUserText(raw: string): string {
  const m = raw.match(/<user_input[^>]*>([\s\S]*?)<\/user_input>/i);
  if (m?.[1]?.trim()) {
    return cleanUserPromptNoise(m[1].trim());
  }
  return cleanUserPromptNoise(
    raw
      .replace(/<mode_notice>[\s\S]*?<\/mode_notice>/gi, '')
      .replace(/<environment_details>[\s\S]*?<\/environment_details>/gi, '')
      .trim()
  );
}

function parseClineMessagesJson(raw: string): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return turns;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
      if (!role) continue;

      const md = obj.metadata as
        | { kind?: string; displayRole?: string; displayOnly?: boolean; userRunSpan?: number }
        | undefined;
      if (md) {
        const dr = String(md.displayRole || '').trim().toLowerCase();
        if (dr === 'system' || dr === 'status' || dr === 'error') continue;
        if (md.kind && CLINE_INTERNAL_KINDS.has(md.kind)) continue;
        if (md.displayOnly) continue;
      }

      const rawText = extractTextFromContent(obj.content);
      if (!rawText) continue;
      if (
        role === 'user' &&
        md &&
        typeof md.userRunSpan === 'number' &&
        md.userRunSpan === 0 &&
        !rawText.includes('<user_input')
      ) {
        continue;
      }

      const text = role === 'user' ? extractClineUserText(rawText) : rawText;
      if (!text) continue;

      const tsMs = Number(obj.ts || 0);
      turns.push({
        index: turns.length,
        role,
        text: text.slice(0, 6000),
        timestamp: tsMs > 0 ? new Date(tsMs > 1e12 ? tsMs : tsMs * 1000).toISOString() : undefined,
      });
    }
  } catch {}
  return turns;
}

function getVsCodeGlobalStorageDirs(): string[] {
  const home = getRuntimeHomeDir();
  if (process.platform === 'darwin') {
    return [
      joinRuntimePath(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage'),
      joinRuntimePath(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage'),
    ];
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || joinRuntimePath(home, 'AppData', 'Roaming');
    return [
      joinRuntimePath(appData, 'Code', 'User', 'globalStorage'),
      joinRuntimePath(appData, 'Cursor', 'User', 'globalStorage'),
    ];
  }
  return [
    joinRuntimePath(home, '.config', 'Code', 'User', 'globalStorage'),
    joinRuntimePath(home, '.config', 'Cursor', 'User', 'globalStorage'),
  ];
}

export const clineAdapter: LocalSessionAdapter = {
  agentType: 'cline',
  async discover({ sinceMs, maxSessions }) {
    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    // 1. 新版 Cline CLI (<sessionsDir>/<id>/<id>.messages.json + <id>.json manifest，过滤子 Agent)
    const cliRoot = getClineCliSessionDir();
    const cliFiles = await walkFiles(
      cliRoot,
      (fp, name) => {
        if (!name.endsWith('.messages.json')) return false;
        const dirId = path.basename(path.dirname(fp));
        return name === `${dirId}.messages.json`;
      },
      2,
      maxSessions * 2
    );

    const parsedCli = await mapWithConcurrency(cliFiles, 10, async (file): Promise<DiscoveredSession | null> => {
      const dir = path.dirname(file.fullPath);
      const dirId = path.basename(dir);
      const manifestPath = path.join(dir, `${dirId}.json`);
      const manifestStat = await safeStat(manifestPath);
      const mtimeMs = Math.max(file.mtimeMs, manifestStat?.mtimeMs || 0);
      if (mtimeMs < sinceMs) return null;

      const cacheKey = `cline-cli:${file.fullPath}`;
      const cached = getCachedDiscoveredFile(cacheKey, mtimeMs);
      if (cached.hit) return cached.session;

      let manifest: {
        session_id?: string;
        cwd?: string;
        prompt?: string;
        metadata?: { title?: string };
      } | null = null;
      try {
        manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      } catch {}

      const raw = await safeReadUtf8(file.fullPath, DISCOVER_READ_BYTES);
      const turns = parseClineMessagesJson(raw);
      const title =
        (typeof manifest?.metadata?.title === 'string' && manifest.metadata.title.trim()) ||
        (typeof manifest?.prompt === 'string' && extractClineUserText(manifest.prompt).split('\n')[0]?.trim()) ||
        deriveTitle(turns, `Cline · ${dirId.slice(0, 10)}`);

      if (turns.length === 0 && !manifest?.metadata?.title) {
        setCachedDiscoveredFile(cacheKey, mtimeMs, null);
        return null;
      }

      const session: DiscoveredSession = {
        agentType: 'cline',
        externalId: (typeof manifest?.session_id === 'string' && manifest.session_id.trim()) || dirId,
        filePath: file.fullPath,
        projectCwd: typeof manifest?.cwd === 'string' ? manifest.cwd.trim() : '',
        title: title.length > 76 ? `${title.slice(0, 76)}…` : title,
        messageCount: turns.length || 1,
        updatedAt: new Date(mtimeMs).toISOString(),
      };
      setCachedDiscoveredFile(cacheKey, mtimeMs, session);
      return session;
    });

    for (const s of parsedCli) {
      if (!s || seen.has(s.externalId)) continue;
      seen.add(s.externalId);
      sessions.push(s);
    }

    // 2. 旧版 VS Code / Cursor Cline & RooCode 插件任务
    const extIds = ['saoudrizwan.claude-dev', 'rooveterinaryinc.roo-cline'];
    const files: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const root of getVsCodeGlobalStorageDirs()) {
      for (const extId of extIds) {
        const tasksDir = path.join(root, extId, 'tasks');
        const found = await walkFiles(
          tasksDir,
          (_fp, name) => name === 'api_conversation_history.json',
          3,
          maxSessions
        );
        files.push(...found);
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const file of files) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const taskId = path.basename(path.dirname(file.fullPath));
      if (seen.has(taskId)) continue;
      const turns = await this.readTurns(file.fullPath, taskId);
      if (turns.length === 0) continue;
      seen.add(taskId);
      sessions.push({
        agentType: 'cline',
        externalId: taskId,
        filePath: file.fullPath,
        projectCwd: '',
        title: deriveTitle(turns, `Cline · ${taskId}`),
        messageCount: turns.length,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    }

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sessions.slice(0, maxSessions);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return parseClineMessagesJson(raw);
  },
};

// -----------------------------------------------------------------------------
// 9. ZCode Adapter (~/.zcode/cli/db/db.sqlite，Windows 同样在 %USERPROFILE%\.zcode，对齐 Magpie zcode.go)
// -----------------------------------------------------------------------------
export const zcodeAdapter: LocalSessionAdapter = {
  agentType: 'zcode',
  async discover({ sinceMs, maxSessions }) {
    const dbPath = joinRuntimePath(getRuntimeHomeDir(), '.zcode', 'cli', 'db', 'db.sqlite');
    const conn = await openExternalSqliteReadOnly(dbPath);
    if (!conn) return [];
    try {
      const countRows = (await conn.all(
        `SELECT session_id, COUNT(*) AS cnt FROM message GROUP BY session_id`
      )) as Array<{ session_id: string; cnt: number }>;
      const countMap = new Map(countRows.map((r) => [String(r.session_id), Number(r.cnt || 0)]));

      let rows: Array<Record<string, unknown>> = [];
      try {
        rows = (await conn.all(
          `SELECT id, directory, title, COALESCE(title_source, '') AS title_source, time_created, time_updated
           FROM session
           WHERE (parent_id IS NULL OR parent_id = '')
             AND time_deleted IS NULL
           ORDER BY time_updated DESC
           LIMIT ?`,
          [maxSessions]
        )) as Array<Record<string, unknown>>;
      } catch {
        rows = (await conn.all(
          `SELECT id, directory, title, '' AS title_source, time_created, time_updated
           FROM session
           WHERE (parent_id IS NULL OR parent_id = '')
             AND time_deleted IS NULL
           ORDER BY time_updated DESC
           LIMIT ?`,
          [maxSessions]
        )) as Array<Record<string, unknown>>;
      }

      const sessions: DiscoveredSession[] = [];
      for (const r of rows) {
        const id = String(r.id || '').trim();
        if (!id) continue;
        const rawUpdated = Number(r.time_updated || r.time_created || 0);
        const updatedMs = rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000;
        if (updatedMs > 0 && updatedMs < sinceMs) continue;

        const msgCount = countMap.get(id) ?? 0;
        const rawTitle = String(r.title || '').trim();
        const titleSource = String(r.title_source || '').trim();
        let title = titleSource === 'default' ? '' : rawTitle;
        if (msgCount === 0 && !title) continue;

        if (!title && msgCount > 0) {
          // 默认占位标题时，读取首条真实用户消息作为标题（对齐 Magpie zcode.go）
          try {
            const firstParts = (await conn.all(
              `SELECT p.data FROM part p
               JOIN message m ON m.id = p.message_id
               WHERE p.session_id = ?
               ORDER BY COALESCE(m.sequence, 0) ASC, m.time_created ASC, p.time_created ASC
               LIMIT 12`,
              [id]
            )) as Array<{ data: string }>;
            for (const fp of firstParts) {
              try {
                const obj = JSON.parse(fp.data) as { type?: string; text?: string };
                if (obj.type === 'text' && typeof obj.text === 'string' && obj.text.trim()) {
                  const clean = cleanUserPromptNoise(obj.text).split('\n')[0]?.trim();
                  if (clean) {
                    title = clean.length > 72 ? `${clean.slice(0, 72)}…` : clean;
                    break;
                  }
                }
              } catch {}
            }
          } catch {}
        }

        sessions.push({
          agentType: 'zcode',
          externalId: id,
          filePath: dbPath,
          projectCwd: typeof r.directory === 'string' ? r.directory.trim() : '',
          title: title || rawTitle || `ZCode · ${id.slice(0, 10)}`,
          messageCount: msgCount || 1,
          updatedAt: new Date(updatedMs || Date.now()).toISOString(),
        });
      }
      return sessions;
    } catch {
      return [];
    } finally {
      await conn.close().catch(() => {});
    }
  },
  async readTurns(filePath, externalId) {
    const conn = await openExternalSqliteReadOnly(filePath);
    if (!conn) return [];
    try {
      const msgRows = (await conn.all(
        `SELECT id, data, time_created FROM message
         WHERE session_id = ?
         ORDER BY COALESCE(sequence, 0) ASC, time_created ASC, id ASC
         LIMIT 400`,
        [externalId]
      )) as Array<{ id: string; data: string; time_created?: number }>;

      const partRows = (await conn.all(
        `SELECT message_id, data FROM part
         WHERE session_id = ?
         ORDER BY COALESCE(sequence, 0) ASC, time_created ASC, id ASC`,
        [externalId]
      )) as Array<{ message_id: string; data: string }>;

      const partsByMsg = new Map<string, string[]>();
      for (const pr of partRows) {
        try {
          const obj = JSON.parse(pr.data) as Record<string, unknown>;
          if (obj.type === 'text' && typeof obj.text === 'string' && obj.text.trim()) {
            const arr = partsByMsg.get(pr.message_id) ?? [];
            arr.push(obj.text.trim());
            partsByMsg.set(pr.message_id, arr);
          }
        } catch {}
      }

      const turns: TranscriptTurn[] = [];
      for (const mr of msgRows) {
        let role: 'user' | 'assistant' | null = null;
        let skipNonRealUser = false;
        try {
          const meta = JSON.parse(mr.data) as {
            role?: string;
            semantics?: { origin?: string };
          };
          if (meta.role === 'user') {
            role = 'user';
            const origin = meta.semantics?.origin;
            if (origin && origin !== 'real_user' && origin !== 'user') {
              skipNonRealUser = true;
            }
          } else if (meta.role === 'assistant') {
            role = 'assistant';
          }
        } catch {}
        if (!role || skipNonRealUser) continue;

        const rawText = (partsByMsg.get(mr.id) ?? []).join('\n').trim();
        const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
        if (!text) continue;

        const tsMs = Number(mr.time_created || 0);
        turns.push({
          index: turns.length,
          role,
          text: text.slice(0, 6000),
          timestamp:
            tsMs > 0 ? new Date(tsMs > 1e12 ? tsMs : tsMs * 1000).toISOString() : undefined,
        });
      }
      return turns;
    } catch {
      return [];
    } finally {
      await conn.close().catch(() => {});
    }
  },
};

// -----------------------------------------------------------------------------
// 10. T3 Code Adapter ($T3CODE_HOME / $T3_HOME 或 ~/.t3/{userdata,dev}/statev2.sqlite，对齐 Magpie appdir/t3code.go)
// -----------------------------------------------------------------------------
export function getT3StateDbPaths(): string[] {
  const envHome = process.env.T3CODE_HOME?.trim() || process.env.T3_HOME?.trim();
  const base = envHome ? expandHome(envHome) : joinRuntimePath(getRuntimeHomeDir(), '.t3');
  return [
    joinRuntimePath(base, 'userdata', 'statev2.sqlite'),
    joinRuntimePath(base, 'dev', 'statev2.sqlite'),
  ];
}

export const t3CodeAdapter: LocalSessionAdapter = {
  agentType: 't3_code',
  async discover({ sinceMs, maxSessions }) {
    const dbPaths = getT3StateDbPaths();
    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    for (const dbPath of dbPaths) {
      const conn = await openExternalSqliteReadOnly(dbPath);
      if (!conn) continue;
      try {
        const countRows = (await conn.all(
          `SELECT thread_id, COUNT(*) AS cnt
           FROM orchestration_v2_projection_messages
           WHERE role IN ('user', 'assistant') AND streaming = 0
           GROUP BY thread_id`
        )) as Array<{ thread_id: string; cnt: number }>;
        const countMap = new Map(countRows.map((r) => [String(r.thread_id), Number(r.cnt || 0)]));

        const rows = (await conn.all(
          `SELECT t.thread_id, t.title, t.updated_at, t.created_at, t.payload_json,
                  p.workspace_root
           FROM orchestration_v2_projection_threads t
           LEFT JOIN projection_projects p ON p.project_id = t.project_id
           WHERE t.deleted_at IS NULL
             AND t.thread_id NOT LIKE 'thread:subagent:%'
           ORDER BY t.updated_at DESC
           LIMIT ?`,
          [maxSessions * 2]
        )) as Array<Record<string, unknown>>;

        for (const r of rows) {
          if (sessions.length >= maxSessions) break;
          const id = String(r.thread_id || '').trim();
          if (!id || seen.has(id)) continue;

          let worktreePath = '';
          let isSubagent = false;
          if (typeof r.payload_json === 'string' && r.payload_json) {
            try {
              const payload = JSON.parse(r.payload_json) as {
                worktreePath?: string;
                lineage?: { relationshipToParent?: string };
              };
              if (payload.lineage?.relationshipToParent === 'subagent') {
                isSubagent = true;
              }
              if (typeof payload.worktreePath === 'string') {
                worktreePath = payload.worktreePath.trim();
              }
            } catch {}
          }
          if (isSubagent) continue;

          const updatedIso = String(r.updated_at || r.created_at || '');
          const updatedMs = Date.parse(updatedIso);
          if (!Number.isNaN(updatedMs) && updatedMs < sinceMs) continue;

          const msgCount = countMap.get(id) ?? 0;
          const title = String(r.title || '').trim();
          if (msgCount === 0 && !title) continue;

          seen.add(id);
          sessions.push({
            agentType: 't3_code',
            externalId: id,
            filePath: dbPath,
            projectCwd:
              worktreePath ||
              (typeof r.workspace_root === 'string' ? r.workspace_root.trim() : ''),
            title: title || `T3 Code · ${id.slice(0, 10)}`,
            messageCount: msgCount || 1,
            updatedAt: Number.isNaN(updatedMs)
              ? new Date().toISOString()
              : new Date(updatedMs).toISOString(),
          });
        }
      } catch {
        // ignore unreadable db
      } finally {
        await conn.close().catch(() => {});
      }
    }

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sessions.slice(0, maxSessions);
  },
  async readTurns(filePath, externalId) {
    const conn = await openExternalSqliteReadOnly(filePath);
    if (!conn) return [];
    try {
      const rows = (await conn.all(
        `SELECT role, payload_json, created_at
         FROM orchestration_v2_projection_messages
         WHERE thread_id = ? AND role IN ('user', 'assistant') AND streaming = 0
         ORDER BY created_at ASC, message_id ASC
         LIMIT 500`,
        [externalId]
      )) as Array<{ role: string; payload_json: string; created_at?: string }>;

      const turns: TranscriptTurn[] = [];
      for (const r of rows) {
        const role = r.role === 'user' ? 'user' : r.role === 'assistant' ? 'assistant' : null;
        if (!role) continue;
        let rawText = '';
        try {
          const payload = JSON.parse(r.payload_json) as Record<string, unknown>;
          rawText = extractTextFromContent(payload.text ?? payload.content);
        } catch {}
        const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
        if (!text) continue;
        turns.push({
          index: turns.length,
          role,
          text: text.slice(0, 6000),
          timestamp: r.created_at || undefined,
        });
      }
      return turns;
    } catch {
      return [];
    } finally {
      await conn.close().catch(() => {});
    }
  },
};

// -----------------------------------------------------------------------------
// 11. DeepSeek Harness Adapter (与 Magpie dsh.go / frames.go / transcript_dsh.go / dshdesktop.go 对齐)
// 路径优先级：$DSH_HOME -> <appData>/DSH NEXT/home/desktop-next-location.json
//          -> <appData>/DSH Desktop/data-directory/state.json -> DataElement dsh-desktop/harness
//          -> $DSH_DESKTOP_NEXT_HOME -> ~/.dsh
// 兼容 Node 20.19 打包环境（fzstd 逐帧解压）与 Node 22+ 原生 zstd、半写入尾帧容错、
// 子会话过滤（delegationDepth > 0 / origin === 'subagent'，保留用户 fork 会话）与上下文压缩事件去重
// -----------------------------------------------------------------------------
function formatFirstLineTitle(raw: string): string {
  const firstLine = raw.split('\n')[0].trim().replace(/\s+/g, ' ');
  if (!firstLine) return '';
  return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
}

export const deepseekHarnessAdapter: LocalSessionAdapter = {
  agentType: 'deepseek_harness',
  async discover({ sinceMs, maxSessions }) {
    const dshRoots = await resolveDshCandidateDirs();
    if (dshRoots.length === 0) return [];

    const allFiles = await discoverDshSessionFilesInRoots(dshRoots);
    if (allFiles.length === 0) return [];

    const recentFiles = allFiles.filter((f) => f.mtimeMs >= sinceMs);
    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();
    const BATCH_SIZE = 24;

    for (let i = 0; i < recentFiles.length && sessions.length < maxSessions; i += BATCH_SIZE) {
      const batch = recentFiles.slice(i, i + BATCH_SIZE);
      const parsedBatch = await mapWithConcurrency(batch, 8, async (file) => {
        const cacheKey = `dsh:${file.fullPath}:${file.size}`;
        const cached = getCachedDiscoveredFile(cacheKey, file.mtimeMs);
        if (cached.hit) return cached.session;

        // 先仅解压第 1 帧读取首行 header，快速跳过非会话文件与子 Agent 会话
        const head = await readDshSessionHead(file.fullPath);
        if (!head || isDshSubagentHead(head)) {
          setCachedDiscoveredFile(cacheKey, file.mtimeMs, null);
          return null;
        }

        const { head: fullHead, parsed } = await parseDshSessionFile(file.fullPath, {
          cleanUserText: cleanUserPromptNoise,
        });
        const effectiveHead = fullHead ?? head;
        if (isDshSubagentHead(effectiveHead)) {
          setCachedDiscoveredFile(cacheKey, file.mtimeMs, null);
          return null;
        }

        const externalId =
          effectiveHead.id || path.basename(path.dirname(file.fullPath));
        if (parsed.turns.length === 0 && !parsed.title) {
          setCachedDiscoveredFile(cacheKey, file.mtimeMs, null);
          return null;
        }

        const updatedMs = Math.max(file.mtimeMs, parsed.lastEventMs || 0);
        const session: DiscoveredSession = {
          agentType: 'deepseek_harness',
          externalId,
          filePath: file.fullPath,
          projectCwd: effectiveHead.cwd || '',
          title:
            parsed.title ||
            formatFirstLineTitle(parsed.firstUserPrompt) ||
            deriveTitle(parsed.turns, `DeepSeek Harness · ${externalId.slice(0, 10)}`),
          messageCount: parsed.turns.length || 1,
          updatedAt: new Date(updatedMs).toISOString(),
        };
        setCachedDiscoveredFile(cacheKey, file.mtimeMs, session);
        return session;
      });

      for (const s of parsedBatch) {
        if (!s || seen.has(s.externalId)) continue;
        seen.add(s.externalId);
        sessions.push(s);
        if (sessions.length >= maxSessions) break;
      }
    }

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sessions.slice(0, maxSessions);
  },
  async readTurns(filePath) {
    if (!filePath) return [];
    const { parsed } = await parseDshSessionFile(filePath, {
      cleanUserText: cleanUserPromptNoise,
    });
    return parsed.turns;
  },
};

const extraAdapters = createExtraSessionAdapters({
  safeStat,
  isSamePath,
  walkFiles,
  mapWithConcurrency,
  extractTextFromContent,
  cleanUserPromptNoise,
  deriveTitle,
  getCachedDiscoveredFile,
  setCachedDiscoveredFile,
  openExternalSqliteReadOnly,
  extractClaudeTurns,
  parseJsonlLines,
  safeReadUtf8,
  safeReadHeadUtf8,
});

export const kimiAdapter = extraAdapters.kimi;
export const qoderAdapter = extraAdapters.qoder;
export const qoderCnAdapter = extraAdapters.qoder_cn;
export const piAdapter = extraAdapters.pi;
export const droidAdapter = extraAdapters.droid;

export const LOCAL_SESSION_ADAPTERS: Record<
  Exclude<AgentSourceType, 'web_import'>,
  LocalSessionAdapter
> = {
  codex: codexAdapter,
  antigravity: antigravityAdapter,
  antigravity_cli: antigravityCliAdapter,
  claude_code: claudeCodeAdapter,
  claude_desktop: claudeDesktopAdapter,
  workbuddy: workbuddyAdapter,
  workbuddy_ai: workbuddyAiAdapter,
  codebuddy: codebuddyAdapter,
  zcode: zcodeAdapter,
  t3_code: t3CodeAdapter,
  deepseek_harness: deepseekHarnessAdapter,
  kimi: kimiAdapter,
  qoder: qoderAdapter,
  qoder_cn: qoderCnAdapter,
  pi: piAdapter,
  droid: droidAdapter,
  cursor: cursorAdapter,
  opencode: opencodeAdapter,
  cline: clineAdapter,
};
