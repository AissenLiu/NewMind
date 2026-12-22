import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import type { AgentSessionRecord, AgentSourceType } from '@/lib/brain/types';
import {
  LOCAL_SESSION_ADAPTERS,
  type DiscoveredSession,
  type TranscriptTurn,
} from '@/lib/brain/sessions/adapters';
import { deriveProjectDisplayName, resolveProjectFromCwd } from '@/lib/brain/sessions/project';
import { parseWebConversationPayload } from '@/lib/brain/sessions/web-import';
import { getBrainSettings } from '@/lib/brain/settings';
import { isPathBlocked, redactForExternalLlm } from '@/lib/brain/privacy';
import { upsertFtsSession } from '@/lib/brain/fts';

export interface LocalScanPreview {
  totalFound: number;
  byAgent: Record<string, number>;
  recentTitles: Array<{ agentType: AgentSourceType; title: string; updatedAt: string }>;
}

/**
 * 免费版/未激活也可安全执行的本机对话只读预览（只统计数量与标题，不入库、不调用 LLM）。
 */
export async function previewLocalAgentSessions(
  lookbackDays = -1
): Promise<LocalScanPreview> {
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

  const scannedAgents: AgentSourceType[] = [];
  let discovered = 0;
  let created = 0;
  let updated = 0;
  let blocked = 0;

  for (const [agentKey, adapter] of Object.entries(LOCAL_SESSION_ADAPTERS)) {
    const agentType = agentKey as Exclude<AgentSourceType, 'web_import'>;
    if (!options.enabledAgents[agentType]) continue;
    scannedAgents.push(agentType);

    let list: DiscoveredSession[] = [];
    try {
      list = await adapter.discover({ sinceMs, maxSessions: maxPerAgent });
    } catch (err) {
      console.warn(`[brain/scanner] 扫描 ${agentType} 失败:`, err);
      continue;
    }

    for (const item of list) {
      // L2 隐私目录/项目黑名单：命中的本地工作目录永不采集
      if (isPathBlocked(item.projectCwd, settings.privacy_rules)) {
        blocked++;
        continue;
      }

      discovered++;
      const resolved = await resolveProjectFromCwd(item.projectCwd);
      const projectKey = resolved?.projectKey ?? '';
      const projectName = resolved?.projectName ?? '';
      const now = new Date().toISOString();

      const existing = (await db.get(
        `SELECT id, message_count, session_updated_at, status, summary_text FROM agent_sessions
         WHERE agent_type = ? AND external_id = ?`,
        [item.agentType, item.externalId]
      )) as
        | {
            id: string;
            message_count: number;
            session_updated_at: string;
            status: string;
            summary_text?: string;
          }
        | undefined;

      if (!existing) {
        const id = randomUUID();
        await db.run(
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
        await upsertFtsSession({
          id,
          project_key: projectKey,
          project_name: projectName,
          agent_type: item.agentType,
          title: item.title,
          project_cwd: item.projectCwd,
        }).catch(() => {});
        created++;
      } else {
        const hasNewContent =
          item.messageCount > existing.message_count ||
          item.updatedAt > existing.session_updated_at;
        await db.run(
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
          await upsertFtsSession({
            id: existing.id,
            project_key: projectKey,
            project_name: projectName,
            agent_type: item.agentType,
            title: item.title,
            summary_text: existing.summary_text || '',
            project_cwd: item.projectCwd,
          }).catch(() => {});
        }
      }
    }
  }

  return { scannedAgents, discovered, created, updated, blocked };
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
    }).catch(() => {});
    sessionIds.push(id);
  }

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
