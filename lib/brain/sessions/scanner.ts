import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { bumpDomainVersion, getOrComputeCached } from '@/lib/cache';
import type { AgentSessionRecord, AgentSourceType } from '@/lib/brain/types';
import {
  LOCAL_SESSION_ADAPTERS,
  type DiscoveredSession,
  type TranscriptTurn,
} from '@/lib/brain/sessions/adapters';
import { deriveProjectDisplayName, resolveProjectFromCwd } from '@/lib/brain/sessions/project';
import { parseWebConversationPayload } from '@/lib/brain/sessions/web-import';
import { getBrainSettings } from '@/lib/brain/settings';
import { isPathBlocked, redactForExternalLlm, redactHardSecrets } from '@/lib/brain/privacy';
import { upsertFtsSession } from '@/lib/brain/fts';

/**
 * 将清洗脱敏后的会话多轮正文拼装为高密度全文索引文本（首尾兼顾，上限 16000 字），
 * 零 LLM 消耗即可支持 SQLite 双语 FTS5 毫秒级精准搜原话。
 */
export function buildSessionIndexBody(turns: TranscriptTurn[], maxChars = 16000): string {
  if (!Array.isArray(turns) || turns.length === 0) return '';
  const formatted: string[] = [];
  for (const t of turns) {
    const clean = redactHardSecrets((t.text || '').replace(/\s+/g, ' ').trim()).text;
    if (!clean) continue;
    const prefix = t.role === 'user' ? '用户：' : 'AI：';
    formatted.push(`${prefix}${clean.slice(0, 1200)}`);
  }
  const joined = formatted.join('\n');
  if (joined.length <= maxChars) return joined;
  // 长会话同时保留开头（背景需求）与末尾（最终结论）
  const headLen = Math.floor(maxChars * 0.45);
  const tailLen = maxChars - headLen - 6;
  return `${joined.slice(0, headLen)}\n……\n${joined.slice(-tailLen)}`;
}

async function readTranscriptBodyForDiscovered(item: {
  agentType: AgentSourceType;
  filePath: string;
  externalId: string;
  rawTranscript?: string;
}): Promise<string> {
  try {
    let turns: TranscriptTurn[] = [];
    if (item.agentType === 'web_import') {
      turns = JSON.parse(item.rawTranscript || '[]') as TranscriptTurn[];
    } else {
      const adapter = LOCAL_SESSION_ADAPTERS[item.agentType];
      if (adapter && item.filePath) {
        turns = await adapter.readTurns(item.filePath, item.externalId);
      }
    }
    return buildSessionIndexBody(turns);
  } catch {
    return '';
  }
}

export interface LocalScanPreview {
  totalFound: number;
  byAgent: Record<string, number>;
  recentTitles: Array<{ agentType: AgentSourceType; title: string; updatedAt: string }>;
}

/**
 * 免费版/未激活也可安全执行的本机对话只读预览（只统计数量与标题，不入库、不调用 LLM）。
 * 内置 30s 进程缓存 + Single-Flight 合并，避免多组件并发重复扫盘。
 */
export async function previewLocalAgentSessions(
  lookbackDays = -1
): Promise<LocalScanPreview> {
  return getOrComputeCached({
    key: `sessions:preview:${lookbackDays}`,
    ttlMs: 30_000,
    domains: ['sessions'],
    loader: async () => {
      const sinceMs =
        lookbackDays <= 0 ? 0 : Date.now() - lookbackDays * 24 * 60 * 60 * 1000;
      const byAgent: Record<string, number> = {};
      const all: DiscoveredSession[] = [];

      await Promise.all(
        Object.values(LOCAL_SESSION_ADAPTERS).map(async (adapter) => {
          try {
            const list = await adapter.discover({ sinceMs, maxSessions: 300 });
            byAgent[adapter.agentType] = list.length;
            all.push(...list);
          } catch {
            byAgent[adapter.agentType] = 0;
          }
        })
      );

      all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return {
        totalFound: all.length,
        byAgent,
        recentTitles: all.slice(0, 8).map((s) => ({
          agentType: s.agentType,
          title: s.title,
          updatedAt: s.updatedAt,
        })),
      };
    },
  });
}

