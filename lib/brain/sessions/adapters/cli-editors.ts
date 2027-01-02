import fs from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeHomeDir, joinRuntimePath } from '@/lib/runtime-paths';
import { discoverDshSessionFilesInRoots, isDshSubagentHead, parseDshSessionFile, readDshSessionHead, resolveDshCandidateDirs } from '@/lib/brain/sessions/dsh';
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

