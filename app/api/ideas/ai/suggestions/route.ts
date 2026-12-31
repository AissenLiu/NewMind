import { NextResponse } from 'next/server';
import { deleteCacheKey, getOrComputeCached } from '@/lib/cache';
import { getLicenseStatus } from '@/lib/license';
import { callLlmJson, loadLlmSettings } from '@/lib/llm';
import { listNotes } from '@/lib/services/notes';
import { listTasks } from '@/lib/services/tasks';
import {
  listEnrichedDocuments,
  listEnrichedKnowledgeBases,
} from '@/lib/weknora/service';
import type { IdeaBoardKind } from '@/lib/ideas/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type IdeaAiSuggestionRef = {
  type: 'note' | 'kb_doc';
  id: string;
  title: string;
  kbName?: string;
};

type IdeaAiSuggestion = {
  prompt: string;
  reference?: IdeaAiSuggestionRef;
};

type SuggestionsResponse = {
  suggestions: IdeaAiSuggestion[];
  source: 'ai' | 'fallback';
};

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TARGET_SUGGESTION_COUNT = 20;

const FALLBACK_PROMPTS: Record<IdeaBoardKind, string[]> = {
  diagram: [
    '画本地桌面应用的前后端架构图',
    '画出登录鉴权与刷新 Token 流程图',
    '画客户端与 MCP 服务交互时序图',
    '画电商订单核心实体的 ER 关系图',
    '画出知识库文档解析与检索链路',
    '画一个微服务网关与容错拓扑图',
    '画 CI/CD 构建部署状态流转图',
    '画出 SaaS 订阅计费与权限模型图',
  ],
  sketch: [
    '画个人知识管理流程的概念草图',
    '画一个产品优先级四象限分布图',
    '画 4 阶段的用户旅程手绘框图',
    '补充一个「反馈闭环」核心模块',
    '画本周工作复盘的思维发散草图',
    '画新功能需求拆解的看板草图',
    '画双钻设计思维流程的手绘图',
    '画团队协作分工与信息流转草图',
  ],
};

class FallbackSentinelError extends Error {
  constructor() {
    super('fallback');
    this.name = 'FallbackSentinelError';
  }
}

function buildFallback(kind: IdeaBoardKind): SuggestionsResponse {
  return {
    suggestions: FALLBACK_PROMPTS[kind].map((prompt) => ({ prompt })),
    source: 'fallback',
  };
}

function stripMarkdownSnippet(raw: string, maxLen = 160): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function buildSystemPrompt(kind: IdeaBoardKind): string {
  if (kind === 'diagram') {
    return `你是 NewMind 的灵感绘图建议助手。
请根据用户真实存在的待办事项、笔记和知识库文档，一次性生成 ${TARGET_SUGGESTION_COUNT} 条多样化、适合绘制为专业「思维图表」（架构图、流程图、时序图、ER 图、拓扑图、状态流转图）的快捷绘图指令。

严格输出 JSON 对象（不要输出额外文字）：
{
  "suggestions": [
    { "prompt": "画出某核心流程的状态流转图", "refKey": "N1" }
  ]
}

硬性要求：
1. 尽量生成正好 ${TARGET_SUGGESTION_COUNT} 条，覆盖不同维度（兼顾待办、笔记与知识库；如果素材较少，可对同一主题从不同图型或角度切入，例如架构、流程、状态、ER、时序等，确保彼此不重复）。
2. 每条 prompt 必须是简洁自然的中文指令，长度严格控制在 10 到 24 个字符之间，直接说明要画什么图，不要加编号、引号或句号。
3. 若某条指令直接源自某篇笔记（N1..）或知识库文档（K1..），把 refKey 设为对应编号；若源自待办或综合多个内容，refKey 设为 null。
4. 绝对不要编造不存在的 refKey。`;
  }

  return `你是 NewMind 的灵感手绘建议助手。
请根据用户真实存在的待办事项、笔记和知识库文档，一次性生成 ${TARGET_SUGGESTION_COUNT} 条多样化、适合绘制为轻量「手绘草图」（概念草图、四象限、用户旅程、复盘思维发散图、需求拆解看板）的快捷绘图指令。

严格输出 JSON 对象（不要输出额外文字）：
{
  "suggestions": [
    { "prompt": "画某主题优先级四象限草图", "refKey": "N1" }
  ]
}

硬性要求：
1. 尽量生成正好 ${TARGET_SUGGESTION_COUNT} 条，覆盖不同维度（兼顾待办、笔记与知识库；如果素材较少，可对同一主题从不同角度切入，确保彼此不重复）。
2. 每条 prompt 必须是简洁自然的中文指令，长度严格控制在 10 到 24 个字符之间，直接说明要画什么草图，不要加编号、引号或句号。
3. 若某条指令直接源自某篇笔记（N1..）或知识库文档（K1..），把 refKey 设为对应编号；若源自待办或综合多个内容，refKey 设为 null。
4. 绝对不要编造不存在的 refKey。`;
}

