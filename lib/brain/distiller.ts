import { getDb } from '@/lib/db';
import { callLlmJson } from '@/lib/llm';
import type { MemoryKind, MemoryScope } from '@/lib/brain/types';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  listRecentDismissed,
  saveBrainMemory,
} from '@/lib/brain/memory-service';
import {
  readSessionTranscriptSlice,
  scanLocalAgentSessions,
} from '@/lib/brain/sessions/scanner';
import { ensureProjectSpace, resolveProjectSpaceFromCwd } from '@/lib/brain/sessions/project';

interface DistilledMemoryItem {
  text: string;
  kind: MemoryKind;
  scope?: 'global' | 'project';
  why?: string;
  tags?: string[];
  quote?: string;
}

interface DistillLlmResponse {
  memories?: DistilledMemoryItem[];
}

const DISTILL_SYSTEM_PROMPT = `你是 NewMind 第五层「中枢大脑」的后台记忆蒸馏引擎。
你的职责是从用户与外部 AI Agent 的对话记录中，提炼出**未来跨会话、跨 Agent 仍然有长期价值**的原子记忆。

严格遵循以下原则：
1. 每条记忆必须是一句完整、独立、脱离开当前对话也能看懂的中文陈述（或保留必要英文术语），字数控制在 20~240 字。
2. 只提炼真正持久的知识，**严禁**提炼：一次性修某个小 bug 的过程流水账、临时调试输出、已在代码库里显而易见的细节、或 API Key / 密码等敏感密钥。
3. 必须正确分类 \`kind\`（7 选 1）：
   - \`profile\`：用户身份、职业角色、技术栈背景（默认 global）
   - \`rule\`：用户明确要求的红线约束、禁止项或硬性规范（默认 global）
   - \`preference\`：沟通风格、代码风格、工具/框架偏好（默认 global）
   - \`procedure\`：可复用的发布/部署/调试/工作流程（默认 project）
   - \`fact\`：项目的稳定架构事实、环境约束、业务规则（默认 project）
   - \`reference\`：重要仓库、文档、服务入口或资源位置（默认 project）
   - \`episode\`：重要的方案取舍、为什么选 A 不选 B、值得牢记的踩坑教训（默认 project）
4. 如果某条规则明确只适用于当前项目，设置 \`scope: "project"\`；若跨项目通用，设置 \`scope: "global"\`。
5. 若对话里没有任何值得长期沉淀的信息（如纯闲聊或一次性问答），直接返回 \`{"memories": []}\`，宁缺毋滥！
6. 严格避开「用户此前已拒绝的提议」列表中任何意思相近的内容。

请只输出合法 JSON：
{
  "memories": [
    {
      "text": "简洁独立的记忆内容",
      "kind": "rule|preference|profile|procedure|fact|reference|episode",
      "scope": "global|project",
      "why": "一句话说明原因或背景（可选）",
      "tags": ["标签1", "标签2"],
      "quote": "原对话中佐证该记忆的简短摘录（≤80字）"
    }
  ]
}`;

export interface DistillSessionResult {
  sessionId: string;
  title: string;
  processedTurns: number;
  createdActive: number;
  createdCandidate: number;
  reinforced: number;
  skippedDismissed: number;
  hasMore: boolean;
  skippedReason?: string;
}

