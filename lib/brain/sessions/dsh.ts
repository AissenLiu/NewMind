import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getRuntimeHomeDir,
  joinRuntimePath,
} from '@/lib/runtime-paths';
import {
  decompressSingleZstdFrame,
  inspectZstdFrame,
  isPackedZstdPath,
  scanLinesStreaming,
  type ScanLinesOptions,
} from '@/lib/brain/sessions/zstd';

export { decompressSingleZstdFrame, inspectZstdFrame, isPackedZstdPath };

/**
 * DeepSeek Harness (dsh) 会话扫描与读取模块。
 *
 * 与 yetone/magpie 的 DSH 会话扫描设计保持一致：
 * - internal/sessions/dsh.go (DshDirIn / dshFiles / dshReadHead / dshCount)
 * - internal/sessions/frames.go (zstd 逐帧解析 + 半写入尾帧容错)
 * - internal/sessions/transcript_dsh.go (user/message, assistant/message, surfaceOp replace)
 * - internal/agent/dshdesktop.go (DataElement DSH Desktop 数据目录兜底)
 *
 * 关键跨平台与打包兼容性：
 * - 桌面端打包内嵌 Node.js 20.19.0（不含 Node 22.15+ 新增的 zlib.zstdDecompressSync），
 *   这里在原生 zstd 不可用时自动无缝回退纯 JS 的 fzstd，且按 zstd 帧逐帧解压，
 *   支持多帧拼接（DSH 每批事件追加一个帧）与正在写入时的半截尾帧容错。
 */

export const DSH_SESSION_FILE_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.(zstd|zst))?$/;

export interface DshSessionHead {
  type: string;
  version: number;
  id: string;
  cwd: string;
  createdAt: number;
  parentSession: string;
  delegationDepth: number;
  isSeeded: boolean;
  seedLength: number;
  origin: string;
}

export interface DshDiscoveredFile {
  fullPath: string;
  mtimeMs: number;
  size: number;
  ver: number;
}