async function generateAiSuggestions(kind: IdeaBoardKind): Promise<SuggestionsResponse> {
  const [tasks, notes, kbResult] = await Promise.all([
    listTasks({ completed: false, limit: 20 }).catch(() => []),
    listNotes({ limit: 15, includeContent: true }).catch(() => []),
    (async () => {
      try {
        const bases = await listEnrichedKnowledgeBases();
        const visible = bases.filter((b) => !b.is_hidden_in_ui).slice(0, 4);
        if (visible.length === 0) return [] as Array<{ kbName: string; id: string; title: string }>;
        const docGroups = await Promise.all(
          visible.map(async (base) => {
            try {
              const res = await listEnrichedDocuments(base.id, { page: 1, pageSize: 8 });
              return res.data.map((doc) => ({
                kbName: base.name,
                id: doc.id,
                title: doc.title || '未命名文档',
              }));
            } catch {
              return [];
            }
          })
        );
        return docGroups.flat();
      } catch {
        return [];
      }
    })(),
  ]);

  if (tasks.length === 0 && notes.length === 0 && kbResult.length === 0) {
    throw new FallbackSentinelError();
  }

  const refMap = new Map<string, IdeaAiSuggestionRef>();

  const taskLines = tasks.slice(0, 20).map((t) => {
    const tag = t.tag_text ? `[${t.tag_text}] ` : '';
    const sub =
      Array.isArray(t.subtasks) && t.subtasks.length > 0
        ? `（子项：${t.subtasks
            .slice(0, 3)
            .map((s) => s.text)
            .filter(Boolean)
            .join('、')}）`
        : '';
    return `- ${tag}${t.text.trim()}${sub}`;
  });

  const noteLines = notes.slice(0, 15).map((n, idx) => {
    const key = `N${idx + 1}`;
    const title = n.title?.trim() || '未命名笔记';
    refMap.set(key, { type: 'note', id: n.id, title });
    const tags = n.tags && n.tags.length > 0 ? ` 标签:${n.tags.slice(0, 3).join(',')}` : '';
    const snippet = stripMarkdownSnippet(n.content || '', 160);
    return `- [${key}] 《${title}》${tags}${snippet ? ` — ${snippet}` : ''}`;
  });

  const kbLines = kbResult.slice(0, 32).map((doc, idx) => {
    const key = `K${idx + 1}`;
    refMap.set(key, {
      type: 'kb_doc',
      id: doc.id,
      title: doc.title,
      kbName: doc.kbName,
    });
    return `- [${key}] [${doc.kbName}] 《${doc.title}》`;
  });

  const userPrompt = [
    taskLines.length > 0 ? `未完成待办：\n${taskLines.join('\n')}` : '',
    noteLines.length > 0 ? `近期笔记：\n${noteLines.join('\n')}` : '',
    kbLines.length > 0 ? `知识库文档：\n${kbLines.join('\n')}` : '',
    `目标模式：${kind === 'diagram' ? '思维图表' : '手绘草图'}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const aiRes = await callLlmJson<{
    suggestions?: Array<{ prompt?: string; refKey?: string | null }>;
  }>({
    systemPrompt: buildSystemPrompt(kind),
    userPrompt,
    temperature: 0.75,
    timeoutMs: 90_000,
  });

  const rawList = Array.isArray(aiRes?.suggestions) ? aiRes.suggestions : [];
  const seen = new Set<string>();
  const suggestions: IdeaAiSuggestion[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    let text = typeof item.prompt === 'string'
      ? item.prompt.trim().replace(/^[「“"'（(\d.、\s]+|[」”"'）)。；;\s]+$/g, '')
      : '';
    if (!text || text.length < 4 || text.length > 42) continue;
    if (text.length > 36) {
      text = text.slice(0, 36).trim();
    }
    if (seen.has(text)) continue;
    seen.add(text);

    const refKey = typeof item.refKey === 'string' ? item.refKey.trim() : '';
    const resolvedRef = refKey ? refMap.get(refKey) : undefined;
    suggestions.push(
      resolvedRef
        ? { prompt: text, reference: resolvedRef }
        : { prompt: text }
    );
    if (suggestions.length >= TARGET_SUGGESTION_COUNT) break;
  }

  if (suggestions.length < 4) {
    throw new FallbackSentinelError();
  }

  return {
    suggestions,
    source: 'ai',
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind: IdeaBoardKind = url.searchParams.get('kind') === 'sketch' ? 'sketch' : 'diagram';
  const refresh = url.searchParams.get('refresh') === '1';

  const license = await getLicenseStatus();
  if (!license.active) {
    return NextResponse.json(buildFallback(kind));
  }

  try {
    await loadLlmSettings('chat_main');
  } catch {
    return NextResponse.json(buildFallback(kind));
  }

  const cacheKey = `api:ideas:ai-suggestions:${kind}`;
  if (refresh) {
    deleteCacheKey(cacheKey);
  }

  try {
    const result = await getOrComputeCached<SuggestionsResponse>({
      key: cacheKey,
      ttlMs: CACHE_TTL_MS,
      domains: ['settings'],
      loader: () => generateAiSuggestions(kind),
    });
    return NextResponse.json(result);
  } catch (err) {
    deleteCacheKey(cacheKey);
    if (!(err instanceof FallbackSentinelError)) {
      console.warn('[ideas/ai/suggestions] fallback:', err);
    }
    return NextResponse.json(buildFallback(kind));
  }
}
