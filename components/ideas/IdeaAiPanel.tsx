'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  History,
  Layers,
  Loader2,
  MessageSquare,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { isImeComposing } from '@/lib/ime';
import { registerOverlayEscape } from '@/lib/overlay-stack';
import type {
  IdeaBoardKind,
  IdeaBoardRecord,
  IdeaBoardVersionRecord,
} from '@/lib/ideas/types';
import { openSettingsModal } from '@/components/settings/SettingsModal';

export type IdeaAiReference = {
  type: 'note' | 'kb_doc';
  id: string;
  title: string;
  kbName?: string;
};

export type IdeaAiMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  references?: IdeaAiReference[];
  isError?: boolean;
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

type Props = {
  kind: IdeaBoardKind;
  board: IdeaBoardRecord | null;
  versions: IdeaBoardVersionRecord[];
  readOnly?: boolean;
  sessions: IdeaAiSession[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onCreateNewSession: () => void;
  onDeleteSession: (sessionId: string) => void;
  onUpsertSessionMessages: (
    boardId: string,
    sessionId: string,
    title: string,
    messages: IdeaAiMessage[]
  ) => void;
  onBoardUpdated: (board: IdeaBoardRecord, versions: IdeaBoardVersionRecord[]) => void;
  onClose: () => void;
};

type OpenMenu = 'session' | 'references' | 'sketchMode' | 'model' | null;

type NoteListItem = {
  id: string;
  title: string;
  updated_at?: string;
};

type KbBaseItem = {
  id: string;
  name: string;
  is_hidden_in_ui?: boolean;
  knowledge_count?: number;
};

type KbDocItem = {
  id: string;
  title: string;
  knowledge_base_id: string;
  parse_status?: string;
};

const MAX_REFERENCES = 4;
const SUGGESTIONS_STORAGE_KEY = 'newmind-ideas-ai-suggestions-v1';
const SUGGESTIONS_TTL_MS = 24 * 60 * 60 * 1000;
const FALLBACK_COOLDOWN_MS = 5 * 60 * 1000;
const REF_CACHE_TTL_MS = 30 * 1000;
const DISPLAY_SUGGESTION_COUNT = 4;

type IdeaAiSuggestion = {
  prompt: string;
  reference?: IdeaAiReference;
};

type CachedSuggestionsMap = Partial<
  Record<IdeaBoardKind, { fetchedAt: number; suggestions: IdeaAiSuggestion[] }>
>;

// 模块级缓存与进行中请求池：跨面板开关、模式切换保持状态，不因组件卸载中断请求
const memorySuggestionPool: Partial<Record<IdeaBoardKind, IdeaAiSuggestion[]>> = {};
const inflightSuggestionFetches: Partial<
  Record<IdeaBoardKind, Promise<IdeaAiSuggestion[] | null>>
> = {};
const fallbackCooldownUntil: Partial<Record<IdeaBoardKind, number>> = {};

type ModelBindingItem = {
  scene: string;
  provider_id: string;
  model_name: string;
};

type ModelsApiResponse = {
  providers?: Array<{
    id: string;
    name: string;
    models?: string[];
  }>;
  bindings?: Record<string, ModelBindingItem> | ModelBindingItem[];
};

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

function pickRandomSuggestions(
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

function pickNextSuggestions(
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

function fallbackSuggestionPool(kind: IdeaBoardKind): IdeaAiSuggestion[] {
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

function getCachedPool(kind: IdeaBoardKind): IdeaAiSuggestion[] | null {
  const mem = memorySuggestionPool[kind];
  if (mem && mem.length > 0) return mem;
  const stored = readCachedSuggestions(kind);
  if (stored && stored.length > 0) {
    memorySuggestionPool[kind] = stored;
    return stored;
  }
  return null;
}

function isInFallbackCooldown(kind: IdeaBoardKind): boolean {
  const until = fallbackCooldownUntil[kind] ?? 0;
  return Date.now() < until;
}

function fetchSuggestionPool(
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

function buildInitialExampleMap(): Record<IdeaBoardKind, IdeaAiSuggestion[]> {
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

function createSessionId(): string {
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function createMessageId(prefix: 'u' | 'a' | 'e'): string {
  return `${prefix}_${Date.now()}`;
}

function formatRelativeTime(raw: string): string {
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

function sourceBadge(source: IdeaBoardVersionRecord['source']): {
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

function deriveSessionTitle(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '新对话';
  return compact.length > 18 ? `${compact.slice(0, 18)}…` : compact;
}

function shortModelLabel(modelName: string): string {
  const parts = modelName.split('/');
  const leaf = parts[parts.length - 1] || modelName;
  return leaf.length > 14 ? `${leaf.slice(0, 14)}…` : leaf;
}

export default function IdeaAiPanel({
  kind,
  board,
  versions,
  readOnly = false,
  sessions,
  activeSessionId,
  onSelectSession,
  onCreateNewSession,
  onDeleteSession,
  onUpsertSessionMessages,
  onBoardUpdated,
  onClose,
}: Props) {
  const [activeTab, setActiveTab] = useState<'chat' | 'versions'>('chat');
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [prompt, setPrompt] = useState('');
  const [sketchMode, setSketchMode] = useState<'replace' | 'append'>('replace');
  const [runningSessions, setRunningSessions] = useState<Record<string, boolean>>({});
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [needsModelConfig, setNeedsModelConfig] = useState(false);

  const [defaultModelName, setDefaultModelName] = useState<string | null>(null);
  const [providerName, setProviderName] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);

  // 空态动态示例气泡（模块级 + localStorage 24 小时缓存，打开时随机抽取 4 条，零闪烁零中断）
  const [exampleMap, setExampleMap] = useState<
    Record<IdeaBoardKind, IdeaAiSuggestion[]>
  >(buildInitialExampleMap);
  const [fetchingKinds, setFetchingKinds] = useState<Record<IdeaBoardKind, boolean>>({
    diagram: false,
    sketch: false,
  });

  // 笔记 / 知识库文档引用状态
  const [references, setReferences] = useState<IdeaAiReference[]>([]);
  const [refTab, setRefTab] = useState<'note' | 'kb_doc'>('note');
  const [refQuery, setRefQuery] = useState('');
  const [notesList, setNotesList] = useState<NoteListItem[]>([]);
  const [notesLoaded, setNotesLoaded] = useState(false);
  const [notesLoading, setNotesLoading] = useState(false);
  const [kbBases, setKbBases] = useState<KbBaseItem[]>([]);
  const [kbBasesLoaded, setKbBasesLoaded] = useState(false);
  const [kbBasesLoading, setKbBasesLoading] = useState(false);
  const [kbUnavailable, setKbUnavailable] = useState(false);
  const [selectedKbId, setSelectedKbId] = useState<string | null>(null);
  const [kbDocsByBase, setKbDocsByBase] = useState<Record<string, KbDocItem[]>>({});
  const [kbDocsLoading, setKbDocsLoading] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const refSearchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const referencesMenuRef = useRef<HTMLDivElement | null>(null);
  const sketchModeMenuRef = useRef<HTMLDivElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);

  const mountedRef = useRef(true);
  const notesFetchingRef = useRef(false);
  const notesFetchedAtRef = useRef(0);
  const kbBasesFetchingRef = useRef(false);
  const kbBasesFetchedAtRef = useRef(0);
  const kbDocsFetchingRef = useRef<Record<string, boolean>>({});
  const kbDocsFetchedAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 切换白板时清除上个白板的未配置模型提示
  const boardId = board?.id ?? null;
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => setNeedsModelConfig(false));
    return () => window.cancelAnimationFrame(raf);
  }, [boardId]);

  // 打开侧栏或切换模式时：命中 24h 缓存则零请求直接用；未命中则在后台静默拉取，不中断进行中请求、不清空现有气泡
  useEffect(() => {
    const cached = getCachedPool(kind);
    if (cached) {
      const raf = window.requestAnimationFrame(() => {
        if (!mountedRef.current) return;
        setFetchingKinds((prev) => (prev[kind] ? { ...prev, [kind]: false } : prev));
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (!inflightSuggestionFetches[kind] && isInFallbackCooldown(kind)) return;

    const raf = window.requestAnimationFrame(() => {
      if (!mountedRef.current) return;
      setFetchingKinds((prev) => (prev[kind] ? prev : { ...prev, [kind]: true }));
      void fetchSuggestionPool(kind).then((items) => {
        if (!mountedRef.current) return;
        setFetchingKinds((prev) => (prev[kind] ? { ...prev, [kind]: false } : prev));
        if (items && items.length > 0) {
          setExampleMap((prev) => ({
            ...prev,
            [kind]: pickRandomSuggestions(items, DISPLAY_SUGGESTION_COUNT),
          }));
        }
      });
    });

    return () => window.cancelAnimationFrame(raf);
  }, [kind]);

  const handleRefreshSuggestions = () => {
    const pool = getCachedPool(kind) ?? fallbackSuggestionPool(kind);
    setExampleMap((prev) => ({
      ...prev,
      [kind]: pickNextSuggestions(pool, prev[kind], DISPLAY_SUGGESTION_COUNT),
    }));
  };

  const activeSession = useMemo(
    () => (activeSessionId ? sessions.find((s) => s.id === activeSessionId) ?? null : null),
    [activeSessionId, sessions]
  );

  const messages = useMemo(() => activeSession?.messages ?? [], [activeSession]);
  const running = activeSessionId ? Boolean(runningSessions[activeSessionId]) : false;

  // 拉取当前已绑定的默认对话模型与同一服务商下可选模型列表（兼容 Record / Array 两种返回结构）
  const loadModels = useCallback(async () => {
    try {
      const res = await fetch('/api/models', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as ModelsApiResponse;
      if (!mountedRef.current) return;

      const rawBindings = data.bindings;
      const chatBinding: ModelBindingItem | undefined = Array.isArray(rawBindings)
        ? rawBindings.find((b) => b.scene === 'chat_main')
        : rawBindings && typeof rawBindings === 'object'
        ? rawBindings.chat_main
        : undefined;

      const providers = Array.isArray(data.providers) ? data.providers : [];
      const activeProvider = chatBinding
        ? providers.find((p) => p.id === chatBinding.provider_id)
        : providers[0];

      setDefaultModelName(chatBinding?.model_name?.trim() || null);
      setProviderName(activeProvider?.name || null);
      const list = Array.isArray(activeProvider?.models)
        ? activeProvider.models.map((m) => m.trim()).filter(Boolean)
        : [];
      const merged =
        chatBinding?.model_name && !list.includes(chatBinding.model_name)
          ? [chatBinding.model_name, ...list]
          : list;
      setAvailableModels(merged);
    } catch {
      // 忽略读取失败，保持默认「自动」
    }
  }, []);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      void loadModels();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [loadModels]);

  // 命令式加载笔记列表（避免 effect 依赖 loading 导致响应被丢弃、卡在加载态）
  const loadNotes = useCallback(async (force = false) => {
    if (notesFetchingRef.current) return;
    if (
      !force &&
      notesFetchedAtRef.current > 0 &&
      Date.now() - notesFetchedAtRef.current < REF_CACHE_TTL_MS
    ) {
      return;
    }
    notesFetchingRef.current = true;
    setNotesLoading(true);
    try {
      const res = await fetch('/api/notes?meta=1&limit=100', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { notes?: NoteListItem[] };
      if (!mountedRef.current) return;
      setNotesList(Array.isArray(data.notes) ? data.notes : []);
      notesFetchedAtRef.current = Date.now();
      setNotesLoaded(true);
    } catch {
      if (mountedRef.current) setNotesLoaded(true);
    } finally {
      notesFetchingRef.current = false;
      if (mountedRef.current) setNotesLoading(false);
    }
  }, []);

  // 命令式加载知识库文档列表
  const loadKbDocs = useCallback(async (kbId: string, force = false) => {
    if (!kbId || kbDocsFetchingRef.current[kbId]) return;
    const lastAt = kbDocsFetchedAtRef.current[kbId] ?? 0;
    if (!force && lastAt > 0 && Date.now() - lastAt < REF_CACHE_TTL_MS) {
      return;
    }
    kbDocsFetchingRef.current[kbId] = true;
    setKbDocsLoading(true);
    try {
      const res = await fetch(
        `/api/kb/bases/${encodeURIComponent(kbId)}/documents?page=1&pageSize=50`,
        { cache: 'no-store' }
      );
      if (!res.ok) {
        if (mountedRef.current) {
          setKbDocsByBase((prev) => ({ ...prev, [kbId]: prev[kbId] ?? [] }));
        }
        return;
      }
      const data = (await res.json()) as { data?: KbDocItem[] };
      if (!mountedRef.current) return;
      setKbDocsByBase((prev) => ({
        ...prev,
        [kbId]: Array.isArray(data.data) ? data.data : [],
      }));
      kbDocsFetchedAtRef.current[kbId] = Date.now();
    } catch {
      if (mountedRef.current) {
        setKbDocsByBase((prev) => ({ ...prev, [kbId]: prev[kbId] ?? [] }));
      }
    } finally {
      delete kbDocsFetchingRef.current[kbId];
      if (mountedRef.current) setKbDocsLoading(false);
    }
  }, []);

  // 命令式加载知识库列表（失败时不永久锁死，支持自动重试与手动重试）
  const loadKbBases = useCallback(
    async (force = false) => {
      if (kbBasesFetchingRef.current) return;
      if (
        !force &&
        !kbUnavailable &&
        kbBasesFetchedAtRef.current > 0 &&
        Date.now() - kbBasesFetchedAtRef.current < REF_CACHE_TTL_MS
      ) {
        return;
      }
      kbBasesFetchingRef.current = true;
      setKbBasesLoading(true);
      setKbUnavailable(false);
      try {
        const res = await fetch('/api/kb/bases', { cache: 'no-store' });
        if (!res.ok) {
          if (mountedRef.current) {
            setKbUnavailable(true);
            setKbBasesLoaded(true);
          }
          return;
        }
        const data = (await res.json()) as { bases?: KbBaseItem[] };
        if (!mountedRef.current) return;
        const visible = (Array.isArray(data.bases) ? data.bases : []).filter(
          (b) => !b.is_hidden_in_ui
        );
        setKbBases(visible);
        kbBasesFetchedAtRef.current = Date.now();
        setKbBasesLoaded(true);
        const nextKbId =
          selectedKbId && visible.some((b) => b.id === selectedKbId)
            ? selectedKbId
            : visible[0]?.id ?? null;
        setSelectedKbId(nextKbId);
        if (nextKbId) {
          void loadKbDocs(nextKbId, force);
        }
      } catch {
        if (mountedRef.current) {
          setKbUnavailable(true);
          setKbBasesLoaded(true);
        }
      } finally {
        kbBasesFetchingRef.current = false;
        if (mountedRef.current) setKbBasesLoading(false);
      }
    },
    [kbUnavailable, selectedKbId, loadKbDocs]
  );

  // 打开引用选择器时聚焦搜索框
  useEffect(() => {
    if (openMenu !== 'references') return;
    const raf = window.requestAnimationFrame(() => refSearchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [openMenu]);

  // 点击外部或按 Escape 关闭当前浮层
  useEffect(() => {
    if (!openMenu) return;
    const unregisterEscape = registerOverlayEscape(() => setOpenMenu(null));
    const onPointerDown = (e: MouseEvent) => {
      const refMap: Record<Exclude<OpenMenu, null>, React.RefObject<HTMLDivElement | null>> = {
        session: sessionMenuRef,
        references: referencesMenuRef,
        sketchMode: sketchModeMenuRef,
        model: modelMenuRef,
      };
      const container = refMap[openMenu]?.current;
      if (!container || !container.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      unregisterEscape();
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [openMenu]);

  // 自动调整输入框高度
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(160, Math.max(54, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [prompt, activeTab]);

  // 新消息或生成中自动滚到底部
  useEffect(() => {
    if (activeTab !== 'chat' || messages.length === 0) return;
    const raf = window.requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeTab, messages.length, running, activeSessionId]);

  const toggleReference = (item: IdeaAiReference) => {
    setReferences((prev) => {
      const exists = prev.some((r) => r.type === item.type && r.id === item.id);
      if (exists) {
        return prev.filter((r) => !(r.type === item.type && r.id === item.id));
      }
      if (prev.length >= MAX_REFERENCES) return prev;
      return [...prev, item];
    });
  };

  const removeReference = (type: IdeaAiReference['type'], id: string) => {
    setReferences((prev) => prev.filter((r) => !(r.type === type && r.id === id)));
  };

  const filteredNotes = useMemo(() => {
    const q = refQuery.trim().toLowerCase();
    if (!q) return notesList;
    return notesList.filter((n) => (n.title || '').toLowerCase().includes(q));
  }, [notesList, refQuery]);

  const currentKbDocs = useMemo(
    () => (selectedKbId ? kbDocsByBase[selectedKbId] ?? [] : []),
    [selectedKbId, kbDocsByBase]
  );

  const filteredKbDocs = useMemo(() => {
    const q = refQuery.trim().toLowerCase();
    if (!q) return currentKbDocs;
    return currentKbDocs.filter((d) => (d.title || '').toLowerCase().includes(q));
  }, [currentKbDocs, refQuery]);

  const activeKbName = useMemo(
    () => kbBases.find((b) => b.id === selectedKbId)?.name,
    [kbBases, selectedKbId]
  );

  const handleGenerate = async (
    customPrompt?: string,
    extraRefs?: IdeaAiReference[]
  ) => {
    const text = (customPrompt ?? prompt).trim();
    if (!text || !board || running || readOnly) return;

    setOpenMenu(null);
    setActiveTab('chat');
    setNeedsModelConfig(false);

    const originBoard = board;
    const mergedRefs: IdeaAiReference[] = [];
    const refSeen = new Set<string>();
    for (const r of [...references, ...(extraRefs ?? [])]) {
      const key = `${r.type}:${r.id}`;
      if (refSeen.has(key)) continue;
      refSeen.add(key);
      mergedRefs.push(r);
      if (mergedRefs.length >= MAX_REFERENCES) break;
    }
    const attachedRefs = mergedRefs;
    const sessionId = activeSession?.id ?? createSessionId();
    const sessionTitle = activeSession?.title || deriveSessionTitle(text);
    const prevMessages = activeSession?.messages ?? [];

    const userMsg: IdeaAiMessage = {
      id: createMessageId('u'),
      role: 'user',
      content: text,
      references: attachedRefs.length > 0 ? attachedRefs : undefined,
    };
    const nextHistory = [...prevMessages, userMsg];

    onUpsertSessionMessages(originBoard.id, sessionId, sessionTitle, nextHistory);
    if (!activeSession) {
      onSelectSession(sessionId);
    }
    if (!customPrompt) setPrompt('');
    setReferences([]);
    setRunningSessions((prev) => ({ ...prev, [sessionId]: true }));

    try {
      const res = await fetch('/api/ideas/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardId: originBoard.id,
          kind: originBoard.kind,
          prompt: text,
          currentContent: originBoard.content,
          mode: originBoard.kind === 'sketch' ? sketchMode : undefined,
          modelOverride: selectedModel || undefined,
          references:
            attachedRefs.length > 0
              ? attachedRefs.map((r) => ({ type: r.type, id: r.id, title: r.title }))
              : undefined,
          history: prevMessages
            .filter((m) => !m.isError)
            .slice(-6)
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        board?: IdeaBoardRecord;
        versions?: IdeaBoardVersionRecord[];
        explanation?: string;
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        if (data.code === 'UNCONFIGURED') setNeedsModelConfig(true);
        onUpsertSessionMessages(originBoard.id, sessionId, sessionTitle, [
          ...nextHistory,
          {
            id: createMessageId('e'),
            role: 'assistant',
            content: data.error || '生成失败，请稍后重试',
            isError: true,
            retryPrompt: text,
            retryReferences: attachedRefs.length > 0 ? attachedRefs : undefined,
          },
        ]);
        return;
      }

      const nextVersions = data.versions ?? versions;
      if (data.board) {
        onBoardUpdated(data.board, nextVersions);
      }

      const matchedSnapshot = data.board
        ? nextVersions.find((v) => v.version === data.board!.version) ?? nextVersions[0]
        : undefined;

      onUpsertSessionMessages(originBoard.id, sessionId, sessionTitle, [
        ...nextHistory,
        {
          id: createMessageId('a'),
          role: 'assistant',
          content: data.explanation || '已完成绘制并自动保存版本快照。',
          versionId: matchedSnapshot?.id,
          versionNumber: matchedSnapshot?.version ?? data.board?.version,
        },
      ]);
    } catch {
      onUpsertSessionMessages(originBoard.id, sessionId, sessionTitle, [
        ...nextHistory,
        {
          id: createMessageId('e'),
          role: 'assistant',
          content: '无法连接本地服务，请稍后重试',
          isError: true,
          retryPrompt: text,
          retryReferences: attachedRefs.length > 0 ? attachedRefs : undefined,
        },
      ]);
    } finally {
      setRunningSessions((prev) => {
        const copy = { ...prev };
        delete copy[sessionId];
        return copy;
      });
    }
  };

  const handleRestore = async (versionId: string) => {
    if (!board || restoringId || readOnly) return;
    setRestoringId(versionId);
    try {
      const res = await fetch(`/api/ideas/${encodeURIComponent(board.id)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        board?: IdeaBoardRecord;
        versions?: IdeaBoardVersionRecord[];
      };
      if (data.board) {
        onBoardUpdated(data.board, data.versions ?? versions);
      }
    } finally {
      setRestoringId(null);
    }
  };

  const handleStartNewSession = () => {
    setOpenMenu(null);
    setActiveTab('chat');
    setNeedsModelConfig(false);
    setReferences([]);
    const pool = getCachedPool(kind) ?? fallbackSuggestionPool(kind);
    setExampleMap((prev) => ({
      ...prev,
      [kind]: pickRandomSuggestions(pool, DISPLAY_SUGGESTION_COUNT),
    }));
    onCreateNewSession();
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const canSend = !readOnly && !running && Boolean(prompt.trim()) && Boolean(board);

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)]">
      {/* 1. 顶栏（52px 与中央工具栏齐平）：精简双 Tab + 右侧收起按钮 */}
      <div
        data-tauri-drag-region
        className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5"
      >
        <div className="flex items-center gap-1" role="tablist" aria-label="对话面板视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chat'}
            onClick={() => {
              setActiveTab('chat');
              setOpenMenu(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer ${
              activeTab === 'chat'
                ? 'bg-[var(--surface-subtle)] text-gray-900'
                : 'text-gray-500 hover:bg-[var(--surface-hover)] hover:text-gray-900'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>{kind === 'diagram' ? '思维对话' : '手绘对话'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'versions'}
            onClick={() => {
              setActiveTab('versions');
              setOpenMenu(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer ${
              activeTab === 'versions'
                ? 'bg-[var(--surface-subtle)] text-gray-900'
                : 'text-gray-500 hover:bg-[var(--surface-hover)] hover:text-gray-900'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>快照</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer"
          title="收起对话面板"
          aria-label="收起对话面板"
        >
          <PanelRight className="h-4 w-4" />
        </button>
      </div>

      {/* 2. 次级栏：会话下拉 + 新建 / 快照计数 */}
      <div className="flex h-[44px] shrink-0 items-center justify-between px-4">
        {activeTab === 'chat' ? (
          <>
            <div ref={sessionMenuRef} className="relative min-w-0">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'session' ? null : 'session'))}
                className="inline-flex max-w-[240px] items-center gap-1 rounded-[var(--radius-xs)] px-1.5 py-1 -ml-1.5 text-[13.5px] font-medium text-gray-900 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                aria-haspopup="menu"
                aria-expanded={openMenu === 'session'}
              >
                <span className="truncate">{activeSession ? activeSession.title : '新对话'}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-400" />
              </button>

              {openMenu === 'session' && (
                <div
                  role="menu"
                  className="apple-popover animate-apple-pop absolute left-0 top-full z-40 mt-1.5 w-[256px] overflow-hidden p-1.5"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleStartNewSession}
                    className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-left text-[12.5px] font-medium text-gray-900 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5 text-gray-500" />
                    <span>新建对话</span>
                  </button>

                  {sessions.length > 0 && (
                    <>
                      <div className="my-1 border-t border-[var(--border-hairline)]" />
                      <div className="max-h-[240px] overflow-y-auto space-y-0.5">
                        {sessions.map((s) => {
                          const isCurrent = s.id === activeSessionId;
                          return (
                            <div
                              key={s.id}
                              className={`group flex items-center gap-1 rounded-[var(--radius-sm)] pr-1 transition-colors ${
                                isCurrent
                                  ? 'bg-[var(--surface-subtle)]'
                                  : 'hover:bg-[var(--surface-hover)]'
                              }`}
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  onSelectSession(s.id);
                                  setOpenMenu(null);
                                }}
                                className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left cursor-pointer"
                              >
                                <Check
                                  className={`h-3.5 w-3.5 shrink-0 ${
                                    isCurrent ? 'text-gray-900 opacity-100' : 'opacity-0'
                                  }`}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate text-[12.5px] text-gray-800">
                                      {s.title}
                                    </span>
                                    {runningSessions[s.id] && (
                                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-gray-400" />
                                    )}
                                  </div>
                                  <div className="text-[11px] text-gray-400">
                                    {s.messages.length} 条消息
                                  </div>
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteSession(s.id);
                                }}
                                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-gray-400 opacity-0 group-hover:opacity-100 hover:bg-[var(--surface-sidebar-hover)] hover:text-[var(--apple-red)] transition-all cursor-pointer"
                                title="删除此对话"
                                aria-label="删除此对话"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleStartNewSession}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer"
              title="新建对话"
              aria-label="新建对话"
            >
              <Plus className="h-4 w-4" />
            </button>
          </>
        ) : (
          <>
            <span className="text-[13.5px] font-medium text-gray-900">版本快照</span>
            <span className="font-mono text-[12px] text-gray-400">共 {versions.length} 版</span>
          </>
        )}
      </div>

      {/* 3. 主滚动内容区 */}
      {activeTab === 'chat' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {messages.length === 0 ? (
            <div className="flex flex-1 flex-col justify-end px-4 pb-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-gray-900">
                  有什么我可以帮你的？
                </h2>
                <button
                  type="button"
                  onClick={handleRefreshSuggestions}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-gray-400 hover:bg-[var(--surface-hover)] hover:text-gray-700 transition-colors cursor-pointer"
                  title="换一批示例"
                  aria-label="换一批示例"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      fetchingKinds[kind] ? 'animate-spin' : ''
                    }`}
                  />
                </button>
              </div>
              <div className="mt-3.5 flex flex-wrap gap-2">
                {exampleMap[kind].map((item) => (
                  <button
                    key={item.prompt}
                    type="button"
                    disabled={readOnly || running || !board}
                    onClick={() =>
                      void handleGenerate(
                        item.prompt,
                        item.reference ? [item.reference] : undefined
                      )
                    }
                    title={
                      item.reference
                        ? `自动引用：${item.reference.kbName ? `${item.reference.kbName} · ` : ''}${item.reference.title}`
                        : undefined
                    }
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-1.5 text-left text-[12px] leading-snug text-gray-600 transition-colors hover:border-[var(--border-control)] hover:bg-[var(--surface-hover)] hover:text-gray-900 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    {item.reference &&
                      (item.reference.type === 'note' ? (
                        <FileText className="h-3 w-3 shrink-0 text-gray-400" />
                      ) : (
                        <BookOpen className="h-3 w-3 shrink-0 text-gray-400" />
                      ))}
                    <span className="truncate">{item.prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
              {messages.map((m) => {
                if (m.role === 'user') {
                  return (
                    <div key={m.id} className="flex flex-col items-end gap-1.5">
                      {m.references && m.references.length > 0 && (
                        <div className="flex max-w-[86%] flex-wrap justify-end gap-1">
                          {m.references.map((ref) => (
                            <span
                              key={`${ref.type}:${ref.id}`}
                              className="inline-flex max-w-[180px] items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] text-gray-500"
                              title={ref.kbName ? `${ref.kbName} · ${ref.title}` : ref.title}
                            >
                              {ref.type === 'note' ? (
                                <FileText className="h-3 w-3 shrink-0 text-gray-400" />
                              ) : (
                                <BookOpen className="h-3 w-3 shrink-0 text-gray-400" />
                              )}
                              <span className="truncate">{ref.title}</span>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="max-w-[86%] rounded-[18px] rounded-br-[6px] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-[13px] leading-[1.6] text-gray-900 whitespace-pre-wrap break-words">
                        {m.content}
                      </div>
                    </div>
                  );
                }

                if (m.isError) {
                  return (
                    <div
                      key={m.id}
                      className="rounded-[12px] border border-[var(--apple-red)]/25 bg-[var(--apple-red-soft)] px-3.5 py-2.5 text-[12.5px] leading-[1.6] text-[var(--apple-red)] space-y-2"
                    >
                      <div className="whitespace-pre-wrap break-words">{m.content}</div>
                      {m.retryPrompt && !readOnly && (
                        <button
                          type="button"
                          disabled={running || !board}
                          onClick={() =>
                            void handleGenerate(m.retryPrompt, m.retryReferences)
                          }
                          className="inline-flex items-center gap-1 rounded-[var(--radius-xs)] border border-[var(--apple-red)]/25 bg-[var(--surface-elevated)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--apple-red)] hover:opacity-85 transition-opacity cursor-pointer disabled:opacity-45"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>重试</span>
                        </button>
                      )}
                    </div>
                  );
                }

                return (
                  <div key={m.id} className="space-y-1.5">
                    <div className="text-[13px] leading-[1.65] text-gray-700 whitespace-pre-wrap break-words">
                      {m.content}
                    </div>
                    {m.versionId && m.versionNumber !== undefined && (() => {
                      const snap = versions.find((v) => v.id === m.versionId);
                      const isCurrent = Boolean(board && snap && snap.content === board.content);
                      return (
                        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/70 px-2.5 py-0.5 text-[11px] text-gray-500">
                          <span className="font-mono">v{m.versionNumber}</span>
                          {isCurrent ? (
                            <span className="text-gray-400">当前版本</span>
                          ) : (
                            !readOnly && (
                              <button
                                type="button"
                                disabled={restoringId === m.versionId}
                                onClick={() => void handleRestore(m.versionId!)}
                                className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900 transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {restoringId === m.versionId ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-3 w-3" />
                                )}
                                恢复到此版
                              </button>
                            )
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}

              {running && (
                <div className="inline-flex items-center gap-2 text-[12.5px] text-gray-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>正在绘制并同步画布...</span>
                </div>
              )}

              {needsModelConfig && (
                <button
                  type="button"
                  onClick={() => openSettingsModal('models')}
                  className="apple-btn-secondary h-8 w-full text-[12px] cursor-pointer"
                >
                  <Settings className="h-3.5 w-3.5" />
                  前往「设置 → AI 模型」配置
                </button>
              )}
            </div>
          )}

          {/* 4. 底部悬浮输入卡片（无顶部横线分割） */}
          <div className="shrink-0 px-4 pb-4 pt-1">
            <div
              ref={referencesMenuRef}
              className="relative rounded-[20px] border border-[var(--border-control)] bg-[var(--surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-[border-color,box-shadow] focus-within:border-gray-300 dark:focus-within:border-gray-600 focus-within:shadow-[var(--shadow-card)]"
            >
              {/* 引用选择器浮层：与输入卡片等宽对齐，避免窄栏下向右溢出 */}
              {openMenu === 'references' && (
                <div
                  role="dialog"
                  aria-label="引用笔记或知识库文档"
                  className="apple-popover animate-apple-pop absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden p-2"
                >
                  {/* 顶部分类切换：笔记 | 知识库 */}
                  <div className="flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--surface-subtle)] p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRefTab('note');
                        void loadNotes();
                      }}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-xs)] px-2 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                        refTab === 'note'
                          ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                          : 'text-gray-500 hover:text-gray-900'
                      }`}
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span>笔记</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRefTab('kb_doc');
                        void loadKbBases(kbUnavailable);
                      }}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-xs)] px-2 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                        refTab === 'kb_doc'
                          ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                          : 'text-gray-500 hover:text-gray-900'
                      }`}
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      <span>知识库</span>
                    </button>
                  </div>

                  {/* 搜索框 */}
                  <div className="relative mt-2">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                    <input
                      ref={refSearchInputRef}
                      type="text"
                      value={refQuery}
                      onChange={(e) => setRefQuery(e.target.value)}
                      placeholder={refTab === 'note' ? '搜索笔记标题...' : '搜索文档名称...'}
                      className="apple-input h-8 pl-8 pr-2.5 text-[12px]"
                    />
                  </div>

                  {/* 知识库选择条 */}
                  {refTab === 'kb_doc' && kbBases.length > 0 && (
                    <div className="mt-2 flex items-center gap-1 overflow-x-auto pb-0.5">
                      {kbBases.map((base) => {
                        const active = base.id === selectedKbId;
                        return (
                          <button
                            key={base.id}
                            type="button"
                            onClick={() => {
                              setSelectedKbId(base.id);
                              void loadKbDocs(base.id);
                            }}
                            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-gray-900 text-white'
                                : 'bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                            }`}
                          >
                            {base.name}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* 列表内容 */}
                  <div className="mt-2 max-h-[220px] overflow-y-auto space-y-0.5">
                    {refTab === 'note' ? (
                      notesLoading && !notesLoaded ? (
                        <div className="flex items-center justify-center gap-1.5 py-6 text-[12px] text-gray-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>正在加载笔记...</span>
                        </div>
                      ) : filteredNotes.length === 0 ? (
                        <div className="py-6 text-center text-[12px] text-gray-400">
                          {notesList.length === 0 ? '暂无可引用的笔记' : '未找到匹配的笔记'}
                        </div>
                      ) : (
                        filteredNotes.map((note) => {
                          const selected = references.some(
                            (r) => r.type === 'note' && r.id === note.id
                          );
                          const disabled = !selected && references.length >= MAX_REFERENCES;
                          return (
                            <button
                              key={note.id}
                              type="button"
                              disabled={disabled}
                              onClick={() =>
                                toggleReference({
                                  type: 'note',
                                  id: note.id,
                                  title: note.title || '未命名笔记',
                                })
                              }
                              className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                selected
                                  ? 'bg-[var(--surface-subtle)] text-gray-900 font-medium'
                                  : 'text-gray-700 hover:bg-[var(--surface-hover)] hover:text-gray-900'
                              }`}
                            >
                              <FileText className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                              <span className="min-w-0 flex-1 truncate text-[12.5px]">
                                {note.title || '未命名笔记'}
                              </span>
                              <Check
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  selected ? 'text-gray-900 opacity-100' : 'opacity-0'
                                }`}
                              />
                            </button>
                          );
                        })
                      )
                    ) : (kbBasesLoading && !kbBasesLoaded) ||
                      (kbDocsLoading && currentKbDocs.length === 0) ? (
                      <div className="flex items-center justify-center gap-1.5 py-6 text-[12px] text-gray-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>正在加载知识库...</span>
                      </div>
                    ) : kbUnavailable ? (
                      <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
                        <span className="text-[12px] text-gray-400">
                          知识库引擎未启动或暂不可用
                        </span>
                        <button
                          type="button"
                          onClick={() => void loadKbBases(true)}
                          className="apple-btn-secondary h-7 px-3 text-[11.5px] cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>重试</span>
                        </button>
                      </div>
                    ) : kbBases.length === 0 ? (
                      <div className="py-6 text-center text-[12px] text-gray-400">
                        暂无可用的知识库
                      </div>
                    ) : filteredKbDocs.length === 0 ? (
                      <div className="py-6 text-center text-[12px] text-gray-400">
                        {currentKbDocs.length === 0 ? '该知识库下暂无文档' : '未找到匹配的文档'}
                      </div>
                    ) : (
                      filteredKbDocs.map((doc) => {
                        const selected = references.some(
                          (r) => r.type === 'kb_doc' && r.id === doc.id
                        );
                        const disabled = !selected && references.length >= MAX_REFERENCES;
                        return (
                          <button
                            key={doc.id}
                            type="button"
                            disabled={disabled}
                            onClick={() =>
                              toggleReference({
                                type: 'kb_doc',
                                id: doc.id,
                                title: doc.title || '未命名文档',
                                kbName: activeKbName,
                              })
                            }
                            className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              selected
                                ? 'bg-[var(--surface-subtle)] text-gray-900 font-medium'
                                : 'text-gray-700 hover:bg-[var(--surface-hover)] hover:text-gray-900'
                            }`}
                          >
                            <BookOpen className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                            <span className="min-w-0 flex-1 truncate text-[12.5px]">
                              {doc.title || '未命名文档'}
                            </span>
                            <Check
                              className={`h-3.5 w-3.5 shrink-0 ${
                                selected ? 'text-gray-900 opacity-100' : 'opacity-0'
                              }`}
                            />
                          </button>
                        );
                      })
                    )}
                  </div>

                  {references.length > 0 && (
                    <div className="mt-1.5 flex items-center justify-between border-t border-[var(--border-hairline)] px-1 pt-1.5 text-[11px] text-gray-400">
                      <span>
                        已引用 {references.length}/{MAX_REFERENCES}
                      </span>
                      <button
                        type="button"
                        onClick={() => setReferences([])}
                        className="text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
                      >
                        清空
                      </button>
                    </div>
                  )}
                </div>
              )}

              {references.length > 0 && (
                <div className="flex flex-wrap gap-1.5 px-3.5 pt-3">
                  {references.map((ref) => (
                    <span
                      key={`${ref.type}:${ref.id}`}
                      className="inline-flex max-w-[210px] items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-subtle)] pl-2 pr-1 py-0.5 text-[11.5px] text-gray-700"
                      title={ref.kbName ? `${ref.kbName} · ${ref.title}` : ref.title}
                    >
                      {ref.type === 'note' ? (
                        <FileText className="h-3 w-3 shrink-0 text-gray-400" />
                      ) : (
                        <BookOpen className="h-3 w-3 shrink-0 text-gray-400" />
                      )}
                      <span className="truncate">{ref.title}</span>
                      <button
                        type="button"
                        onClick={() => removeReference(ref.type, ref.id)}
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer"
                        title="移除引用"
                        aria-label={`移除引用 ${ref.title}`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                ref={textareaRef}
                rows={2}
                value={prompt}
                disabled={readOnly || running || !board}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (
                    (e.key === 'Enter' && !e.shiftKey) ||
                    ((e.metaKey || e.ctrlKey) && e.key === 'Enter')
                  ) {
                    e.preventDefault();
                    void handleGenerate();
                  }
                }}
                placeholder={
                  readOnly
                    ? '只读模式下暂不可用对话生成'
                    : !board
                    ? '请先新建或选择一个画布后再开始对话'
                    : kind === 'diagram'
                    ? '描述图表需求或修改任何细节'
                    : '描述草图需求或补充任何想法'
                }
                className="min-h-[54px] max-h-[160px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[13.5px] leading-[1.55] text-gray-900 placeholder:text-gray-400 focus:outline-none disabled:opacity-60"
              />

              <div className="flex items-center justify-between gap-2 px-3 pb-3 pt-1.5">
                {/* 左侧工具：引用笔记/知识库 + 手绘写入模式 */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={readOnly || running}
                    onClick={() => {
                      setRefQuery('');
                      const willOpen = openMenu !== 'references';
                      setOpenMenu(willOpen ? 'references' : null);
                      if (willOpen) {
                        if (refTab === 'note') void loadNotes();
                        else void loadKbBases(kbUnavailable);
                      }
                    }}
                    className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      openMenu === 'references' || references.length > 0
                        ? 'border-[var(--border-control)] bg-[var(--surface-subtle)] text-gray-900'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-gray-600 hover:border-[var(--border-control)] hover:bg-[var(--surface-hover)] hover:text-gray-900'
                    }`}
                    title="引用笔记或知识库文档"
                    aria-label="引用笔记或知识库文档"
                    aria-haspopup="dialog"
                    aria-expanded={openMenu === 'references'}
                  >
                    <Plus className="h-4 w-4" />
                  </button>

                  {kind === 'sketch' && (
                    <div ref={sketchModeMenuRef} className="relative">
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() =>
                          setOpenMenu((m) => (m === 'sketchMode' ? null : 'sketchMode'))
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-2.5 text-[12px] text-gray-600 hover:border-[var(--border-control)] hover:bg-[var(--surface-hover)] hover:text-gray-900 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        title="画布写入方式"
                        aria-haspopup="menu"
                        aria-expanded={openMenu === 'sketchMode'}
                      >
                        <Layers className="h-3.5 w-3.5 text-gray-500" />
                        <span>{sketchMode === 'replace' ? '重绘' : '追加'}</span>
                      </button>

                      {openMenu === 'sketchMode' && (
                        <div
                          role="menu"
                          className="apple-popover animate-apple-pop absolute bottom-full left-0 z-40 mb-2 w-[212px] p-1.5"
                        >
                          <div className="px-2.5 py-1.5 text-[11px] font-medium text-gray-400">
                            写入方式
                          </div>
                          {(
                            [
                              {
                                value: 'replace' as const,
                                label: '重绘整张',
                                desc: '用新草图替换当前画布内容',
                              },
                              {
                                value: 'append' as const,
                                label: '画布追加',
                                desc: '保留已有元素并补充新内容',
                              },
                            ] as const
                          ).map((opt) => {
                            const selected = sketchMode === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setSketchMode(opt.value);
                                  setOpenMenu(null);
                                }}
                                className={`flex w-full items-start gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-left transition-colors cursor-pointer ${
                                  selected
                                    ? 'bg-[var(--surface-subtle)]'
                                    : 'hover:bg-[var(--surface-hover)]'
                                }`}
                              >
                                <Check
                                  className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                    selected ? 'text-gray-900 opacity-100' : 'opacity-0'
                                  }`}
                                />
                                <div className="min-w-0">
                                  <div className="text-[12.5px] font-medium text-gray-900">
                                    {opt.label}
                                  </div>
                                  <div className="text-[11px] text-gray-400">{opt.desc}</div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 右侧工具：模型选择器 + 圆形发送按钮 */}
                <div className="flex items-center gap-1.5">
                  <div ref={modelMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        const willOpen = openMenu !== 'model';
                        setOpenMenu(willOpen ? 'model' : null);
                        if (willOpen) void loadModels();
                      }}
                      className="inline-flex h-8 max-w-[144px] items-center gap-1 rounded-full px-2.5 text-[12.5px] text-gray-600 hover:bg-[var(--surface-hover)] hover:text-gray-900 transition-colors cursor-pointer"
                      aria-haspopup="menu"
                      aria-expanded={openMenu === 'model'}
                      title={selectedModel || defaultModelName || '使用默认对话模型'}
                    >
                      <span className="truncate">
                        {selectedModel ? shortModelLabel(selectedModel) : '自动'}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                    </button>

                    {openMenu === 'model' && (
                      <div
                        role="menu"
                        className="apple-popover animate-apple-pop absolute bottom-full right-0 z-40 mb-2 w-[248px] overflow-hidden p-1.5"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSelectedModel(null);
                            setOpenMenu(null);
                          }}
                          className={`flex w-full items-start gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            selectedModel === null
                              ? 'bg-[var(--surface-subtle)]'
                              : 'hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <Check
                            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                              selectedModel === null ? 'text-gray-900 opacity-100' : 'opacity-0'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] font-medium text-gray-900">自动</div>
                            <div className="truncate text-[11px] text-gray-400">
                              {defaultModelName
                                ? `${providerName ? `${providerName} · ` : ''}${defaultModelName}`
                                : '使用系统默认对话模型'}
                            </div>
                          </div>
                        </button>

                        {availableModels.length > 0 && (
                          <>
                            <div className="my-1 border-t border-[var(--border-hairline)]" />
                            <div className="max-h-[180px] overflow-y-auto space-y-0.5">
                              {availableModels.map((model) => {
                                const isSelected = selectedModel === model;
                                return (
                                  <button
                                    key={model}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setSelectedModel(model);
                                      setOpenMenu(null);
                                    }}
                                    className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                                      isSelected
                                        ? 'bg-[var(--surface-subtle)] text-gray-900 font-medium'
                                        : 'text-gray-700 hover:bg-[var(--surface-hover)] hover:text-gray-900'
                                    }`}
                                  >
                                    <Check
                                      className={`h-3.5 w-3.5 shrink-0 ${
                                        isSelected ? 'text-gray-900 opacity-100' : 'opacity-0'
                                      }`}
                                    />
                                    <span className="truncate font-mono text-[11.5px]">
                                      {model}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        )}

                        <div className="my-1 border-t border-[var(--border-hairline)]" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenu(null);
                            openSettingsModal('models');
                          }}
                          className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[12px] text-gray-600 hover:bg-[var(--surface-hover)] hover:text-gray-900 transition-colors cursor-pointer"
                        >
                          <Settings className="h-3.5 w-3.5 text-gray-400" />
                          <span>配置 AI 模型...</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!canSend}
                    onClick={() => void handleGenerate()}
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all ${
                      canSend
                        ? 'bg-gray-900 text-white hover:opacity-90 cursor-pointer'
                        : 'bg-[var(--surface-subtle)] text-gray-300 dark:text-gray-600 cursor-not-allowed'
                    }`}
                    title="发送 (Enter)"
                    aria-label="发送"
                  >
                    {running ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ArrowUp className="h-4 w-4" strokeWidth={2.1} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* 版本快照视图 */
        <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
          {versions.length === 0 ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-[12.5px] text-gray-400">
              暂无版本快照，编辑或对话生成后会自动记录
            </div>
          ) : (
            versions.map((v) => {
              const badge = sourceBadge(v.source);
              const isCurrent = Boolean(board && v.content === board.content);
              return (
                <div
                  key={v.id}
                  className="rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[12px] font-semibold text-gray-900">
                        v{v.version}
                      </span>
                      <span
                        className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10.5px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="truncate text-[11px] text-gray-400">
                        {formatRelativeTime(v.created_at)}
                      </span>
                    </div>

                    {isCurrent ? (
                      <span className="shrink-0 text-[11px] text-gray-400">当前版本</span>
                    ) : (
                      !readOnly && (
                        <button
                          type="button"
                          disabled={restoringId === v.id}
                          onClick={() => void handleRestore(v.id)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[11px] font-medium text-gray-600 hover:bg-[var(--surface-hover)] hover:text-gray-900 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {restoringId === v.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3 w-3" />
                          )}
                          恢复到此版
                        </button>
                      )
                    )}
                  </div>

                  {v.note && (
                    <div className="text-[12px] leading-relaxed text-gray-600 break-words">
                      {v.note}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