export async function scanLocalAgentSessions(options: {
  enabledAgents: Record<AgentSourceType, boolean>;
  lookbackDays?: number;
  maxPerAgent?: number;
}): Promise<{
  scannedAgents: AgentSourceType[];
  discovered: number;
  created: number;
  updated: number;
  blocked: number;
}> {
  const [db, settings] = await Promise.all([getDb(), getBrainSettings()]);
  const lookbackDays = options.lookbackDays ?? -1;
  const sinceMs =
    lookbackDays <= 0 ? 0 : Date.now() - lookbackDays * 24 * 60 * 60 * 1000;
  const maxPerAgent = options.maxPerAgent ?? 300;

  const activeEntries = Object.entries(LOCAL_SESSION_ADAPTERS).filter(([agentKey]) => {
    const agentType = agentKey as Exclude<AgentSourceType, 'web_import'>;
    return Boolean(options.enabledAgents[agentType]);
  });
  const scannedAgents = activeEntries.map(
    ([agentKey]) => agentKey as Exclude<AgentSourceType, 'web_import'>
  );

  // 1. 全量并行发现所有已启用的本地 Agent 会话 + 1 次 SQL 预加载全部已有会话元数据
  const [adapterResults, existingRows] = await Promise.all([
    Promise.all(
      activeEntries.map(async ([agentKey, adapter]) => {
        try {
          return await adapter.discover({ sinceMs, maxSessions: maxPerAgent });
        } catch (err) {
          console.warn(`[brain/scanner] 扫描 ${agentKey} 失败:`, err);
          return [] as DiscoveredSession[];
        }
      })
    ),
    db.all<
      Array<{
        id: string;
        agent_type: string;
        external_id: string;
        file_path: string;
        project_cwd: string;
        project_key: string;
        project_name: string;
        title: string;
        message_count: number;
        session_updated_at: string;
        status: string;
        summary_text?: string;
      }>
    >(
      `SELECT id, agent_type, external_id, file_path, project_cwd, project_key, project_name,
              title, message_count, session_updated_at, status, summary_text
       FROM agent_sessions`
    ),
  ]);

  const existingMap = new Map<string, (typeof existingRows)[number]>();
  for (const r of existingRows) {
    existingMap.set(`${r.agent_type}::${r.external_id}`, r);
  }

  let discovered = 0;
  let created = 0;
  let updated = 0;
  let blocked = 0;

  const allowedItems: DiscoveredSession[] = [];
  const uniqueCwds = new Set<string>();
  for (const list of adapterResults) {
    for (const item of list) {
      if (isPathBlocked(item.projectCwd, settings.privacy_rules)) {
        blocked++;
        continue;
      }
      discovered++;
      allowedItems.push(item);
      if (item.projectCwd) uniqueCwds.add(item.projectCwd);
    }
  }

  // 2. 并行解析唯一工作目录（命中 5 分钟进程缓存，避免数百次重复 .git/config 扫盘）
  const cwdMap = new Map<string, { projectKey: string; projectName: string }>();
  await Promise.all(
    Array.from(uniqueCwds).map(async (cwd) => {
      const resolved = await resolveProjectFromCwd(cwd);
      cwdMap.set(cwd, {
        projectKey: resolved?.projectKey ?? '',
        projectName: resolved?.projectName ?? '',
      });
    })
  );

  // 3. 脏检查跳过无变更会话，将全部真实新增/更新合并为单次原子事务提交
  const now = new Date().toISOString();
  const ftsUpdates: Array<{
    id: string;
    project_key: string;
    project_name: string;
    agent_type: AgentSourceType;
    external_id: string;
    file_path: string;
    title: string;
    summary_text?: string;
    project_cwd: string;
  }> = [];

  await db.transaction(async (tx) => {
    for (const item of allowedItems) {
      const proj = item.projectCwd ? cwdMap.get(item.projectCwd) : undefined;
      const projectKey = proj?.projectKey ?? '';
      const projectName = proj?.projectName ?? '';
      const existing = existingMap.get(`${item.agentType}::${item.externalId}`);

      if (!existing) {
        const id = randomUUID();
        await tx.run(
          `INSERT INTO agent_sessions
           (id, agent_type, external_id, file_path, project_cwd, project_key, project_name, title,
            message_count, cursor_offset, session_updated_at, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'discovered', ?, ?)`,
          [
            id,
            item.agentType,
            item.externalId,
            item.filePath,
            item.projectCwd,
            projectKey,
            projectName,
            item.title,
            item.messageCount,
            item.updatedAt,
            now,
            now,
          ]
        );
        ftsUpdates.push({
          id,
          project_key: projectKey,
          project_name: projectName,
          agent_type: item.agentType,
          external_id: item.externalId,
          file_path: item.filePath,
          title: item.title,
          project_cwd: item.projectCwd,
        });
        created++;
      } else {
        const hasNewContent =
          item.messageCount > existing.message_count ||
          item.updatedAt > existing.session_updated_at;
        const metadataChanged =
          hasNewContent ||
          item.filePath !== existing.file_path ||
          (item.projectCwd && item.projectCwd !== existing.project_cwd) ||
          projectKey !== existing.project_key ||
          projectName !== existing.project_name ||
          item.title !== existing.title;

        // 无任何字段变更时 0 SQL 写入、0 FTS 写入
        if (!metadataChanged) continue;

        await tx.run(
          `UPDATE agent_sessions
           SET file_path = ?, project_cwd = COALESCE(NULLIF(?, ''), project_cwd),
               project_key = ?, project_name = ?, title = ?, message_count = ?, session_updated_at = ?,
               status = CASE WHEN ? = 1 AND status = 'distilled' THEN 'discovered' ELSE status END,
               updated_at = ?
           WHERE id = ?`,
          [
            item.filePath,
            item.projectCwd,
            projectKey,
            projectName,
            item.title,
            item.messageCount,
            item.updatedAt,
            hasNewContent ? 1 : 0,
            now,
            existing.id,
          ]
        );
        if (hasNewContent) {
          updated++;
          ftsUpdates.push({
            id: existing.id,
            project_key: projectKey,
            project_name: projectName,
            agent_type: item.agentType,
            external_id: item.externalId,
            file_path: item.filePath,
            title: item.title,
            summary_text: existing.summary_text || '',
            project_cwd: item.projectCwd,
          });
        }
      }
    }
  });

  // 4. 并行读取新增/更新会话的完整清洗正文并单事务写入 FTS5（零 LLM 消耗）
  if (ftsUpdates.length > 0) {
    const enriched: Array<{ item: (typeof ftsUpdates)[number]; body: string }> = [];
    const CONCURRENCY = 8;
    let idx = 0;
    const workers = Array.from(
      { length: Math.min(CONCURRENCY, ftsUpdates.length) },
      async () => {
        while (idx < ftsUpdates.length) {
          const cur = ftsUpdates[idx++];
          const body = await readTranscriptBodyForDiscovered({
            agentType: cur.agent_type,
            filePath: cur.file_path,
            externalId: cur.external_id,
          });
          enriched.push({ item: cur, body });
        }
      }
    );
    await Promise.all(workers);

    await db.transaction(async () => {
      for (const { item, body } of enriched) {
        await upsertFtsSession({
          id: item.id,
          project_key: item.project_key,
          project_name: item.project_name,
          agent_type: item.agent_type,
          title: item.title,
          summary_text: item.summary_text,
          transcript_text: body,
          project_cwd: item.project_cwd,
        }).catch(() => {});
      }
    });
  }

  if (created > 0 || updated > 0) {
    bumpDomainVersion('sessions');
  }

  return { scannedAgents, discovered, created, updated, blocked };
}

