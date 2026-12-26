import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  expandRuntimeHome,
  getRuntimeHomeDir,
  joinRuntimePath,
} from '@/lib/runtime-paths';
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

interface ExternalSqliteConn {
  all<T = Array<Record<string, unknown>>>(sql: string, params?: unknown[]): Promise<T>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * 只读安全打开外部运行中 App 的 WAL SQLite 数据库（兼容 Windows 严格文件锁与 macOS）。
 * Node >= 22.5 下优先使用内置原生 C++ 同步引擎 node:sqlite（10x+ 提速，零线程池跳转），旧 Node 自动回退 sqlite3。
 */
async function openExternalSqliteReadOnly(dbPath: string): Promise<ExternalSqliteConn | null> {
  if (!(await safeStat(dbPath))) return null;

  try {
    const req = eval('require') as NodeRequire;
    const mod = req('node:sqlite') as {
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
    };
    if (mod?.DatabaseSync) {
      const nativeDb = new mod.DatabaseSync(dbPath, { readOnly: true, timeout: 1500 });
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
        },
      };
    }
  } catch {
    // fallback to sqlite3 below
  }

  const sqlite3 = (await import('sqlite3')).default;
  const { open } = await import('sqlite');
  try {
    const conn = await open({
      filename: dbPath,
      driver: sqlite3.Database,
      mode: sqlite3.OPEN_READONLY,
    });
    await conn.exec('PRAGMA busy_timeout = 1500; PRAGMA query_only = ON;').catch(() => {});
    return conn as unknown as ExternalSqliteConn;
  } catch {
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

async function walkFiles(
  rootDir: string,
  predicate: (fullPath: string, name: string) => boolean,
  maxDepth = 5,
  maxFiles = 1200
): Promise<Array<{ fullPath: string; mtimeMs: number }>> {
  const results: Array<{ fullPath: string; mtimeMs: number }> = [];

  async function visit(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || results.length >= maxFiles) return;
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

    if (matchedFiles.length > 0 && results.length < maxFiles) {
      const slice = matchedFiles.slice(0, maxFiles - results.length);
      const stats = await Promise.all(
        slice.map(async (fp) => {
          const st = await safeStat(fp);
          return st ? { fullPath: fp, mtimeMs: st.mtimeMs } : null;
        })
      );
      for (const s of stats) {
        if (s && results.length < maxFiles) results.push(s);
      }
    }

    if (subdirs.length > 0 && depth < maxDepth && results.length < maxFiles) {
      await Promise.all(subdirs.map((sub) => visit(sub, depth + 1)));
    }
  }

  await visit(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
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

// -----------------------------------------------------------------------------
// 1. Claude Code Adapter (参考 Magpie claude.go & claude_dirs.go，兼容 macOS / Windows)
// -----------------------------------------------------------------------------
export const claudeCodeAdapter: LocalSessionAdapter = {
  agentType: 'claude_code',
  async discover({ sinceMs, maxSessions }) {
    const roots = getClaudeProjectRoots();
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

export const codexAdapter: LocalSessionAdapter = {
  agentType: 'codex',
  async discover({ sinceMs, maxSessions }) {
    const codexHome = process.env.CODEX_HOME?.trim()
      ? expandHome(process.env.CODEX_HOME)
      : joinRuntimePath(getRuntimeHomeDir(), '.codex');

    // 1. 优先读取新版 Codex SQLite 线程库（过滤 subagent）
    const sqliteSessions = await discoverCodexSqliteSessions(codexHome, {
      sinceMs,
      maxSessions,
    });

    const sessions: DiscoveredSession[] = [...sqliteSessions];
    const seen = new Set<string>(sqliteSessions.map((s) => s.externalId));

    // 2. 补充扫描旧版 JSONL 会话文件并去重（并行 walk + mtime 缓存）
    const roots = [
      joinRuntimePath(codexHome, 'sessions'),
      joinRuntimePath(codexHome, 'archived_sessions'),
    ];
    const rootResults = await Promise.all(
      roots.map((root) => walkFiles(root, (_fp, name) => name.endsWith('.jsonl'), 5, maxSessions * 2))
    );
    const allFiles = rootResults.flat();
    allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const remainingSlots = Math.max(0, maxSessions - sessions.length);
    const candidateFiles: Array<{ fullPath: string; mtimeMs: number; externalId: string }> = [];
    for (const file of allFiles) {
      if (file.mtimeMs < sinceMs) continue;
      if (candidateFiles.length >= remainingSlots) break;
      const baseName = path.basename(file.fullPath, '.jsonl');
      const uuidMatch = baseName.match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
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

      const raw = await safeReadHeadUtf8(file.fullPath, DISCOVER_READ_BYTES);
      const rows = parseJsonlLines(raw);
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
    const raw = await safeReadUtf8(filePath);
    return extractCodexTurns(parseJsonlLines(raw));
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
    return discoverAntigravityRoots(
      'antigravity',
      [
        { dir: joinRuntimePath(home, '.gemini', 'antigravity'), prefix: '', skipCliSource: true },
        {
          dir: joinRuntimePath(home, '.gemini', 'antigravity-insiders'),
          prefix: 'insiders-',
          skipCliSource: true,
        },
      ],
      options
    );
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
    return discoverAntigravityRoots(
      'antigravity_cli',
      [
        { dir: joinRuntimePath(home, '.gemini', 'antigravity-cli'), prefix: '' },
        { dir: joinRuntimePath(home, '.gemini', 'antigravity'), prefix: 'appcli-', cliOnly: true },
      ],
      options
    );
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
// 6. Cursor Adapter (参考 Magpie cursor.go + cursor_editor.go)
// 优先读 ~/.cursor/projects/*/agent-transcripts/**/*.jsonl + globalStorage cursorDiskKV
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

async function readCursorGlobalComposers(globalDbPath: string): Promise<
  Array<{ id: string; name: string; cwd: string; updatedMs: number }>
> {
  const conn = await openExternalSqliteReadOnly(globalDbPath);
  if (!conn) return [];
  try {
    // Indexed range scan matching Magpie cursor_editor.go
    const rows = (await conn.all(
      `SELECT value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' LIMIT 300`
    )) as Array<{ value: string }>;

    const out: Array<{ id: string; name: string; cwd: string; updatedMs: number }> = [];
    for (const r of rows) {
      try {
        const m = JSON.parse(r.value) as {
          composerId?: string;
          name?: string;
          lastUpdatedAt?: number;
          createdAt?: number;
          workspaceIdentifier?: { uri?: { fsPath?: string } };
        };
        if (!m.composerId) continue;
        out.push({
          id: m.composerId,
          name: (m.name || '').trim(),
          cwd: (m.workspaceIdentifier?.uri?.fsPath || '').trim(),
          updatedMs: Number(m.lastUpdatedAt || m.createdAt || 0),
        });
      } catch {}
    }
    return out;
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

export const cursorAdapter: LocalSessionAdapter = {
  agentType: 'cursor',
  async discover({ sinceMs, maxSessions }) {
    const cursorDataRoot = process.env.CURSOR_DATA_DIR?.trim()
      ? expandHome(process.env.CURSOR_DATA_DIR)
      : joinRuntimePath(getRuntimeHomeDir(), '.cursor');
    const globalDbPath = joinRuntimePath(getCursorConfigDir(), 'globalStorage', 'state.vscdb');
    const composers = await readCursorGlobalComposers(globalDbPath);
    const composerMap = new Map(composers.map((c) => [c.id, c]));

    // 1. Scan newer ~/.cursor/projects/*/agent-transcripts/**/*.jsonl
    const transcriptFiles = await walkFiles(
      path.join(cursorDataRoot, 'projects'),
      (fp, name) =>
        name.endsWith('.jsonl') &&
        fp.includes(`${path.sep}agent-transcripts${path.sep}`) &&
        !fp.includes(`${path.sep}subagents${path.sep}`),
      5,
      maxSessions * 2
    );

    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    for (const f of transcriptFiles) {
      if (f.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const id = path.basename(f.fullPath, '.jsonl');
      if (seen.has(id)) continue;

      const raw = await safeReadHeadUtf8(f.fullPath, DISCOVER_READ_BYTES);
      const turns = extractCursorTranscriptTurns(parseJsonlLines(raw));
      if (turns.length === 0) continue;
      seen.add(id);

      const meta = composerMap.get(id);
      sessions.push({
        agentType: 'cursor',
        externalId: id,
        filePath: f.fullPath,
        projectCwd: meta?.cwd || '',
        title: meta?.name || deriveTitle(turns, `Cursor · ${id.slice(0, 8)}`),
        messageCount: turns.length,
        updatedAt: new Date(Math.max(f.mtimeMs, meta?.updatedMs || 0)).toISOString(),
      });
    }

    return sessions;
  },
  async readTurns(filePath) {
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

export const opencodeAdapter: LocalSessionAdapter = {
  agentType: 'opencode',
  async discover({ sinceMs, maxSessions }) {
    const dbPath = getOpenCodeDbPath();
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
            [maxSessions]
          )) as Array<Record<string, unknown>>;

          for (const r of rows) {
            const id = String(r.id || '').trim();
            if (!id || seen.has(id)) continue;
            const rawUpdated = Number(r.time_updated || r.time_created || 0);
            const updatedMs = rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000;
            if (updatedMs > 0 && updatedMs < sinceMs) continue;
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
            [maxSessions]
          )) as Array<Record<string, unknown>>;

          for (const r of rows) {
            if (sessions.length >= maxSessions) break;
            const id = String(r.id || '').trim();
            if (!id || seen.has(id)) continue;
            const rawUpdated = Number(r.time_updated || r.time_created || 0);
            const updatedMs = rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000;
            if (updatedMs > 0 && updatedMs < sinceMs) continue;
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
        try {
          await conn.close();
        } catch {}
      }
    }

    const baseDir = path.join(getOpenCodeDataDir(), 'storage', 'session');
    const files = await walkFiles(baseDir, (_fp, name) => name.endsWith('.json'), 4, maxSessions * 2);

    const sessions: DiscoveredSession[] = [];
    for (const file of files) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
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
// 8. Cline / RooCode Adapter
// -----------------------------------------------------------------------------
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

    const sessions: DiscoveredSession[] = [];
    for (const file of files) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const turns = await this.readTurns(file.fullPath, '');
      if (turns.length === 0) continue;
      const taskId = path.basename(path.dirname(file.fullPath));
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
    return sessions;
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    const turns: TranscriptTurn[] = [];
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
          if (!role) continue;
          const rawText = extractTextFromContent(obj.content);
          const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
          if (!text) continue;
          turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
        }
      }
    } catch {}
    return turns;
  },
};

// -----------------------------------------------------------------------------
// 9. ZCode Adapter (~/.zcode/cli/db/db.sqlite，Windows 同样在 %USERPROFILE%\.zcode，过滤子会话)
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

      const rows = (await conn.all(
        `SELECT id, directory, title, time_created, time_updated
         FROM session
         WHERE (parent_id IS NULL OR parent_id = '')
           AND time_deleted IS NULL
         ORDER BY time_updated DESC
         LIMIT ?`,
        [maxSessions]
      )) as Array<Record<string, unknown>>;

      const sessions: DiscoveredSession[] = [];
      for (const r of rows) {
        const id = String(r.id || '').trim();
        if (!id) continue;
        const rawUpdated = Number(r.time_updated || r.time_created || 0);
        const updatedMs = rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000;
        if (updatedMs > 0 && updatedMs < sinceMs) continue;

        const msgCount = countMap.get(id) ?? 0;
        const title = String(r.title || '').trim();
        if (msgCount === 0 && !title) continue;

        sessions.push({
          agentType: 'zcode',
          externalId: id,
          filePath: dbPath,
          projectCwd: typeof r.directory === 'string' ? r.directory.trim() : '',
          title: title || `ZCode · ${id.slice(0, 10)}`,
          messageCount: msgCount || 1,
          updatedAt: new Date(updatedMs || Date.now()).toISOString(),
        });
      }
      return sessions;
    } catch {
      return [];
    } finally {
      if (conn) {
        try {
          await conn.close();
        } catch {}
      }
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
    } catch {
      return [];
    } finally {
      if (conn) {
        try {
          await conn.close();
        } catch {}
      }
    }
  },
};

// -----------------------------------------------------------------------------
// 10. T3 Code Adapter ($T3_HOME 或 ~/.t3/userdata/statev2.sqlite，跨 macOS / Windows，过滤子线程)
// -----------------------------------------------------------------------------
function getT3StateDbPath(): string {
  const envHome = process.env.T3_HOME?.trim();
  const base = envHome ? expandHome(envHome) : joinRuntimePath(getRuntimeHomeDir(), '.t3');
  return joinRuntimePath(base, 'userdata', 'statev2.sqlite');
}

export const t3CodeAdapter: LocalSessionAdapter = {
  agentType: 't3_code',
  async discover({ sinceMs, maxSessions }) {
    const dbPath = getT3StateDbPath();
    const conn = await openExternalSqliteReadOnly(dbPath);
    if (!conn) return [];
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

      const sessions: DiscoveredSession[] = [];
      for (const r of rows) {
        if (sessions.length >= maxSessions) break;
        const id = String(r.thread_id || '').trim();
        if (!id) continue;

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
      return sessions;
    } catch {
      return [];
    } finally {
      if (conn) {
        try {
          await conn.close();
        } catch {}
      }
    }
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
      if (conn) {
        try {
          await conn.close();
        } catch {}
      }
    }
  },
};

// -----------------------------------------------------------------------------
// 11. DeepSeek Harness Adapter (参考 Magpie dsh.go，兼容 macOS / Windows / Linux 与 zstd)
// 路径优先级：$DSH_HOME -> <appData>/DSH NEXT/home/desktop-next-location.json
//          -> <appData>/DSH Desktop/data-directory/state.json -> $DSH_DESKTOP_NEXT_HOME -> ~/.dsh
// 严格过滤 parentSession / delegationDepth > 0 / origin === 'subagent' 子会话
// -----------------------------------------------------------------------------
async function resolveDshDir(): Promise<string> {
  if (process.env.DSH_HOME?.trim()) {
    return expandHome(process.env.DSH_HOME);
  }
  const appData = getAppDataDir();
  if (appData) {
    try {
      const nextRaw = await fs.readFile(
        path.join(appData, 'DSH NEXT', 'home', 'desktop-next-location.json'),
        'utf8'
      );
      const parsed = JSON.parse(nextRaw) as { home?: string };
      if (parsed.home && path.isAbsolute(parsed.home)) {
        return path.normalize(parsed.home);
      }
    } catch {}
    try {
      const deskRaw = await fs.readFile(
        path.join(appData, 'DSH Desktop', 'data-directory', 'state.json'),
        'utf8'
      );
      const parsed = JSON.parse(deskRaw) as { version?: number; activeHome?: string };
      if (parsed.version === 1 && parsed.activeHome && path.isAbsolute(parsed.activeHome)) {
        return path.normalize(parsed.activeHome);
      }
    } catch {}
  }
  if (process.env.DSH_DESKTOP_NEXT_HOME?.trim()) {
    return expandHome(process.env.DSH_DESKTOP_NEXT_HOME);
  }
  return joinRuntimePath(getRuntimeHomeDir(), '.dsh');
}

const DSH_SESSION_FILE_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;

async function readDshFileText(filePath: string): Promise<string> {
  const st = await safeStat(filePath);
  if (!st || !st.isFile() || st.size > MAX_READ_BYTES) return '';
  if (filePath.endsWith('.zstd')) {
    const zstdFn = (zlib as unknown as { zstdDecompressSync?: (buf: Buffer) => Buffer })
      .zstdDecompressSync;
    if (typeof zstdFn !== 'function') return '';
    try {
      const buf = await fs.readFile(filePath);
      return zstdFn(buf).toString('utf8');
    } catch {
      return '';
    }
  }
  return safeReadUtf8(filePath);
}

function extractDshTurns(rows: Array<Record<string, unknown>>): {
  title: string;
  turns: TranscriptTurn[];
} {
  let title = '';
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const evType = String(row.type || '');
    const data = row.data as Record<string, unknown> | undefined;
    if (!data) continue;

    if (evType === 'session/title' && typeof data.title === 'string' && data.title.trim()) {
      title = data.title.trim();
      continue;
    }

    const tsMs = Number(row.time || 0);
    const ts = tsMs > 0 ? new Date(tsMs > 1e12 ? tsMs : tsMs * 1000).toISOString() : undefined;

    if (evType === 'user/message') {
      const src = data.source as { kind?: string } | undefined;
      if (src?.kind && src.kind !== 'user') continue;
      const rawText = extractTextFromContent(data.content ?? data.text);
      const text = cleanUserPromptNoise(rawText);
      if (!text) continue;
      turns.push({ index: turns.length, role: 'user', text: text.slice(0, 6000), timestamp: ts });
      continue;
    }

    if (evType === 'assistant/message') {
      const msg = data.message as Record<string, unknown> | undefined;
      const text = extractTextFromContent(msg?.content ?? data.content ?? data.text);
      if (!text) continue;
      turns.push({
        index: turns.length,
        role: 'assistant',
        text: text.slice(0, 6000),
        timestamp: ts,
      });
    }
  }
  return { title, turns };
}