export async function distillSessionById(sessionId: string): Promise<DistillSessionResult> {
  const settings = await getBrainSettings();
  const slice = await readSessionTranscriptSlice(sessionId, 24_000);
  const { session, contextTurns, newTurns, nextCursorOffset, nextCursorHash, hasMore } = slice;
  const db = await getDb();
  const now = new Date().toISOString();

  // Check if there is at least 1 meaningful user turn in the new slice
  const userTurns = newTurns.filter((t) => t.role === 'user' && t.text.trim().length >= 6);
  if (newTurns.length === 0 || (userTurns.length === 0 && !hasMore)) {
    await db.run(
      `UPDATE agent_sessions
       SET cursor_offset = ?, cursor_hash = ?, status = 'distilled', last_distilled_at = ?, last_error = NULL, updated_at = ?
       WHERE id = ?`,
      [nextCursorOffset, nextCursorHash, now, now, sessionId]
    );
    return {
      sessionId,
      title: session.title,
      processedTurns: 0,
      createdActive: 0,
      createdCandidate: 0,
      reinforced: 0,
      skippedDismissed: 0,
      hasMore,
      skippedReason: '无新增有效用户对话轮次',
    };
  }

  const dismissed = await listRecentDismissed(session.space_key, 30);

  const formatTurns = (turns: typeof newTurns) =>
    turns
      .map((t) => `[${t.role === 'user' ? '用户' : 'AI'}] ${t.text.slice(0, 2200)}`)
      .join('\n\n');

  const userPrompt = [
    `来源 Agent：${session.agent_type}`,
    `归属空间：${session.space_key}${session.project_cwd ? `（路径：${session.project_cwd}）` : ''}`,
    `会话标题：${session.title}`,
    dismissed.length > 0
      ? `\n【用户此前已拒绝的提议（请勿重复提出语义相似项）】：\n${dismissed.map((d) => `- ${d}`).join('\n')}`
      : '',
    contextTurns.length > 0
      ? `\n【前情参考（已读取，仅供理解语境，勿从中重复提取）】：\n${formatTurns(contextTurns)}`
      : '',
    `\n【本次待蒸馏的新增对话内容】：\n${formatTurns(newTurns)}`,
  ]
    .filter(Boolean)
    .join('\n');

  let parsed: DistillLlmResponse;
  try {
    parsed = await callLlmJson<DistillLlmResponse>({
      systemPrompt: DISTILL_SYSTEM_PROMPT,
      userPrompt,
      temperature: 0.2,
      timeoutMs: 60_000,
      modelOverride: settings.distill_model_override || undefined,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '蒸馏调用大模型失败';
    await db.run(
      `UPDATE agent_sessions SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
      [errMsg.slice(0, 300), now, sessionId]
    );
    throw err;
  }

  const items = Array.isArray(parsed?.memories) ? parsed.memories : [];
  let createdActive = 0;
  let createdCandidate = 0;
  let reinforced = 0;
  let skippedDismissed = 0;

  for (const item of items.slice(0, 12)) {
    if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
    const scope: MemoryScope =
      item.scope === 'global' || session.space_key === 'global' ? 'global' : 'project';
    const targetSpace = scope === 'global' ? 'global' : session.space_key;

    try {
      const saved = await saveBrainMemory({
        text: item.text.trim(),
        kind: item.kind,
        scope,
        spaceKey: targetSpace,
        agentId: session.agent_type,
        why: typeof item.why === 'string' ? item.why : '',
        tags: Array.isArray(item.tags) ? item.tags.map(String) : [session.agent_type],
        origin: 'distilled',
        sourceLayer: 'sessions',
        sourceRefId: sessionId,
        sourceTitle: session.title || session.external_id,
        sourceSessionId: sessionId,
        sourceExcerpt: typeof item.quote === 'string' ? item.quote : '',
      });

      if (saved.action === 'skipped_dismissed') {
        skippedDismissed++;
      } else if (saved.action === 'reinforced') {
        reinforced++;
      } else if (saved.memory.status === 'candidate') {
        createdCandidate++;
      } else {
        createdActive++;
      }
    } catch {
      // ignore invalid individual candidate
    }
  }

  // Advance cursor only after LLM succeeded and memories were saved
  await db.run(
    `UPDATE agent_sessions
     SET cursor_offset = ?, cursor_hash = ?, message_count = ?,
         status = ?, last_distilled_at = ?, last_error = NULL, updated_at = ?
     WHERE id = ?`,
    [
      nextCursorOffset,
      nextCursorHash,
      slice.totalTurns,
      hasMore ? 'discovered' : 'distilled',
      now,
      now,
      sessionId,
    ]
  );

  return {
    sessionId,
    title: session.title,
    processedTurns: newTurns.length,
    createdActive,
    createdCandidate,
    reinforced,
    skippedDismissed,
    hasMore,
  };
}

/** 批量增量蒸馏所有待处理的 L4 会话（每次最多处理 maxSessions 个，防止长阻塞） */
export async function distillPendingSessions(options: {
  maxSessions?: number;
  scanFirst?: boolean;
} = {}): Promise<{
  scanned?: { discovered: number; created: number; updated: number };
  processed: DistillSessionResult[];
  errors: Array<{ sessionId: string; title: string; error: string }>;
}> {
  const settings = await getBrainSettings();
  let scanned;
  if (options.scanFirst) {
    const res = await scanLocalAgentSessions({
      enabledAgents: settings.enabled_agents,
      lookbackDays: settings.distill_lookback_days,
    });
    scanned = { discovered: res.discovered, created: res.created, updated: res.updated };
  }

  const db = await getDb();
  const limit = Math.min(20, Math.max(1, options.maxSessions ?? 5));
  const pending = (await db.all(
    `SELECT id, title FROM agent_sessions
     WHERE status IN ('discovered', 'error')
     ORDER BY session_updated_at DESC
     LIMIT ?`,
    [limit]
  )) as Array<{ id: string; title: string }>;

  const processed: DistillSessionResult[] = [];
  const errors: Array<{ sessionId: string; title: string; error: string }> = [];

  for (const row of pending) {
    try {
      const res = await distillSessionById(row.id);
      processed.push(res);
    } catch (err) {
      errors.push({
        sessionId: row.id,
        title: row.title,
        error: err instanceof Error ? err.message : '蒸馏失败',
      });
    }
  }

  return { scanned, processed, errors };
}

/**
 * 响应外部 Agent Hook（例如 Claude Code Stop / SessionEnd Hook）：
 * 接收 cwd / agent / session_id 信号，近实时扫描该 Agent 并触发单会话增量蒸馏。
 */
export async function handleAgentSessionHook(payload: {
  agent?: string;
  cwd?: string;
  session_id?: string;
  distill?: boolean;
}): Promise<{
  spaceKey: string;
  scanned: number;
  distilled?: DistillSessionResult;
}> {
  const settings = await getBrainSettings();
  const resolved = await resolveProjectSpaceFromCwd(payload.cwd);
  const spaceKey = await ensureProjectSpace(resolved);

  const scanRes = await scanLocalAgentSessions({
    enabledAgents: settings.enabled_agents,
    lookbackDays: 2,
    maxPerAgent: 15,
  });

  if (payload.distill === false) {
    return { spaceKey, scanned: scanRes.discovered };
  }

  const db = await getDb();
  let targetRow: { id: string } | undefined;
  if (payload.session_id) {
    targetRow = (await db.get(
      `SELECT id FROM agent_sessions WHERE external_id = ? LIMIT 1`,
      [payload.session_id]
    )) as { id: string } | undefined;
  }
  if (!targetRow) {
    targetRow = (await db.get(
      `SELECT id FROM agent_sessions WHERE status = 'discovered' AND space_key = ? ORDER BY session_updated_at DESC LIMIT 1`,
      [spaceKey]
    )) as { id: string } | undefined;
  }
  if (!targetRow) {
    targetRow = (await db.get(
      `SELECT id FROM agent_sessions WHERE status = 'discovered' ORDER BY session_updated_at DESC LIMIT 1`
    )) as { id: string } | undefined;
  }

  if (!targetRow) {
    return { spaceKey, scanned: scanRes.discovered };
  }

  const distilled = await distillSessionById(targetRow.id);
  return { spaceKey, scanned: scanRes.discovered, distilled };
}