export interface DshTurn {
  index: number;
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

export interface DshParsedSession {
  title: string;
  firstUserPrompt: string;
  turns: DshTurn[];
  lastEventMs: number;
}

export interface DshDirResolveOptions {
  platform?: NodeJS.Platform;
  home?: string;
  appData?: string;
  env?: Record<string, string | undefined>;
}

export type ScanDshLinesOptions = ScanLinesOptions;

function joinForPlatform(platform: NodeJS.Platform, ...segments: string[]): string {
  if (platform === process.platform) {
    return joinRuntimePath(...segments);
  }
  return platform === 'win32'
    ? path.win32.join(...segments)
    : path.posix.join(...segments);
}

function normalizeForPlatform(platform: NodeJS.Platform, target: string): string {
  if (platform === process.platform) {
    return path.normalize(target);
  }
  return platform === 'win32' ? path.win32.normalize(target) : path.posix.normalize(target);
}

/**
 * 与 Magpie piDesktopAbs 一致的平台绝对路径校验：
 * - Windows: 盘符绝对路径 (C:\... 或 C:/...) 或 UNC (\\server\... 或 //server/...)
 * - POSIX: 以 / 开头
 */
export function isPlatformAbsolutePath(platform: NodeJS.Platform, rawPath: string): boolean {
  const p = rawPath.trim();
  if (!p) return false;
  if (platform === 'win32') {
    return (
      /^[A-Za-z]:[\\/]/.test(p) ||
      p.startsWith('\\\\') ||
      p.startsWith('//')
    );
  }
  return p.startsWith('/');
}

export function expandHomeForPlatform(
  platform: NodeJS.Platform,
  home: string,
  rawPath: string
): string {
  const p = rawPath.trim();
  if (!p) return '';
  if (p === '~' && home) return home;
  if ((p.startsWith('~/') || p.startsWith('~\\')) && home) {
    return joinForPlatform(platform, home, p.slice(2));
  }
  return p;
}

/**
 * 与 Magpie PIDesktopAppData 一致的 Electron appData 目录推导。
 */
export function getElectronAppDataDir(
  platform: NodeJS.Platform = process.platform,
  home: string = getRuntimeHomeDir(),
  env: Record<string, string | undefined> = process.env
): string {
  if (platform === 'darwin') {
    return joinForPlatform(platform, home, 'Library', 'Application Support');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim();
    return appData || joinForPlatform(platform, home, 'AppData', 'Roaming');
  }
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return xdg || joinForPlatform(platform, home, '.config');
}

async function readJsonFileSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function readDshNextLocationDir(
  platform: NodeJS.Platform,
  appData: string
): Promise<string | null> {
  if (!appData) return null;
  const locPath = joinRuntimePath(appData, 'DSH NEXT', 'home', 'desktop-next-location.json');
  const parsed = await readJsonFileSafe<{ home?: unknown }>(locPath);
  if (typeof parsed?.home === 'string' && isPlatformAbsolutePath(platform, parsed.home)) {
    return normalizeForPlatform(platform, parsed.home.trim());
  }
  return null;
}

async function readDshDesktopStateDir(
  platform: NodeJS.Platform,
  appData: string
): Promise<string | null> {
  if (!appData) return null;
  const statePath = joinRuntimePath(appData, 'DSH Desktop', 'data-directory', 'state.json');
  const parsed = await readJsonFileSafe<{ version?: unknown; activeHome?: unknown }>(statePath);
  if (
    parsed?.version === 1 &&
    typeof parsed.activeHome === 'string' &&
    isPlatformAbsolutePath(platform, parsed.activeHome)
  ) {
    return normalizeForPlatform(platform, parsed.activeHome.trim());
  }
  return null;
}

/**
 * 精确对齐 Magpie internal/sessions/dsh.go 的 DshDirIn 优先级：
 * 1. $DSH_HOME
 * 2. <appData>/DSH NEXT/home/desktop-next-location.json
 * 3. <appData>/DSH Desktop/data-directory/state.json (version === 1)
 * 4. $DSH_DESKTOP_NEXT_HOME
 * 5. ~/.dsh
 */
export async function resolveDshDirIn(options: DshDirResolveOptions = {}): Promise<string> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? getRuntimeHomeDir();
  const appData = options.appData ?? getElectronAppDataDir(platform, home, env);

  const envDshHome = env.DSH_HOME?.trim();
  if (envDshHome) {
    return expandHomeForPlatform(platform, home, envDshHome);
  }

  if (appData) {
    const nextDir = await readDshNextLocationDir(platform, appData);
    if (nextDir) return nextDir;

    const desktopDir = await readDshDesktopStateDir(platform, appData);
    if (desktopDir) return desktopDir;
  }

  const envNextHome = env.DSH_DESKTOP_NEXT_HOME?.trim();
  if (envNextHome) {
    return expandHomeForPlatform(platform, home, envNextHome);
  }

  return joinForPlatform(platform, home, '.dsh');
}

async function safeStat(target: string) {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

async function isSameExistingPath(a: string, b: string): Promise<boolean> {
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
    return process.platform === 'win32'
      ? ra.toLowerCase() === rb.toLowerCase()
      : ra === rb;
  } catch {
    return false;
  }
}

/**
 * 收集所有可能存放 DeepSeek Harness 会话的根目录（去重、按 Magpie 优先级排序）：
 * - 主目录（DshDirIn 优先级）
 * - DSH NEXT / DSH Desktop 重定位目录
 * - DataElement DSH Desktop 目录（<appData>/dsh-desktop/harness，参考 Magpie dshdesktop.go）
 * - 默认 ~/.dsh（防止用户同时使用 CLI 与重定位桌面端时漏扫旧会话）
 */