export const deepseekHarnessAdapter: LocalSessionAdapter = {
  agentType: 'deepseek_harness',
  async discover({ sinceMs, maxSessions }) {
    const dshDir = await resolveDshDir();
    const sessionsRoot = path.join(dshDir, 'sessions');
    const found = await walkFiles(
      sessionsRoot,
      (_fp, name) => DSH_SESSION_FILE_RE.test(name),
      4,
      maxSessions * 3
    );
    if (found.length === 0) return [];

    const bestByDir = new Map<string, { fullPath: string; mtimeMs: number; ver: number }>();
    for (const f of found) {
      const dir = path.dirname(f.fullPath);
      const m = path.basename(f.fullPath).match(DSH_SESSION_FILE_RE);
      const ver = m?.[1] ? Number(m[1]) : 1;
      const prev = bestByDir.get(dir);
      if (!prev || ver > prev.ver || (ver === prev.ver && f.mtimeMs > prev.mtimeMs)) {
        bestByDir.set(dir, { fullPath: f.fullPath, mtimeMs: f.mtimeMs, ver });
      }
    }

    const candidates = Array.from(bestByDir.values()).sort((a, b) => b.mtimeMs - a.mtimeMs);
    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    for (const file of candidates) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;

      const raw = await readDshFileText(file.fullPath);
      if (!raw) continue;
      const rows = parseJsonlLines(raw);
      if (rows.length === 0) continue;

      const head = rows[0];
      if (
        (typeof head.parentSession === 'string' && head.parentSession.trim()) ||
        Number(head.delegationDepth || 0) > 0 ||
        head.origin === 'subagent'
      ) {
        continue;
      }

      const externalId =
        typeof head.id === 'string' && head.id.trim()
          ? head.id.trim()
          : path.basename(path.dirname(file.fullPath));
      if (seen.has(externalId)) continue;

      const { title, turns } = extractDshTurns(rows.slice(1));
      if (turns.length === 0 && !title) continue;
      seen.add(externalId);

      sessions.push({
        agentType: 'deepseek_harness',
        externalId,
        filePath: file.fullPath,
        projectCwd: typeof head.cwd === 'string' ? head.cwd.trim() : '',
        title: title || deriveTitle(turns, `DeepSeek Harness · ${externalId.slice(0, 10)}`),
        messageCount: turns.length,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    }

    return sessions;
  },
  async readTurns(filePath) {
    const raw = await readDshFileText(filePath);
    if (!raw) return [];
    const rows = parseJsonlLines(raw);
    return extractDshTurns(rows.slice(1)).turns;
  },
};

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
  cursor: cursorAdapter,
  opencode: opencodeAdapter,
  cline: clineAdapter,
};
