import type {
  IdeaBoardKind,
  IdeaBoardVersionRecord,
} from '@/lib/ideas/types';

export type IdeaAiReference = {
  type: 'note' | 'kb_doc';
  id: string;
  title: string;
  kbName?: string;
};

export type IdeaAiErrorKind = 'unconfigured' | 'network' | 'format' | 'unknown';

export type IdeaAiMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  references?: IdeaAiReference[];
  isError?: boolean;
  errorKind?: IdeaAiErrorKind;
  retryPrompt?: string;
  retryReferences?: IdeaAiReference[];
  versionId?: string;
  versionNumber?: number;
};

export type IdeaAiSession = {
  id: string;
  title: string;
  updatedAt: number;
  messages: IdeaAiMessage[];
};

export type OpenMenu = 'session' | 'references' | 'sketchMode' | 'model' | null;

export type NoteListItem = {
  id: string;
  title: string;
  updated_at?: string;
};

export type KbBaseItem = {
  id: string;
  name: string;
  is_hidden_in_ui?: boolean;
  knowledge_count?: number;
};

export type KbDocItem = {
  id: string;
  title: string;
  knowledge_base_id: string;
  parse_status?: string;
};

export type IdeaAiSuggestion = {
  prompt: string;
  reference?: IdeaAiReference;
};

export type ModelBindingItem = {
  scene: string;
  provider_id: string;
  model_name: string;
};

export type ModelsApiResponse = {
  providers?: Array<{
    id: string;
    name: string;
    models?: string[];
  }>;
  bindings?: Record<string, ModelBindingItem> | ModelBindingItem[];
};

export const MAX_REFERENCES = 4;
export const SUGGESTIONS_STORAGE_KEY = 'newmind-ideas-ai-suggestions-v1';
export const SUGGESTIONS_TTL_MS = 24 * 60 * 60 * 1000;
export const FALLBACK_COOLDOWN_MS = 5 * 60 * 1000;
export const REF_CACHE_TTL_MS = 30 * 1000;
export const DISPLAY_SUGGESTION_COUNT = 4;

type CachedSuggestionsMap = Partial<
  Record<IdeaBoardKind, { fetchedAt: number; suggestions: IdeaAiSuggestion[] }>
>;

// 模块级缓存与进行中请求池：跨面板开关、模式切换保持状态，不因组件卸载中断请求
export const memorySuggestionPool: Partial<Record<IdeaBoardKind, IdeaAiSuggestion[]>> = {};
export const inflightSuggestionFetches: Partial<
  Record<IdeaBoardKind, Promise<IdeaAiSuggestion[] | null>>
> = {};
const fallbackCooldownUntil: Partial<Record<IdeaBoardKind, number>> = {};