export async function resolveDshCandidateDirs(
  options: DshDirResolveOptions = {}
): Promise<string[]> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? getRuntimeHomeDir();
  const appData = options.appData ?? getElectronAppDataDir(platform, home, env);

  const candidates: string[] = [];
  const push = (dir: string | null | undefined) => {
    const cleaned = dir?.trim();
    if (cleaned) candidates.push(cleaned);
  };

  push(await resolveDshDirIn({ platform, home, appData, env }));

  if (appData) {
    push(await readDshNextLocationDir(platform, appData));
    push(await readDshDesktopStateDir(platform, appData));
    push(joinForPlatform(platform, appData, 'dsh-desktop', 'harness'));
  }

  const envNextHome = env.DSH_DESKTOP_NEXT_HOME?.trim();
  if (envNextHome) {
    push(expandHomeForPlatform(platform, home, envNextHome));
  }
  push(joinForPlatform(platform, home, '.dsh'));

  const existing: string[] = [];
  for (const dir of candidates) {
    const st = await safeStat(dir);
    if (!st || !st.isDirectory()) continue;
    let dup = false;
    for (const prev of existing) {
      if (await isSameExistingPath(prev, dir)) {
        dup = true;
        break;
      }
    }
    if (!dup) existing.push(dir);
  }
  return existing;
}

export async function scanDshFileLines(
  filePath: string,
  onLine: (line: string) => boolean | void,
  options: ScanDshLinesOptions = {}
): Promise<void> {
  return scanLinesStreaming(filePath, onLine, options);
}

// -----------------------------------------------------------------------------
// 会话头缓存（参考 Magpie dshHeads）
// -----------------------------------------------------------------------------
const globalForDshHeadCache = globalThis as unknown as {
  __newmindDshHeadCache?: Map<string, DshSessionHead>;
};

function getDshHeadCache(): Map<string, DshSessionHead> {
  if (!globalForDshHeadCache.__newmindDshHeadCache) {
    globalForDshHeadCache.__newmindDshHeadCache = new Map();
  }
  return globalForDshHeadCache.__newmindDshHeadCache;
}

export async function readDshSessionHead(
  filePath: string,
  options: ScanDshLinesOptions = {}
): Promise<DshSessionHead | null> {
  const cache = getDshHeadCache();
  let cacheKey: string | null = null;
  if (!options.forceJsZstdFallback) {
    try {
      const st = await fs.stat(filePath);
      cacheKey = `${filePath}:${st.mtimeMs}:${st.size}`;
      const hit = cache.get(cacheKey);
      if (hit) {
        cache.delete(cacheKey);
        cache.set(cacheKey, hit);
        return hit;
      }
    } catch {
      return null;
    }
  }

  let head: DshSessionHead | null = null;
  await scanDshFileLines(
    filePath,
    (line) => {
      if (!line.startsWith('{')) return false;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj.type === 'session') {
          head = {
            type: 'session',
            version: Number(obj.version || 0),
            id: typeof obj.id === 'string' ? obj.id.trim() : '',
            cwd: typeof obj.cwd === 'string' ? obj.cwd.trim() : '',
            createdAt: Number(obj.createdAt || 0),
            parentSession: typeof obj.parentSession === 'string' ? obj.parentSession.trim() : '',
            delegationDepth: Number(obj.delegationDepth || 0),
            isSeeded: Boolean(obj.isSeeded),
            seedLength: Number(obj.seedLength || 0),
            origin: typeof obj.origin === 'string' ? obj.origin.trim() : '',
          };
        }
      } catch {
        head = null;
      }
      return false; // 只读第 1 行 header，立刻停止
    },
    options
  );

  // 仅缓存有效会话头，避免写入中途读到空/半截行永久污染缓存
  if (!options.forceJsZstdFallback && cacheKey && head) {
    if (cache.size >= 4000) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(cacheKey, head);
  }
  return head;
}

/**
 * 对应 Magpie internal/sessions/dsh.go 的子 Agent 判定：
 * - delegationDepth > 0 或 origin === 'subagent' 才是子会话
 * - 用户主动 fork 的会话（isSeeded: true, delegationDepth: 0，即便带有 parentSession）保留为主会话
 */
