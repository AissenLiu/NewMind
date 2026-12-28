import fs from 'node:fs/promises';
import path from 'node:path';
import {
  expandRuntimeHome,
  getRuntimeHomeDir,
  joinRuntimePath,
} from '@/lib/runtime-paths';
import { getRunningWslHomes, joinWslPath } from '@/lib/brain/sessions/wsl';
import { scanLinesStreaming } from '@/lib/brain/sessions/zstd';
import type {
  DiscoveredSession,
  ExternalSqliteConn,
  LocalSessionAdapter,
  TranscriptTurn,
} from '@/lib/brain/sessions/adapters';

export interface ExtraAdapterDeps {
  safeStat: (target: string) => Promise<{ isFile(): boolean; isDirectory(): boolean; mtimeMs: number; size: number } | null>;
  isSamePath: (a: string, b: string) => Promise<boolean>;
  walkFiles: (
    rootDir: string,
    predicate: (fullPath: string, name: string) => boolean,
    maxDepth?: number,
    maxFiles?: number
  ) => Promise<Array<{ fullPath: string; mtimeMs: number }>>;
  mapWithConcurrency: <T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>) => Promise<R[]>;
  extractTextFromContent: (content: unknown) => string;
  cleanUserPromptNoise: (text: string) => string;
  deriveTitle: (turns: TranscriptTurn[], fallback: string) => string;
  getCachedDiscoveredFile: (
    cacheKey: string,
    mtimeMs: number
  ) => { hit: true; session: DiscoveredSession | null } | { hit: false };
  setCachedDiscoveredFile: (
    cacheKey: string,
    mtimeMs: number,
    session: DiscoveredSession | null
  ) => void;
  openExternalSqliteReadOnly: (dbPath: string) => Promise<ExternalSqliteConn | null>;
  extractClaudeTurns: (rows: Array<Record<string, unknown>>) => TranscriptTurn[];
  parseJsonlLines: (raw: string) => Array<Record<string, unknown>>;
  safeReadUtf8: (filePath: string, maxBytes?: number) => Promise<string>;
  safeReadHeadUtf8: (filePath: string, maxBytes?: number) => Promise<string>;
}

function normalizeEpochMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) return asNum > 1e12 ? asNum : asNum * 1000;
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function stripJsoncComments(raw: string): string {
  const src = raw.replace(/^\uFEFF/, '');
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function formatShortTitle(raw: string): string {
  const line = raw.split('\n')[0].trim().replace(/\s+/g, ' ');
  if (!line) return '';
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

// =============================================================================
// 1. Kimi Code Adapter (对齐 Magpie kimi.go + calls_kimi.go + transcript_kimi.go)
// =============================================================================
function getKimiCodeDir(): string {
  if (process.env.KIMI_CODE_HOME?.trim()) {
    return expandRuntimeHome(process.env.KIMI_CODE_HOME);
  }
  return joinRuntimePath(getRuntimeHomeDir(), '.kimi-code');
}

async function readKimiSessionIndex(rootDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const indexPath = path.join(rootDir, 'session_index.jsonl');
  await scanLinesStreaming(
    indexPath,
    (line) => {
      if (!line.startsWith('{')) return;
      try {
        const obj = JSON.parse(line) as { sessionId?: string; workDir?: string };
        if (obj.sessionId && obj.workDir) {
          map.set(obj.sessionId.trim(), obj.workDir.trim());
        }
      } catch {}
    },
    { maxDecompressedBytes: 4 * 1024 * 1024 }
  );
  return map;
}

async function parseKimiWireTurns(
  wirePath: string,
  deps: ExtraAdapterDeps,
  maxBytes?: number
): Promise<TranscriptTurn[]> {
  const turns: TranscriptTurn[] = [];
  let pendingAssistantChunks: string[] = [];
  let pendingAssistantTs: string | undefined;

  const flushAssistant = () => {
    if (pendingAssistantChunks.length === 0) return;
    const text = pendingAssistantChunks.join('').trim();
    pendingAssistantChunks = [];
    const ts = pendingAssistantTs;
    pendingAssistantTs = undefined;
    if (!text) return;
    turns.push({
      index: turns.length,
      role: 'assistant',
      text: text.slice(0, 6000),
      timestamp: ts,
    });
  };

  await scanLinesStreaming(
    wirePath,
    (line) => {
      if (!line.startsWith('{')) return;
      if (
        !line.includes('"turn.prompt"') &&
        !line.includes('"turn.steer"') &&
        !line.includes('"content.part"') &&
        !line.includes('"context.append_message"')
      ) {
        return;
      }

      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(row.type || '');
      const tsMs = normalizeEpochMs(row.time);
      const ts = tsMs > 0 ? new Date(tsMs).toISOString() : undefined;

      // 协议 1.4 / 1.5：用户输入与中途引导
      if (type === 'turn.prompt' || type === 'turn.steer') {
        const origin = row.origin as { kind?: string } | undefined;
        if (type === 'turn.prompt' && origin?.kind && origin.kind !== 'user') {
          return;
        }
        flushAssistant();
        const rawText = deps.extractTextFromContent(row.input);
        const text = deps.cleanUserPromptNoise(rawText);
        if (text) {
          turns.push({ index: turns.length, role: 'user', text: text.slice(0, 6000), timestamp: ts });
        }
        return;
      }

      // 协议 1.4 / 1.5：模型回复文本块（合并连续流式片段）
      const event = row.event as { type?: string; part?: { type?: string; text?: string } } | undefined;
      if (event?.type === 'content.part' && event.part?.type === 'text' && typeof event.part.text === 'string') {
        if (!pendingAssistantTs && ts) pendingAssistantTs = ts;
        pendingAssistantChunks.push(event.part.text);
        return;
      }

      // 协议 1.0（从旧 Python kimi-cli 迁移的会话）：仅无 time 字段的 context.append_message 才读取，避免与 1.4/1.5 重复
      if (type === 'context.append_message' && !row.time) {
        flushAssistant();
        const msg = row.message as { role?: string; content?: unknown } | undefined;
        const role = msg?.role === 'user' ? 'user' : msg?.role === 'assistant' ? 'assistant' : null;
        if (!role) return;
        const rawText = deps.extractTextFromContent(msg?.content);
        const text = role === 'user' ? deps.cleanUserPromptNoise(rawText) : rawText;
        if (text) {
          turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
        }
      }
    },
    maxBytes ? { maxDecompressedBytes: maxBytes } : undefined
  );

  flushAssistant();
  return turns;
}

// =============================================================================
// 2. Qoder & Qoder CN Adapters (对齐 Magpie qoder.go，兼容 Claude Code JSONL 格式)
// =============================================================================
function getQoderDir(isCn: boolean): string {
  const envVal = isCn ? process.env.QODERCN_CONFIG_DIR?.trim() : process.env.QODER_CONFIG_DIR?.trim();
  if (envVal) return expandRuntimeHome(envVal);
  return joinRuntimePath(getRuntimeHomeDir(), isCn ? '.qoder-cn' : '.qoder');
}

async function discoverClaudeFormatProjects(
  agentType: 'qoder' | 'qoder_cn',
  label: string,
  projectsRoot: string,
  deps: ExtraAdapterDeps,
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const files = await deps.walkFiles(
    projectsRoot,
    (fp, name) =>
      name.endsWith('.jsonl') &&
      !name.startsWith('agent-') &&
      !fp.includes(`${path.sep}subagents${path.sep}`),
    4,
    options.maxSessions * 2
  );
  if (files.length === 0) return [];

  const recent = files.filter((f) => f.mtimeMs >= options.sinceMs).slice(0, options.maxSessions * 2);
  const parsed = await deps.mapWithConcurrency(recent, 10, async (file): Promise<DiscoveredSession | null> => {
    const cacheKey = `${agentType}:${file.fullPath}`;
    const cached = deps.getCachedDiscoveredFile(cacheKey, file.mtimeMs);
    if (cached.hit) return cached.session;

    const externalId = path.basename(file.fullPath, '.jsonl');
    const raw = await deps.safeReadHeadUtf8(file.fullPath, 1024 * 1024);
    const rows = deps.parseJsonlLines(raw);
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

    const turns = deps.extractClaudeTurns(rows);
    const session: DiscoveredSession | null =
      turns.length === 0 && !customTitle && !aiTitle && !summaryTitle
        ? null
        : {
            agentType,
            externalId,
            filePath: file.fullPath,
            projectCwd: cwd,
            title:
              customTitle ||
              aiTitle ||
              summaryTitle ||
              deps.deriveTitle(turns, `${label} · ${externalId.slice(0, 8)}`),
            messageCount: turns.length || 1,
            updatedAt: new Date(file.mtimeMs).toISOString(),
          };
    deps.setCachedDiscoveredFile(cacheKey, file.mtimeMs, session);
    return session;
  });

  const sessions: DiscoveredSession[] = [];
  const seen = new Set<string>();
  for (const s of parsed) {
    if (!s || seen.has(s.externalId)) continue;
    seen.add(s.externalId);
    sessions.push(s);
    if (sessions.length >= options.maxSessions) break;
  }
  return sessions;
}

// =============================================================================
// 3. Pi / PI-Desktop Adapter (对齐 Magpie pi.go + pidesktop_titles.go)
// =============================================================================
function getPiAgentDir(): string {
  if (process.env.PI_CODING_AGENT_DIR?.trim()) {
    return expandRuntimeHome(process.env.PI_CODING_AGENT_DIR);
  }
  return joinRuntimePath(getRuntimeHomeDir(), '.pi', 'agent');
}

async function getPiCustomSessionDir(piDir: string): Promise<string> {
  if (process.env.PI_CODING_AGENT_SESSION_DIR?.trim()) {
    return expandRuntimeHome(process.env.PI_CODING_AGENT_SESSION_DIR);
  }
  try {
    const raw = await fs.readFile(path.join(piDir, 'settings.json'), 'utf8');
    const parsed = JSON.parse(stripJsoncComments(raw)) as { sessionDir?: string };
    if (typeof parsed.sessionDir === 'string' && parsed.sessionDir.trim()) {
      return expandRuntimeHome(parsed.sessionDir);
    }
  } catch {}
  return '';
}

function piFileIdFromName(filePath: string): string {
  const base = path.basename(filePath);
  if (!base.endsWith('.jsonl')) return '';
  const stem = base.slice(0, -6);
  const idx = stem.indexOf('_');
  if (idx === -1 || idx + 1 >= stem.length) return '';
  return stem.slice(idx + 1);
}

async function readPiDesktopTitles(deps: ExtraAdapterDeps): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const home = getRuntimeHomeDir();
  const appData =
    process.platform === 'darwin'
      ? joinRuntimePath(home, 'Library', 'Application Support')
      : process.platform === 'win32'
      ? process.env.APPDATA?.trim() || joinRuntimePath(home, 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME?.trim() || joinRuntimePath(home, '.config');

  const candidateDbs = [
    joinRuntimePath(appData, 'pi-desktop', 'pi.sqlite'),
    joinRuntimePath(appData, 'PI-Desktop', 'pi.sqlite'),
  ];

  for (const dbPath of candidateDbs) {
    const conn = await deps.openExternalSqliteReadOnly(dbPath);
    if (!conn) continue;
    try {
      const rows = (await conn.all(
        `SELECT id, title FROM sessions WHERE deleted_at IS NULL AND title != ''`
      )) as Array<{ id: string; title: string }>;
      for (const r of rows) {
        if (r.id && r.title) map.set(String(r.id).trim(), String(r.title).trim());
      }
      break;
    } catch {
      // ignore
    } finally {
      await conn.close().catch(() => {});
    }
  }
  return map;
}

async function parsePiSessionFile(
  filePath: string,
  deps: ExtraAdapterDeps,
  maxBytes?: number
): Promise<{ id: string; cwd: string; title: string; turns: TranscriptTurn[] }> {
  let id = '';
  let cwd = '';
  let title = '';
  const turns: TranscriptTurn[] = [];

  await scanLinesStreaming(
    filePath,
    (line) => {
      if (!line.startsWith('{')) return;
      if (
        !line.includes('"type":"session"') &&
        !line.includes('"type": "session"') &&
        !line.includes('"session_info"') &&
        !line.includes('"title_change"') &&
        !line.includes('"role":"user"') &&
        !line.includes('"role": "user"') &&
        !line.includes('"role":"assistant"') &&
        !line.includes('"role": "assistant"')
      ) {
        return;
      }

      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(row.type || '');
      if (type === 'session') {
        if (!id && typeof row.id === 'string' && row.id.trim()) id = row.id.trim();
        if (!cwd && typeof row.cwd === 'string' && row.cwd.trim()) cwd = row.cwd.trim();
        if (typeof row.title === 'string' && row.title.trim()) title = row.title.trim();
        return;
      }
      if (type === 'session_info' && typeof row.name === 'string' && row.name.trim()) {
        title = row.name.trim();
        return;
      }
      if (type === 'title_change' && typeof row.title === 'string' && row.title.trim()) {
        title = row.title.trim();
        return;
      }

      const msg = (row.message as Record<string, unknown> | undefined) ?? row;
      const role = msg.role === 'user' ? 'user' : msg.role === 'assistant' ? 'assistant' : null;
      if (!role) return;

      const rawText = deps.extractTextFromContent(msg.content);
      const text = role === 'user' ? deps.cleanUserPromptNoise(rawText) : rawText;
      if (!text) return;

      const tsMs = normalizeEpochMs(row.timestamp ?? msg.timestamp);
      turns.push({
        index: turns.length,
        role,
        text: text.slice(0, 6000),
        timestamp: tsMs > 0 ? new Date(tsMs).toISOString() : undefined,
      });
    },
    maxBytes ? { maxDecompressedBytes: maxBytes } : undefined
  );

  return { id, cwd, title, turns };
}

// =============================================================================
// 4. Factory Droid Adapter (对齐 Magpie droid.go + transcript_droid.go)
// =============================================================================
function getFactorySessionsDir(): string {
  const override = process.env.FACTORY_HOME_OVERRIDE?.trim();
  const home = override ? expandRuntimeHome(override) : getRuntimeHomeDir();
  return joinRuntimePath(home, '.factory', 'sessions');
}

const DROID_STRIP_TAG_RE =
  /<(system-reminder|system-notification|remote-delegation-instructions|user-delegation-instructions|slack-thread|slack-image-manifest)>[\s\S]*?<\/\1>/gi;

function cleanDroidUserText(raw: string, cleanUserPromptNoise: (s: string) => string): string {
  return cleanUserPromptNoise(raw.replace(DROID_STRIP_TAG_RE, '').trim());
}

async function parseDroidSessionFile(
  filePath: string,
  deps: ExtraAdapterDeps,
  maxBytes?: number
): Promise<{
  id: string;
  cwd: string;
  title: string;
  isSubagent: boolean;
  turns: TranscriptTurn[];
}> {
  let id = '';
  let cwd = '';
  let title = '';
  let isSubagent = false;
  let sawStart = false;
  const turns: TranscriptTurn[] = [];

  await scanLinesStreaming(
    filePath,
    (line) => {
      if (!line.startsWith('{')) return;

      if (!sawStart && line.includes('"session_start"')) {
        try {
          const s = JSON.parse(line) as {
            type?: string;
            id?: string;
            title?: string;
            cwd?: string;
            lastCwd?: string;
            callingSessionId?: string;
          };
          if (s.type === 'session_start') {
            sawStart = true;
            id = (s.id || '').trim();
            title = (s.title || '').trim();
            cwd = (s.lastCwd || s.cwd || '').trim();
            const calling = (s.callingSessionId || '').trim();
            if (calling && calling !== id) {
              isSubagent = true;
              return false;
            }
            return;
          }
        } catch {}
      }

      if (!line.includes('"message"')) return;
      let row: {
        type?: string;
        timestamp?: string;
        message?: {
          role?: string;
          content?: unknown;
          visibility?: string;
          isUserVisible?: boolean;
          hiddenFromUserViews?: boolean;
          hookEventName?: string;
        };
      };
      try {
        row = JSON.parse(line);
      } catch {
        return;
      }
      if (row.type !== 'message' || !row.message) return;
      const m = row.message;
      const role = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : null;
      if (!role) return;

      if (
        m.hiddenFromUserViews ||
        m.visibility === 'llm_only' ||
        m.hookEventName ||
        m.isUserVisible === false
      ) {
        return;
      }

      const rawText = deps.extractTextFromContent(m.content);
      const text =
        role === 'user' ? cleanDroidUserText(rawText, deps.cleanUserPromptNoise) : rawText;
      if (!text) return;

      const tsMs = normalizeEpochMs(row.timestamp);
      turns.push({
        index: turns.length,
        role,
        text: text.slice(0, 6000),
        timestamp: tsMs > 0 ? new Date(tsMs).toISOString() : undefined,
      });
    },
    maxBytes ? { maxDecompressedBytes: maxBytes } : undefined
  );

  return { id, cwd, title, isSubagent, turns };
}

export function createExtraSessionAdapters(deps: ExtraAdapterDeps): {
  kimi: LocalSessionAdapter;
  qoder: LocalSessionAdapter;
  qoder_cn: LocalSessionAdapter;
  pi: LocalSessionAdapter;
  droid: LocalSessionAdapter;
} {
  const kimi: LocalSessionAdapter = {
    agentType: 'kimi',
    async discover({ sinceMs, maxSessions }) {
      const roots = [getKimiCodeDir()];
      const wslHomes = await getRunningWslHomes();
      for (const w of wslHomes) {
        roots.push(joinWslPath(w.windowsHome, '.kimi-code'));
      }

      const wireEntries: Array<{ root: string; fullPath: string; mtimeMs: number }> = [];
      for (const root of roots) {
        const sessionsRoot = path.join(root, 'sessions');
        const found = await deps.walkFiles(
          sessionsRoot,
          (fp, name) =>
            name === 'wire.jsonl' && path.basename(path.dirname(fp)) === 'main',
          5,
          maxSessions * 2
        );
        for (const f of found) {
          wireEntries.push({ root, fullPath: f.fullPath, mtimeMs: f.mtimeMs });
        }
      }
      if (wireEntries.length === 0) return [];
      wireEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);

      const indexByRoot = new Map<string, Map<string, string>>();
      const uniqueRoots = Array.from(new Set(wireEntries.map((w) => w.root)));
      await Promise.all(
        uniqueRoots.map(async (r) => {
          indexByRoot.set(r, await readKimiSessionIndex(r));
        })
      );

      const parsed = await deps.mapWithConcurrency(
        wireEntries.slice(0, maxSessions * 2),
        10,
        async (entry): Promise<DiscoveredSession | null> => {
          const sessionDir = path.dirname(path.dirname(path.dirname(entry.fullPath)));
          const externalId = path.basename(sessionDir);
          const statePath = path.join(sessionDir, 'state.json');
          const stateStat = await deps.safeStat(statePath);
          const mtimeMs = Math.max(entry.mtimeMs, stateStat?.mtimeMs || 0);
          if (mtimeMs < sinceMs) return null;

          const cacheKey = `kimi:${entry.fullPath}`;
          const cached = deps.getCachedDiscoveredFile(cacheKey, mtimeMs);
          if (cached.hit) return cached.session;

          let state: {
            title?: string;
            customTitle?: string;
            cwd?: string;
            workDir?: string;
            updatedAt?: unknown;
            createdAt?: unknown;
          } | null = null;
          try {
            state = JSON.parse(await fs.readFile(statePath, 'utf8'));
          } catch {}

          const turns = await parseKimiWireTurns(entry.fullPath, deps, 2 * 1024 * 1024);
          const cwd =
            (typeof state?.cwd === 'string' && state.cwd.trim()) ||
            (typeof state?.workDir === 'string' && state.workDir.trim()) ||
            indexByRoot.get(entry.root)?.get(externalId) ||
            '';
          const rawTitle =
            (typeof state?.customTitle === 'string' && state.customTitle.trim()) ||
            (typeof state?.title === 'string' && state.title.trim()) ||
            '';

          if (turns.length === 0 && !rawTitle) {
            deps.setCachedDiscoveredFile(cacheKey, mtimeMs, null);
            return null;
          }

          const updatedMs = Math.max(
            mtimeMs,
            normalizeEpochMs(state?.updatedAt),
            normalizeEpochMs(state?.createdAt)
          );
          const session: DiscoveredSession = {
            agentType: 'kimi',
            externalId,
            filePath: entry.fullPath,
            projectCwd: cwd,
            title:
              formatShortTitle(rawTitle) ||
              deps.deriveTitle(turns, `Kimi Code · ${externalId.slice(0, 10)}`),
            messageCount: turns.length || 1,
            updatedAt: new Date(updatedMs).toISOString(),
          };
          deps.setCachedDiscoveredFile(cacheKey, mtimeMs, session);
          return session;
        }
      );

      const sessions: DiscoveredSession[] = [];
      const seen = new Set<string>();
      for (const s of parsed) {
        if (!s || seen.has(s.externalId)) continue;
        seen.add(s.externalId);
        sessions.push(s);
        if (sessions.length >= maxSessions) break;
      }
      sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return sessions;
    },
    async readTurns(filePath) {
      if (!filePath) return [];
      return parseKimiWireTurns(filePath, deps);
    },
  };

  const qoder: LocalSessionAdapter = {
    agentType: 'qoder',
    async discover(options) {
      return discoverClaudeFormatProjects(
        'qoder',
        'Qoder',
        path.join(getQoderDir(false), 'projects'),
        deps,
        options
      );
    },
    async readTurns(filePath) {
      const raw = await deps.safeReadUtf8(filePath);
      return deps.extractClaudeTurns(deps.parseJsonlLines(raw));
    },
  };

  const qoder_cn: LocalSessionAdapter = {
    agentType: 'qoder_cn',
    async discover(options) {
      const intlDir = getQoderDir(false);
      const cnDir = getQoderDir(true);
      if (await deps.isSamePath(intlDir, cnDir)) return [];
      return discoverClaudeFormatProjects(
        'qoder_cn',
        'Qoder CN',
        path.join(cnDir, 'projects'),
        deps,
        options
      );
    },
    async readTurns(filePath) {
      const raw = await deps.safeReadUtf8(filePath);
      return deps.extractClaudeTurns(deps.parseJsonlLines(raw));
    },
  };

  const pi: LocalSessionAdapter = {
    agentType: 'pi',
    async discover({ sinceMs, maxSessions }) {
      const mainDir = getPiAgentDir();
      const customSessionDir = await getPiCustomSessionDir(mainDir);
      const searchDirs: Array<{ dir: string; maxDepth: number }> = [
        { dir: path.join(mainDir, 'sessions'), maxDepth: 2 },
      ];
      if (customSessionDir) {
        searchDirs.push({ dir: customSessionDir, maxDepth: 1 });
      }
      const wslHomes = await getRunningWslHomes();
      for (const w of wslHomes) {
        searchDirs.push({
          dir: joinWslPath(w.windowsHome, '.pi', 'agent', 'sessions'),
          maxDepth: 2,
        });
      }

      const [fileLists, desktopTitles] = await Promise.all([
        Promise.all(
          searchDirs.map((sd) =>
            deps.walkFiles(
              sd.dir,
              (fp, name) => name.endsWith('.jsonl') && Boolean(piFileIdFromName(fp)),
              sd.maxDepth,
              maxSessions * 2
            )
          )
        ),
        readPiDesktopTitles(deps),
      ]);

      const allFiles = fileLists.flat().filter((f) => f.mtimeMs >= sinceMs);
      allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

      const parsed = await deps.mapWithConcurrency(
        allFiles.slice(0, maxSessions * 2),
        10,
        async (file): Promise<DiscoveredSession | null> => {
          const cacheKey = `pi:${file.fullPath}`;
          const cached = deps.getCachedDiscoveredFile(cacheKey, file.mtimeMs);
          if (cached.hit) return cached.session;

          const fileId = piFileIdFromName(file.fullPath);
          const { id, cwd, title, turns } = await parsePiSessionFile(
            file.fullPath,
            deps,
            1024 * 1024
          );
          const externalId = id || fileId;
          const desktopTitle = desktopTitles.get(externalId) || desktopTitles.get(fileId) || '';
          const bestTitle = desktopTitle || title;

          if (turns.length === 0 && !bestTitle) {
            deps.setCachedDiscoveredFile(cacheKey, file.mtimeMs, null);
            return null;
          }

          const session: DiscoveredSession = {
            agentType: 'pi',
            externalId,
            filePath: file.fullPath,
            projectCwd: cwd,
            title:
              formatShortTitle(bestTitle) ||
              deps.deriveTitle(turns, `Pi · ${externalId.slice(0, 10)}`),
            messageCount: turns.length || 1,
            updatedAt: new Date(file.mtimeMs).toISOString(),
          };
          deps.setCachedDiscoveredFile(cacheKey, file.mtimeMs, session);
          return session;
        }
      );

      const sessions: DiscoveredSession[] = [];
      const seen = new Set<string>();
      for (const s of parsed) {
        if (!s || seen.has(s.externalId)) continue;
        seen.add(s.externalId);
        sessions.push(s);
        if (sessions.length >= maxSessions) break;
      }
      return sessions;
    },
    async readTurns(filePath) {
      if (!filePath) return [];
      const { turns } = await parsePiSessionFile(filePath, deps);
      return turns;
    },
  };

  const droid: LocalSessionAdapter = {
    agentType: 'droid',
    async discover({ sinceMs, maxSessions }) {
      const sessionsRoot = getFactorySessionsDir();
      const files = await deps.walkFiles(
        sessionsRoot,
        (_fp, name) => name.endsWith('.jsonl'),
        2,
        maxSessions * 3
      );
      if (files.length === 0) return [];

      const recent = files.filter((f) => f.mtimeMs >= sinceMs);
      const parsed = await deps.mapWithConcurrency(
        recent.slice(0, maxSessions * 2),
        10,
        async (file): Promise<DiscoveredSession | null> => {
          const settingsPath = file.fullPath.replace(/\.jsonl$/, '.settings.json');
          const settingsStat = await deps.safeStat(settingsPath);
          const mtimeMs = Math.max(file.mtimeMs, settingsStat?.mtimeMs || 0);

          const cacheKey = `droid:${file.fullPath}`;
          const cached = deps.getCachedDiscoveredFile(cacheKey, mtimeMs);
          if (cached.hit) return cached.session;

          const { id, cwd, title, isSubagent, turns } = await parseDroidSessionFile(
            file.fullPath,
            deps,
            1024 * 1024
          );
          if (isSubagent || (turns.length === 0 && !title)) {
            deps.setCachedDiscoveredFile(cacheKey, mtimeMs, null);
            return null;
          }

          const externalId = id || path.basename(file.fullPath, '.jsonl');
          const session: DiscoveredSession = {
            agentType: 'droid',
            externalId,
            filePath: file.fullPath,
            projectCwd: cwd,
            title:
              formatShortTitle(title) ||
              deps.deriveTitle(turns, `Factory Droid · ${externalId.slice(0, 10)}`),
            messageCount: turns.length || 1,
            updatedAt: new Date(mtimeMs).toISOString(),
          };
          deps.setCachedDiscoveredFile(cacheKey, mtimeMs, session);
          return session;
        }
      );

      const sessions: DiscoveredSession[] = [];
      const seen = new Set<string>();
      for (const s of parsed) {
        if (!s || seen.has(s.externalId)) continue;
        seen.add(s.externalId);
        sessions.push(s);
        if (sessions.length >= maxSessions) break;
      }
      sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return sessions;
    },
    async readTurns(filePath) {
      if (!filePath) return [];
      const { turns } = await parseDroidSessionFile(filePath, deps);
      return turns;
    },
  };

  return { kimi, qoder, qoder_cn, pi, droid };
}