const FTS_SESSIONS_FULLTEXT_KEY = 'fts_sessions_fulltext_v1';
const globalForFulltext = globalThis as unknown as {
  __newmindSessionsFulltextReady?: boolean;
  __newmindSessionsFulltextPromise?: Promise<number> | null;
};

/**
 * 一次性自动回填：将已有本地会话的完整清洗正文全部建入 fts_sessions（零 LLM 费用）。
 */
export async function ensureSessionsFullTextIndexed(force = false): Promise<number> {
  if (!force && globalForFulltext.__newmindSessionsFulltextReady) return 0;
  if (!force && globalForFulltext.__newmindSessionsFulltextPromise) {
    return globalForFulltext.__newmindSessionsFulltextPromise;
  }

  const task = (async () => {
    const db = await getDb();
    if (!force) {
      const done = await db.get<{ key: string }>(
        `SELECT key FROM app_migrations WHERE key = ?`,
        [FTS_SESSIONS_FULLTEXT_KEY]
      );
      if (done?.key === FTS_SESSIONS_FULLTEXT_KEY) {
        globalForFulltext.__newmindSessionsFulltextReady = true;
        return 0;
      }
    }

    const rows = (await db.all(
      `SELECT id, agent_type, external_id, file_path, project_cwd, project_key, project_name,
              title, summary_text, raw_transcript
       FROM agent_sessions`
    )) as Array<{
      id: string;
      agent_type: AgentSourceType;
      external_id: string;
      file_path: string;
      project_cwd: string;
      project_key: string;
      project_name: string;
      title: string;
      summary_text: string;
      raw_transcript: string;
    }>;

    const prepared: Array<{ row: (typeof rows)[number]; body: string }> = [];
    const CONCURRENCY = 8;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, rows.length) }, async () => {
      while (cursor < rows.length) {
        const row = rows[cursor++];
        const body = await readTranscriptBodyForDiscovered({
          agentType: row.agent_type,
          filePath: row.file_path,
          externalId: row.external_id,
          rawTranscript: row.raw_transcript,
        });
        prepared.push({ row, body });
      }
    });
    await Promise.all(workers);

    await db.transaction(async () => {
      for (const { row, body } of prepared) {
        await upsertFtsSession({
          id: row.id,
          project_key: row.project_key,
          project_name: row.project_name,
          agent_type: row.agent_type,
          title: row.title,
          summary_text: row.summary_text,
          transcript_text: body,
          project_cwd: row.project_cwd,
        }).catch(() => {});
      }
      await db.run(
        `INSERT OR REPLACE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
        [FTS_SESSIONS_FULLTEXT_KEY]
      );
    });

    globalForFulltext.__newmindSessionsFulltextReady = true;
    bumpDomainVersion('sessions');
    return prepared.length;
  })().finally(() => {
    globalForFulltext.__newmindSessionsFulltextPromise = null;
  });

  if (!force) {
    globalForFulltext.__newmindSessionsFulltextPromise = task;
  }
  return task;
}

export async function importWebConversations(params: {
  rawText: string;
  title?: string;
  projectKey?: string;
}): Promise<{ imported: number; sessionIds: string[] }> {
  const parsed = parseWebConversationPayload(params.rawText, params.title);
  if (parsed.length === 0) {
    throw new Error(
      '未能解析出有效对话内容，请检查格式或粘贴包含对话内容的文本 / ChatGPT / Claude JSON'
    );
  }

  const db = await getDb();
  const projectKey =
    params.projectKey && params.projectKey !== 'global' ? params.projectKey.trim() : '';
  const projectName = projectKey ? deriveProjectDisplayName(projectKey) : '';
  const now = new Date().toISOString();
  const sessionIds: string[] = [];

  for (const conv of parsed.slice(0, 50)) {
    const id = randomUUID();
    await db.run(
      `INSERT OR IGNORE INTO agent_sessions
       (id, agent_type, external_id, file_path, project_cwd, project_key, project_name, title,
        message_count, cursor_offset, session_updated_at, status, raw_transcript, created_at, updated_at)
       VALUES (?, 'web_import', ?, '', '', ?, ?, ?, ?, 0, ?, 'discovered', ?, ?, ?)`,
      [
        id,
        conv.externalId,
        projectKey,
        projectName,
        conv.title,
        conv.turns.length,
        conv.updatedAt,
        JSON.stringify(conv.turns),
        now,
        now,
      ]
    );
    await upsertFtsSession({
      id,
      project_key: projectKey,
      project_name: projectName,
      agent_type: 'web_import',
      title: conv.title,
      transcript_text: buildSessionIndexBody(conv.turns),
    }).catch(() => {});
    sessionIds.push(id);
  }
  bumpDomainVersion('sessions');

  return { imported: sessionIds.length, sessionIds };
}

export async function listAgentSessions(
  options: {
    agentType?: AgentSourceType;
    projectKey?: string;
    status?: string;
    limit?: number;
  } = {}
): Promise<AgentSessionRecord[]> {
  const db = await getDb();
  const where: string[] = [];
  const params: unknown[] = [];

  if (options.agentType) {
    where.push('agent_type = ?');
    params.push(options.agentType);
  }
  if (options.projectKey === 'global') {
    where.push(`project_key = ''`);
  } else if (options.projectKey && options.projectKey !== 'all') {
    where.push('project_key = ?');
    params.push(options.projectKey.replace(/^project:/i, ''));
  }
  if (options.status && options.status !== 'all') {
    where.push('status = ?');
    params.push(options.status);
  }

  const limit = Math.min(500, Math.max(1, options.limit ?? 200));
  const sql = `
    SELECT id, agent_type, external_id, file_path, project_cwd, project_key, project_name,
           title, summary_text, message_count, cursor_offset, cursor_hash, last_distilled_at,
           session_updated_at, status, last_error, created_at, updated_at
    FROM agent_sessions
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY session_updated_at DESC
    LIMIT ?
  `;

  return (await db.all(sql, [...params, limit])) as AgentSessionRecord[];
}

export async function readSessionTranscriptSlice(
  sessionId: string,
  budgetBytes = 24_000
): Promise<{
  session: AgentSessionRecord;
  contextTurns: TranscriptTurn[];
  newTurns: TranscriptTurn[];
  nextCursorOffset: number;
  nextCursorHash: string;
  totalTurns: number;
  hasMore: boolean;
}> {
  const db = await getDb();
  const row = (await db.get(`SELECT * FROM agent_sessions WHERE id = ?`, [sessionId])) as
    | (AgentSessionRecord & { raw_transcript?: string })
    | undefined;

  if (!row) {
    throw new Error('会话记录不存在');
  }

  let turns: TranscriptTurn[] = [];
  if (row.agent_type === 'web_import') {
    try {
      turns = JSON.parse(row.raw_transcript || '[]') as TranscriptTurn[];
    } catch {
      turns = [];
    }
  } else {
    const adapter = LOCAL_SESSION_ADAPTERS[row.agent_type];
    if (adapter && row.file_path) {
      turns = await adapter.readTurns(row.file_path, row.external_id);
    }
  }

  let startOffset = Math.max(0, row.cursor_offset || 0);
  if (startOffset > turns.length) {
    startOffset = 0;
  } else if (startOffset > 0 && row.cursor_hash) {
    const checkSlice = turns.slice(Math.max(0, startOffset - 4), startOffset);
    const checkHash = hashTurns(checkSlice);
    if (checkHash !== row.cursor_hash) {
      startOffset = 0;
    }
  }

  const contextTurns =
    startOffset > 0 ? turns.slice(Math.max(0, startOffset - 2), startOffset) : [];
  const newTurns: TranscriptTurn[] = [];
  let bytes = 0;
  let endOffset = startOffset;

  for (let i = startOffset; i < turns.length; i++) {
    const turn = turns[i];
    const turnBytes = Buffer.byteLength(turn.text, 'utf8') + 32;
    if (newTurns.length > 0 && bytes + turnBytes > budgetBytes) {
      break;
    }
    newTurns.push(turn);
    bytes += turnBytes;
    endOffset = i + 1;
  }

  const nextHash = hashTurns(turns.slice(Math.max(0, endOffset - 4), endOffset));

  return {
    session: row,
    contextTurns,
    newTurns,
    nextCursorOffset: endOffset,
    nextCursorHash: nextHash,
    totalTurns: turns.length,
    hasMore: endOffset < turns.length,
  };
}

/**
 * 读取会话完整原文用于 UI 预览与 MCP read_item（不受增量提炼 cursor_offset 截断，并应用脱敏保护）。
 * - 传入 page（>=1）时按时间顺序分页返回（每页 pageSize 轮，默认 30）；
 * - 未传 page 时返回最近 limit 轮（默认 80）。
 */
export async function readSessionTranscriptForPreview(
  sessionId: string,
  limitOrOptions: number | { limit?: number; page?: number; pageSize?: number } = 80
): Promise<{
  session: AgentSessionRecord;
  totalTurns: number;
  page: number;
  totalPages: number;
  hasMore: boolean;
  turns: Array<{
    index: number;
    role: 'user' | 'assistant';
    text: string;
    content: string;
    timestamp?: string;
  }>;
}> {
  const [db, settings] = await Promise.all([getDb(), getBrainSettings()]);
  const row = (await db.get(`SELECT * FROM agent_sessions WHERE id = ?`, [sessionId])) as
    | (AgentSessionRecord & { raw_transcript?: string })
    | undefined;

  if (!row) {
    throw new Error('会话记录不存在');
  }

  let turns: TranscriptTurn[] = [];
  if (row.agent_type === 'web_import') {
    try {
      turns = JSON.parse(row.raw_transcript || '[]') as TranscriptTurn[];
    } catch {
      turns = [];
    }
  } else {
    const adapter = LOCAL_SESSION_ADAPTERS[row.agent_type];
    if (adapter && row.file_path) {
      turns = await adapter.readTurns(row.file_path, row.external_id);
    }
  }

  const opts =
    typeof limitOrOptions === 'number'
      ? { limit: limitOrOptions }
      : limitOrOptions || {};

  let sliced: TranscriptTurn[];
  let page = 1;
  let totalPages = 1;
  let hasMore = false;

  if (typeof opts.page === 'number' && opts.page >= 1) {
    const pageSize = Math.max(1, Math.min(80, opts.pageSize ?? 30));
    totalPages = Math.max(1, Math.ceil(turns.length / pageSize));
    page = Math.min(opts.page, totalPages);
    const start = (page - 1) * pageSize;
    sliced = turns.slice(start, start + pageSize);
    hasMore = page < totalPages;
  } else {
    const limit = Math.max(1, opts.limit ?? 80);
    sliced = turns.length > limit ? turns.slice(-limit) : turns;
    hasMore = turns.length > limit;
  }

  const safeTurns = sliced.map((t, i) => {
    const redacted = redactForExternalLlm(t.text || '', {
      enabled: settings.privacy_redact_enabled,
      rules: settings.privacy_rules,
      isLocalModel: false,
    }).text;
    return {
      index: typeof t.index === 'number' ? t.index : i,
      role: t.role,
      text: redacted,
      content: redacted,
      timestamp: t.timestamp,
    };
  });

  return {
    session: row,
    totalTurns: turns.length,
    page,
    totalPages,
    hasMore,
    turns: safeTurns,
  };
}

function hashTurns(turns: TranscriptTurn[]): string {
  const hash = createHash('sha256');
  for (const t of turns) {
    hash.update(`${t.role}:${t.text.slice(0, 200)}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}