export function isDshSubagentHead(head: DshSessionHead): boolean {
  return head.delegationDepth > 0 || head.origin === 'subagent';
}

// -----------------------------------------------------------------------------
// 直接目录扫描（对应 Magpie dshFiles(): <dshDir>/sessions/*/*，无提前截断漏扫）
// -----------------------------------------------------------------------------
async function pickBestDshFileInDir(dirPath: string): Promise<DshDiscoveredFile | null> {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }

  let best: DshDiscoveredFile | null = null;
  for (const e of entries) {
    const m = e.name.match(DSH_SESSION_FILE_RE);
    if (!m) continue;
    const fullPath = path.join(dirPath, e.name);
    const st = await safeStat(fullPath);
    if (!st || !st.isFile()) continue;

    // 对应 Magpie: session.jsonl -> 0, session.v1.jsonl -> 1, session.v4.jsonl.zstd -> 4
    const ver = m[1] ? Number(m[1]) : 0;
    if (!best || ver > best.ver || (ver === best.ver && st.mtimeMs > best.mtimeMs)) {
      best = {
        fullPath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        ver,
      };
    }
  }
  return best;
}

async function runConcurrent<T, R>(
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

/**
 * 枚举指定 DSH 根目录下的所有会话目录并选出最新代际文件，
 * 精确对齐 Magpie dshFiles() 的 `<dshDir>/sessions/<project>/<sessionId>/` 结构，
 * 同时兼容扁平 `<dshDir>/sessions/<sessionId>/` 目录，且不在排序前做截断。
 */
export async function discoverDshSessionFilesInRoots(
  dshRoots: string[]
): Promise<DshDiscoveredFile[]> {
  const sessionDirs: string[] = [];

  for (const root of dshRoots) {
    const sessionsRoot = path.join(root, 'sessions');
    let projectEntries;
    try {
      projectEntries = await fs.readdir(sessionsRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    const level1Dirs: string[] = [];
    for (const pe of projectEntries) {
      if (pe.isDirectory() || pe.isSymbolicLink()) {
        level1Dirs.push(path.join(sessionsRoot, pe.name));
      }
    }

    await runConcurrent(level1Dirs, 16, async (projDir) => {
      let childEntries;
      try {
        childEntries = await fs.readdir(projDir, { withFileTypes: true });
      } catch {
        return;
      }

      let hasDirectSessionFile = false;
      for (const ce of childEntries) {
        if (DSH_SESSION_FILE_RE.test(ce.name)) {
          hasDirectSessionFile = true;
        } else if (ce.isDirectory() || ce.isSymbolicLink()) {
          sessionDirs.push(path.join(projDir, ce.name));
        }
      }
      if (hasDirectSessionFile) {
        sessionDirs.push(projDir);
      }
    });
  }

  const picked = await runConcurrent(sessionDirs, 24, (dir) => pickBestDshFileInDir(dir));
  const files = picked.filter((f): f is DshDiscoveredFile => Boolean(f));
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

// -----------------------------------------------------------------------------
// 事件与正文提取（对齐 Magpie dsh.go + transcript_dsh.go）
// -----------------------------------------------------------------------------
function normalizeEpochMs(raw: unknown): number {
  const n = Number(raw || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e12 ? n : n * 1000;
}

function extractDshContentText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      if (item.trim()) parts.push(item.trim());
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const t = String(obj.type || '');
      if (
        t === 'tool_use' ||
        t === 'tool_result' ||
        t === 'tool-call' ||
        t === 'tool-result' ||
        t === 'thinking' ||
        t === 'reasoning'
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

function isSurfaceOpReplace(surfaceOp: unknown): boolean {
  return (
    Boolean(surfaceOp) &&
    typeof surfaceOp === 'object' &&
    (surfaceOp as { op?: unknown }).op === 'replace'
  );
}

/**
 * 一次流式扫描提取 DSH 会话标题、首句用户输入与清洗后对话轮次。
 */
export async function parseDshSessionFile(
  filePath: string,
  options: ScanDshLinesOptions & { cleanUserText?: (raw: string) => string } = {}
): Promise<{ head: DshSessionHead | null; parsed: DshParsedSession }> {
  let head: DshSessionHead | null = null;
  let lineNo = 0;
  let title = '';
  let firstUserPrompt = '';
  let lastEventMs = 0;
  const turns: DshTurn[] = [];
  const cleanUser = options.cleanUserText ?? ((raw: string) => raw.trim());

  await scanDshFileLines(
    filePath,
    (line) => {
      if (!line.startsWith('{')) return;
      if (lineNo === 0) {
        lineNo++;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (obj.type !== 'session') {
            return false;
          }
          head = {
            type: 'session',
            version: Number(obj.version || 0),
            id: typeof obj.id === 'string' ? obj.id.trim() : '',
            cwd: typeof obj.cwd === 'string' ? obj.cwd.trim() : '',
            createdAt: Number(obj.createdAt || 0),
            parentSession: typeof obj.parentSession === 'string' ? obj.parentSession.trim() : '',
            delegationDepth: Number(obj.delegationDepth || 0),
            isSeeded: Boolean(obj.isSeeded),
            seedLength: Number(obj.seedLength || 0),
            origin: typeof obj.origin === 'string' ? obj.origin.trim() : '',
          };
          const createdMs = normalizeEpochMs(head.createdAt);
          if (createdMs > lastEventMs) lastEventMs = createdMs;
        } catch {
          return false;
        }
        return;
      }
      lineNo++;

      // 快速字面量预筛选（对应 Magpie dshWant / dshSpoken），跳过海量工具/流式事件 JSON 解析
      const isTitle = line.includes('"session/title"');
      const isUser = !isTitle && line.includes('"user/message"');
      const isAssistant = !isTitle && !isUser && line.includes('"assistant/message"');
      if (!isTitle && !isUser && !isAssistant) return;

      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      const evType = String(row.type || '');
      const data = row.data as Record<string, unknown> | undefined;
      if (!data) return;

      const tsMs = normalizeEpochMs(row.time);
      if (tsMs > lastEventMs) lastEventMs = tsMs;
      const ts = tsMs > 0 ? new Date(tsMs).toISOString() : undefined;

      if (evType === 'session/title') {
        if (typeof data.title === 'string' && data.title.trim()) {
          title = data.title.trim();
        }
        return;
      }

      // 对应 Magpie transcript_dsh.go: surfaceOp.op === "replace"（如上下文压缩替换）跳过重复正文的非 context 内容
      if (isSurfaceOpReplace(row.surfaceOp)) {
        return;
      }

      if (evType === 'user/message') {
        const src = data.source as { kind?: string; form?: string } | undefined;
        const kind = typeof src?.kind === 'string' ? src.kind : '';
        const form = typeof src?.form === 'string' ? src.form : '';
        const isPrimaryUser = !kind || kind === 'user';
        const isRelayed =
          form === 'relay' || kind === 'im' || kind === 'agent-message' || kind === 'team-message';
        if (!isPrimaryUser && !isRelayed) {
          return;
        }

        const rawText = extractDshContentText(data.content ?? data.text);
        const text = cleanUser(rawText);
        if (!text) return;

        if (isPrimaryUser && !firstUserPrompt) {
          firstUserPrompt = text;
        }
        turns.push({
          index: turns.length,
          role: 'user',
          text: text.slice(0, 6000),
          timestamp: ts,
        });
        return;
      }

      if (evType === 'assistant/message') {
        const msg = data.message as Record<string, unknown> | undefined;
        const text = extractDshContentText(msg?.content ?? data.content ?? data.text);
        if (!text) return;
        turns.push({
          index: turns.length,
          role: 'assistant',
          text: text.slice(0, 6000),
          timestamp: ts,
        });
      }
    },
    options
  );

  return {
    head,
    parsed: {
      title,
      firstUserPrompt,
      turns,
      lastEventMs,
    },
  };
}