const QUICK_PROMPTS: Record<IdeaBoardKind, string[]> = {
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

export function pickRandomSuggestions(
  pool: IdeaAiSuggestion[],
  count = DISPLAY_SUGGESTION_COUNT
): IdeaAiSuggestion[] {
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

export function pickNextSuggestions(
  pool: IdeaAiSuggestion[],
  current: IdeaAiSuggestion[],
  count = DISPLAY_SUGGESTION_COUNT
): IdeaAiSuggestion[] {
  const currentSet = new Set(current.map((item) => item.prompt));
  const unseen = pool.filter((item) => !currentSet.has(item.prompt));
  if (unseen.length >= count) {
    return pickRandomSuggestions(unseen, count);
  }
  const picked = pickRandomSuggestions(unseen, unseen.length);
  const rest = pickRandomSuggestions(
    pool.filter((item) => currentSet.has(item.prompt)),
    count - picked.length
  );
  return [...picked, ...rest];
}

export function fallbackSuggestionPool(kind: IdeaBoardKind): IdeaAiSuggestion[] {
  return QUICK_PROMPTS[kind].map((prompt) => ({ prompt }));
}

function readCachedSuggestions(kind: IdeaBoardKind): IdeaAiSuggestion[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SUGGESTIONS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as CachedSuggestionsMap;
    const entry = map?.[kind];
    if (
      !entry ||
      !Array.isArray(entry.suggestions) ||
      entry.suggestions.length === 0 ||
      Date.now() - entry.fetchedAt > SUGGESTIONS_TTL_MS
    ) {
      return null;
    }
    return entry.suggestions;
  } catch {
    return null;
  }
}

function writeCachedSuggestions(
  kind: IdeaBoardKind,
  suggestions: IdeaAiSuggestion[]
): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(SUGGESTIONS_STORAGE_KEY);
    const map = (raw ? JSON.parse(raw) : {}) as CachedSuggestionsMap;
    map[kind] = { fetchedAt: Date.now(), suggestions };
    window.localStorage.setItem(SUGGESTIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function getCachedPool(kind: IdeaBoardKind): IdeaAiSuggestion[] | null {
  const mem = memorySuggestionPool[kind];
  if (mem && mem.length > 0) return mem;
  const stored = readCachedSuggestions(kind);
  if (stored && stored.length > 0) {
    memorySuggestionPool[kind] = stored;
    return stored;
  }
  return null;
}

export function isInFallbackCooldown(kind: IdeaBoardKind): boolean {
  const until = fallbackCooldownUntil[kind] ?? 0;
  return Date.now() < until;
}

export function fetchSuggestionPool(
  kind: IdeaBoardKind,
  options?: { forceRefresh?: boolean }
): Promise<IdeaAiSuggestion[] | null> {
  const forceRefresh = Boolean(options?.forceRefresh);
  if (!forceRefresh) {
    const existing = inflightSuggestionFetches[kind];
    if (existing) return existing;
  }

  const url = forceRefresh
    ? `/api/ideas/ai/suggestions?kind=${kind}&refresh=1`
    : `/api/ideas/ai/suggestions?kind=${kind}`;

  let promise: Promise<IdeaAiSuggestion[] | null> | null = null;
  promise = (async (): Promise<IdeaAiSuggestion[] | null> => {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('failed');
      const data = (await res.json()) as {
        suggestions?: IdeaAiSuggestion[];
        source?: 'ai' | 'fallback';
      };
      const items = Array.isArray(data.suggestions) ? data.suggestions : [];
      if (data.source === 'ai' && items.length > 0) {
        memorySuggestionPool[kind] = items;
        writeCachedSuggestions(kind, items);
        delete fallbackCooldownUntil[kind];
        return items;
      }
      fallbackCooldownUntil[kind] = Date.now() + FALLBACK_COOLDOWN_MS;
      return null;
    } catch {
      fallbackCooldownUntil[kind] = Date.now() + FALLBACK_COOLDOWN_MS;
      return null;
    } finally {
      if (inflightSuggestionFetches[kind] === promise) {
        delete inflightSuggestionFetches[kind];
      }
    }
  })();

  inflightSuggestionFetches[kind] = promise;
  return promise;
}

export function buildInitialExampleMap(): Record<IdeaBoardKind, IdeaAiSuggestion[]> {
  return {
    diagram: pickRandomSuggestions(
      getCachedPool('diagram') ?? fallbackSuggestionPool('diagram'),
      DISPLAY_SUGGESTION_COUNT
    ),
    sketch: pickRandomSuggestions(
      getCachedPool('sketch') ?? fallbackSuggestionPool('sketch'),
      DISPLAY_SUGGESTION_COUNT
    ),
  };
}

export function createSessionId(): string {
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createMessageId(prefix: 'u' | 'a' | 'e'): string {
  return `${prefix}_${Date.now()}`;
}

export function formatRelativeTime(raw: string): string {
  const ts = Date.parse(raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`);
  if (Number.isNaN(ts)) return raw;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function sourceBadge(source: IdeaBoardVersionRecord['source']): {
  label: string;
  cls: string;
} {
  if (source === 'ai') {
    return {
      label: '对话',
      cls: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400',
    };
  }
  if (source === 'mcp') {
    return {
      label: 'MCP',
      cls: 'bg-[var(--apple-green-soft)] text-[var(--apple-green)]',
    };
  }
  return {
    label: '手动',
    cls: 'bg-[var(--surface-subtle)] text-gray-500',
  };
}

export function deriveSessionTitle(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '新对话';
  return compact.length > 18 ? `${compact.slice(0, 18)}…` : compact;
}

export function shortModelLabel(modelName: string): string {
  const parts = modelName.split('/');
  const leaf = parts[parts.length - 1] || modelName;
  return leaf.length > 14 ? `${leaf.slice(0, 14)}…` : leaf;
}

/**
 * 对灵感 AI 改图失败原因进行可读分类，便于向用户展示清晰的恢复动作（去配模型 / 自动修复重试 / 回退上一版快照）。
 */
export function classifyIdeaAiError(
  errorText: string,
  code?: string
): { kind: IdeaAiErrorKind; badge: string; hint: string } {
  const lower = (errorText || '').toLowerCase();
  if (code === 'UNCONFIGURED' || /未配置.*模型|先配置.*模型|api.?key/.test(lower)) {
    return {
      kind: 'unconfigured',
      badge: '未配置对话模型',
      hint: '配置任意主力对话模型（支持 DeepSeek / 硅基流动 / 本地 Ollama）后即可一键对话改图。',
    };
  }
  if (
    /xml|json|格式|解析|elements|mxgraph|mxfile|schema|非法|invalid|patch/.test(lower)
  ) {
    return {
      kind: 'format',
      badge: '模型输出格式异常',
      hint: '模型本次输出的结构不完整，当前画布未受影响；可点「重试」或换一个指令更具体的模型。',
    };
  }
  if (/timeout|超时|网络|连接|econn|fetch|502|503|504|429|限流/.test(lower)) {
    return {
      kind: 'network',
      badge: '网络或服务波动',
      hint: '模型服务响应超时或触发限流，请稍等几秒后重试。',
    };
  }
  return {
    kind: 'unknown',
    badge: '生成未完成',
    hint: '当前画布已保留原状，可直接重试或从版本快照回退。',
  };
}
