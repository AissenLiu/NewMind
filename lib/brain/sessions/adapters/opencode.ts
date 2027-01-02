import fs from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeHomeDir, joinRuntimePath } from '@/lib/runtime-paths';
import { getRunningWslHomes, joinWslPath } from '@/lib/brain/sessions/wsl';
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

