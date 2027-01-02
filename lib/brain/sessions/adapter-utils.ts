import fs from 'node:fs/promises';
import path from 'node:path';
import { expandRuntimeHome, getRuntimeHomeDir, getRuntimeTmpDir, joinRuntimePath } from '@/lib/runtime-paths';
import { isOnWslShare } from '@/lib/brain/sessions/wsl';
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

export const MAX_READ_BYTES = 16 * 1024 * 1024; // 16MB cap for full turn reading
export const DISCOVER_READ_BYTES = 1024 * 1024; // 1MB cap during discovery so large tool headers don't hide turns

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

export function getCachedDiscoveredFile(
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

export function setCachedDiscoveredFile(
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

export async function mapWithConcurrency<T, R>(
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

export async function safeStat(target: string) {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

export function expandHome(raw: string): string {
  return expandRuntimeHome(raw);
}

/** Electron app.getPath('appData') 等价目录（macOS / Windows / Linux） */
export function getAppDataDir(): string {
  const home = getRuntimeHomeDir();
  if (process.platform === 'darwin') {
    return joinRuntimePath(home, 'Library', 'Application Support');
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA?.trim() || joinRuntimePath(home, 'AppData', 'Roaming');
  }
  return process.env.XDG_CONFIG_HOME?.trim() || joinRuntimePath(home, '.config');
}

export function getLocalAppDataDir(): string {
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
export async function isSamePath(a: string, b: string): Promise<boolean> {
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

export async function safeReadUtf8(filePath: string, maxBytes = MAX_READ_BYTES): Promise<string> {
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

export async function safeReadHeadUtf8(filePath: string, maxBytes = DISCOVER_READ_BYTES): Promise<string> {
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

export function extractTextFromContent(content: unknown): string {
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

export function cleanUserPromptNoise(text: string): string {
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

export function deriveTitle(turns: TranscriptTurn[], fallback: string): string {
  const firstUser = turns.find((t) => t.role === 'user' && t.text.trim().length > 1);
  if (!firstUser) return fallback;
  const firstLine = firstUser.text.split('\n')[0].trim().replace(/\s+/g, ' ');
  return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
}

export function parseJsonlLines(raw: string): Array<Record<string, unknown>> {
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

export function fileUriToLocalPath(uri: string): string {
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

