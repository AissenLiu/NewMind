import fs from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeHomeDir, joinRuntimePath } from '@/lib/runtime-paths';
import { getRunningWslHomes, joinWslPath } from '@/lib/brain/sessions/wsl';
import { isPackedZstdPath, readTextLinesMaybeZstd } from '@/lib/brain/sessions/zstd';
import {
  DISCOVER_READ_BYTES,
  MAX_READ_BYTES,
  cleanUserPromptNoise,
  deriveTitle,
  expandHome,
  extractTextFromContent,
  fileUriToLocalPath,
  getAppDataDir,
  getCachedDiscoveredFile,
  getLocalAppDataDir,
  isSamePath,
  mapWithConcurrency,
  openExternalSqliteReadOnly,
  parseJsonlLines,
  safeReadHeadUtf8,
  safeReadUtf8,
  safeStat,
  setCachedDiscoveredFile,
  walkFiles,
  type DiscoveredSession,
  type ExternalSqliteConn,
  type LocalSessionAdapter,
  type TranscriptTurn,
} from '@/lib/brain/sessions/adapter-utils';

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

