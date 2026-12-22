import { getDb } from '@/lib/db';
import { callLlmJson, loadLlmSettings } from '@/lib/llm';
import type { MemoryKind, MemoryScope } from '@/lib/brain/types';
import { getBrainSettings } from '@/lib/brain/settings';
import { upsertFtsSession } from '@/lib/brain/fts';
import { enqueueLakeSync } from '@/lib/brain/lake-sync';
import { isPathBlocked, redactForExternalLlm } from '@/lib/brain/privacy';
import { listRecentDismissed, saveBrainMemory } from '@/lib/brain/memory-service';
import {
  readSessionTranscriptSlice,
  scanLocalAgentSessions,
} from '@/lib/brain/sessions/scanner';
import { resolveProjectFromCwd } from '@/lib/brain/sessions/project';

interface DistilledMemoryItem {
  text: string;
  kind: MemoryKind;
  scope?: 'global' | 'project';
  why?: string;
  tags?: string[];
  quote?: string;
}

interface DistillLlmResponse {
  session_summary?: string;
  memories?: DistilledMemoryItem[];
}

const DISTILL_SYSTEM_PROMPT = `你是 NewMind 第五层「One Brain 个人大脑」的后台记忆蒸馏引擎。
你的职责是从用户与外部 AI Agent 的对话记录中，提炼出**未来跨会话、跨 Agent 仍然有长期价值**的原子记忆，并给本段对话写一句高密度摘要。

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
5. 若对话里没有任何值得长期沉淀的信息（如纯闲聊或一次性问答），返回 \`"memories": []\`，宁缺毋滥！
6. 严格避开「用户此前已拒绝的提议」列表中任何意思相近的内容。
7. \`session_summary\`：用 60~260 字总结本段对话的核心主题、讨论结论与涉及的关键模块，供后续检索会话历史使用。

请只输出合法 JSON：
{
  "session_summary": "本段对话讨论的核心主题与结论摘要",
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
  redactedSecrets: number;
  hasMore: boolean;
  skippedReason?: string;
}

function isLocalBaseUrl(apiBase?: string): boolean {
  const lower = (apiBase || '').toLowerCase();
  return lower.includes('127.0.0.1') || lower.includes('localhost') || lower.includes('::1');
}

export async function distillSessionById(
  sessionId: string,
  options?: { isManual?: boolean }
): Promise<DistillSessionResult> {
  const [settings, llmCfg] = await Promise.all([
    getBrainSettings(),
    loadLlmSettings('brain_distill').catch(() => null),
  ]);
  const slice = await readSessionTranscriptSlice(sessionId, 24_000);
  const { session, contextTurns, newTurns, nextCursorOffset, nextCursorHash, hasMore } = slice;
  const db = await getDb();
  const now = new Date().toISOString();

  if (isPathBlocked(session.project_cwd, settings.privacy_rules)) {
    await db.run(
      `UPDATE agent_sessions SET status = 'skipped', last_error = NULL, updated_at = ? WHERE id = ?`,
      [now, sessionId]
    );
    return {
      sessionId,
      title: session.title,
      processedTurns: 0,
      createdActive: 0,
      createdCandidate: 0,
      reinforced: 0,
      skippedDismissed: 0,
      redactedSecrets: 0,
      hasMore: false,
      skippedReason: '命中隐私目录黑名单已跳过',
    };
  }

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
      redactedSecrets: 0,
      hasMore,
      skippedReason: '无新增有效用户对话轮次',
    };
  }

  const dismissed = await listRecentDismissed(session.project_key, 30);
  const isLocalModel = Boolean(llmCfg?.isLocal) || isLocalBaseUrl(llmCfg?.apiBase);
  let redactedSecrets = 0;

  const formatTurns = (turns: typeof newTurns) =>
    turns
      .map((t) => {
        const res = redactForExternalLlm(t.text.slice(0, 2200), {
          enabled: settings.privacy_redact_enabled,
          rules: settings.privacy_rules,
          isLocalModel,
        });
        redactedSecrets += res.redactedCount;
        return `[${t.role === 'user' ? '用户' : 'AI'}] ${res.text}`;
      })
      .join('\n\n');

  const userPrompt = [
    `来源 Agent：${session.agent_type}`,
    `所属项目：${session.project_name || '通用'}${session.project_cwd ? `（路径：${session.project_cwd}）` : ''}`,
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
      scene: 'brain_distill',
      ledgerCategory: 'distill_sessions',
      isManual: options?.isManual ?? false,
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
      item.scope === 'global' || !session.project_key ? 'global' : 'project';
    const targetProjectKey = scope === 'global' ? '' : session.project_key;

    try {
      const saved = await saveBrainMemory({
        text: item.text.trim(),
        kind: item.kind,
        scope,
        projectKey: targetProjectKey,
        projectName: targetProjectKey ? session.project_name : '',
        projectRoot: targetProjectKey ? session.project_cwd : '',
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

  const nextSummary =
    typeof parsed?.session_summary === 'string' && parsed.session_summary.trim()
      ? [session.summary_text, parsed.session_summary.trim()]
          .filter(Boolean)
          .join('\n')
          .slice(-900)
      : session.summary_text || '';

  await db.run(
    `UPDATE agent_sessions
     SET cursor_offset = ?, cursor_hash = ?, message_count = ?, summary_text = ?,
         status = ?, last_distilled_at = ?, last_error = NULL, updated_at = ?
     WHERE id = ?`,
    [
      nextCursorOffset,
      nextCursorHash,
      slice.totalTurns,
      nextSummary,
      hasMore ? 'discovered' : 'distilled',
      now,
      now,
      sessionId,
    ]
  );

  await upsertFtsSession({
    id: sessionId,
    project_key: session.project_key,
    project_name: session.project_name,
    agent_type: session.agent_type,
    title: session.title,
    summary_text: nextSummary,
    project_cwd: session.project_cwd,
  }).catch(() => {});

  if (nextSummary) {
    void enqueueLakeSync({
      entityType: 'session_summary',
      entityId: sessionId,
      op: 'upsert',
      priority: 3,
      debounceSec: 10,
    });
  }

  return {
    sessionId,
    title: session.title,
    processedTurns: newTurns.length,
    createdActive,
    createdCandidate,
    reinforced,
    skippedDismissed,
    redactedSecrets,
    hasMore,
  };
}

export async function distillPendingSessions(
  options: {
    maxSessions?: number;
    scanFirst?: boolean;
  } = {}
): Promise<{
  scanned?: { discovered: number; created: number; updated: number; blocked: number };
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
    scanned = {
      discovered: res.discovered,
      created: res.created,
      updated: res.updated,
      blocked: res.blocked,
    };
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

export async function handleAgentSessionHook(payload: {
  agent?: string;
  cwd?: string;
  session_id?: string;
  distill?: boolean;
}): Promise<{
  projectKey: string;
  scanned: number;
  distilled?: DistillSessionResult;
}> {
  const settings = await getBrainSettings();
  const resolved = await resolveProjectFromCwd(payload.cwd);
  const projectKey = resolved?.projectKey ?? '';

  const scanRes = await scanLocalAgentSessions({
    enabledAgents: settings.enabled_agents,
    lookbackDays: 2,
    maxPerAgent: 15,
  });

  if (payload.distill === false) {
    return { projectKey, scanned: scanRes.discovered };
  }

  const db = await getDb();
  let targetRow: { id: string } | undefined;
  if (payload.session_id) {
    targetRow = (await db.get(
      `SELECT id FROM agent_sessions WHERE external_id = ? LIMIT 1`,
      [payload.session_id]
    )) as { id: string } | undefined;
  }
  if (!targetRow && projectKey) {
    targetRow = (await db.get(
      `SELECT id FROM agent_sessions WHERE status = 'discovered' AND project_key = ? ORDER BY session_updated_at DESC LIMIT 1`,
      [projectKey]
    )) as { id: string } | undefined;
  }
  if (!targetRow) {
    targetRow = (await db.get(
      `SELECT id FROM agent_sessions WHERE status = 'discovered' ORDER BY session_updated_at DESC LIMIT 1`
    )) as { id: string } | undefined;
  }

  if (!targetRow) {
    return { projectKey, scanned: scanRes.discovered };
  }

  const distilled = await distillSessionById(targetRow.id);
  return { projectKey, scanned: scanRes.discovered, distilled };
}
