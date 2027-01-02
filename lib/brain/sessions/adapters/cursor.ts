import fs from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeHomeDir, joinRuntimePath } from '@/lib/runtime-paths';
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

