'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowDownUp,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderClosed,
  FolderPlus,
  Library,
  Loader2,
  Lock,
  MoreHorizontal,
  Network,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { EngineRuntimeStatus, EnrichedKnowledgeBase } from '@/lib/weknora/types';

export type KbListSortKey = 'custom' | 'updated' | 'name' | 'count';

type KnowledgeBaseListViewProps = {
  bases: EnrichedKnowledgeBase[];
  loading: boolean;
  startingEngine: boolean;
  engineStatus: EngineRuntimeStatus | null;
  pinnedIds: string[];
  onTogglePin: (kbId: string) => void;
  onSelectKb: (kbId: string) => void;
  onCreateKb: () => void;
  onEditKb: (kb: EnrichedKnowledgeBase) => void;
  onDeleteKb: (kb: EnrichedKnowledgeBase) => void;
  onOpenSearch: () => void;
  onReorderKbs: (sourceId: string, targetId: string) => void;
};

const SORT_OPTIONS: Array<{ value: KbListSortKey; label: string }> = [
  { value: 'custom', label: '自定义排序' },
  { value: 'updated', label: '最近更新' },
  { value: 'name', label: '名称 A-Z' },
  { value: 'count', label: '文档数量' },
];

function formatShortDate(raw?: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const yy = String(d.getFullYear()).slice(2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatMcpLabel(access: EnrichedKnowledgeBase['mcp_access']): {
  label: string;
  isPrivate: boolean;
} {
  if (access === 'private') return { label: '仅自己可见', isPrivate: true };
  if (access === 'readwrite') return { label: 'MCP 可读写', isPrivate: false };
  return { label: 'MCP 只读', isPrivate: false };
}

export default function KnowledgeBaseListView({
  bases,
  loading,
  startingEngine,
  engineStatus,
  pinnedIds,
  onTogglePin,
  onSelectKb,
  onCreateKb,
  onEditKb,
  onDeleteKb,
  onOpenSearch,
  onReorderKbs,
}: KnowledgeBaseListViewProps) {
  const [keyword, setKeyword] = useState('');
  const [sortBy, setSortBy] = useState<KbListSortKey>('custom');
  const [sortOpen, setSortOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [othersCollapsed, setOthersCollapsed] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const sortMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!sortOpen && !openMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (sortOpen && sortMenuRef.current && !sortMenuRef.current.contains(target)) {
        setSortOpen(false);
      }
      if (openMenuId && !target?.closest('[data-kb-card-menu]')) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [sortOpen, openMenuId]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const { pinnedBases, otherBases } = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    const filtered = q
      ? bases.filter(
          (b) =>
            b.name.toLowerCase().includes(q) ||
            (b.description || '').toLowerCase().includes(q)
        )
      : [...bases];

    const sortList = (list: EnrichedKnowledgeBase[]) => {
      if (sortBy === 'custom') return list;
      return [...list].sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name, 'zh-CN');
        if (sortBy === 'count') {
          return (b.knowledge_count ?? 0) - (a.knowledge_count ?? 0);
        }
        const ta = new Date(a.updated_at || a.created_at || 0).getTime();
        const tb = new Date(b.updated_at || b.created_at || 0).getTime();
        return tb - ta;
      });
    };

    const pinned = sortList(filtered.filter((b) => pinnedSet.has(b.id) || b.is_pinned));
    const others = sortList(filtered.filter((b) => !pinnedSet.has(b.id) && !b.is_pinned));
    return { pinnedBases: pinned, otherBases: others };
  }, [bases, keyword, sortBy, pinnedSet]);

  const totalVisible = pinnedBases.length + otherBases.length;
  const activeSortLabel = SORT_OPTIONS.find((o) => o.value === sortBy)?.label || '自定义排序';
  const canDragReorder = sortBy === 'custom' && !keyword.trim() && bases.length > 1;

  const renderCard = (kb: EnrichedKnowledgeBase) => {
    const isPinned = pinnedSet.has(kb.id) || Boolean(kb.is_pinned);
    const isMenuOpen = openMenuId === kb.id;
    const isDragging = draggingId === kb.id;
    const isDragOver = dragOverId === kb.id && draggingId !== kb.id;
    const mcp = formatMcpLabel(kb.mcp_access);
    const dateLabel = formatShortDate(kb.updated_at || kb.created_at);

    return (
      <div
        key={kb.id}
        role="button"
        tabIndex={0}
        draggable={canDragReorder}
        onDragStart={(e) => {
          if (!canDragReorder) return;
          setDraggingId(kb.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', kb.id);
        }}
        onDragOver={(e) => {
          if (!draggingId || draggingId === kb.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dragOverId !== kb.id) setDragOverId(kb.id);
        }}
        onDragLeave={() => {
          if (dragOverId === kb.id) setDragOverId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const source = draggingId;
          setDraggingId(null);
          setDragOverId(null);
          if (source && source !== kb.id) {
            onReorderKbs(source, kb.id);
          }
        }}
        onDragEnd={() => {
          setDraggingId(null);
          setDragOverId(null);
        }}
        onClick={() => onSelectKb(kb.id)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onSelectKb(kb.id);
          }
        }}
        className={`group relative flex min-h-[136px] flex-col rounded-xl border bg-[var(--surface-elevated)] p-3.5 text-left transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-900/30 ${
          isDragOver
            ? 'border-gray-900 ring-2 ring-gray-900/20'
            : 'border-[var(--border-hairline)] hover:border-[var(--border-control)] hover:shadow-[0_1px_2px_rgba(15,23,42,0.04),0_4px_12px_rgba(15,23,42,0.05)]'
        } ${isDragging ? 'opacity-45' : ''}`}
      >
        {/* 卡片头部：图标 + 标题 + 悬停操作 */}
        <div className="mb-1.5 flex min-h-[28px] items-center gap-2 pr-[60px]">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-gray-600 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:text-gray-900">
            <FolderClosed className="h-3.5 w-3.5" strokeWidth={1.9} />
          </span>
          <span
            className="min-w-0 flex-1 truncate text-[14px] font-semibold leading-5 text-gray-900"
            title={kb.name}
          >
            {kb.name}
          </span>
        </div>

        {/* 右上角快捷置顶 + 更多菜单（参照 WeKnora：已置顶常显，其余 hover 显现） */}
        <div
          className="absolute right-2 top-2.5 flex items-center gap-0.5"
          data-kb-card-menu
          onClick={(e) => e.stopPropagation()}
        >
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenuId(isMenuOpen ? null : kb.id)}
              className={`flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800 transition-opacity ${
                isMenuOpen
                  ? 'opacity-100 bg-[var(--surface-subtle)] text-gray-900'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              }`}
              title="更多操作"
              aria-label="更多操作"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {isMenuOpen && (
              <div className="apple-popover animate-apple-pop absolute right-0 top-8 z-30 w-40 p-1.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenuId(null);
                    onTogglePin(kb.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                >
                  {isPinned ? (
                    <PinOff className="h-3.5 w-3.5 text-gray-400" />
                  ) : (
                    <Pin className="h-3.5 w-3.5 text-gray-400" />
                  )}
                  {isPinned ? '取消置顶' : '置顶知识库'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenuId(null);
                    onEditKb(kb);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                >
                  <Settings className="h-3.5 w-3.5 text-gray-400" />
                  知识库设置
                </button>
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenuId(null);
                    onDeleteKb(kb);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-600 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除知识库
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onTogglePin(kb.id)}
            title={isPinned ? '取消置顶' : '置顶知识库'}
            aria-label={isPinned ? '取消置顶' : '置顶知识库'}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-all ${
              isPinned
                ? 'opacity-100 text-amber-500 hover:bg-[var(--surface-subtle)]'
                : 'opacity-0 text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-amber-500 group-hover:opacity-100 group-focus-within:opacity-100'
            }`}
          >
            <Pin className={`h-3.5 w-3.5 ${isPinned ? 'fill-amber-500/20' : ''}`} />
          </button>
        </div>

        {/* 卡片描述 */}
        <div className="mb-2.5 min-h-[38px] flex-1">
          <p
            className={`line-clamp-2 text-[12.5px] leading-[19px] ${
              kb.description ? 'text-gray-500' : 'text-gray-400/80'
            }`}
            title={kb.description || '暂无简介'}
          >
            {kb.description || '暂无简介'}
          </p>
        </div>

        {/* 卡片底部指标与能力徽标 */}
        <div className="mt-auto flex items-center justify-between gap-2 pt-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-gray-500">
            <span
              className="inline-flex items-center gap-1 tabular-nums text-gray-600"
              title={`共 ${kb.knowledge_count ?? 0} 篇文档`}
            >
              <FileText className="h-3.5 w-3.5 text-gray-400" />
              <span>{kb.knowledge_count ?? 0}</span>
              {kb.is_processing && (
                <Loader2 className="h-3 w-3 animate-spin text-amber-500" aria-label="解析中" />
              )}
            </span>

            {kb.indexing_strategy?.wiki_enabled && (
              <span
                className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300"
                title="已开启自动 Wiki 与知识图谱"
              >
                <Network className="h-3 w-3" />
                Wiki
              </span>
            )}

            <span
              className={`inline-flex items-center gap-1 text-[11px] ${
                mcp.isPrivate ? 'text-gray-400' : 'text-gray-400'
              }`}
              title={mcp.label}
            >
              {mcp.isPrivate ? (
                <Lock className="h-3 w-3" />
              ) : (
                <Bot className="h-3 w-3" />
              )}
            </span>
          </div>

          {dateLabel && (
            <span className="shrink-0 text-[11px] tabular-nums text-gray-400">
              {dateLabel}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)] px-7 pt-5">
      {/* WeKnora 风格顶部标题与工具栏 */}
      <header className="mb-4 flex shrink-0 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Library className="h-5 w-5 text-gray-900 shrink-0" strokeWidth={2} />
            <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-gray-900 leading-7">
              知识库
            </h1>
            <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11.5px] font-medium tabular-nums text-gray-500">
              {bases.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 搜索知识库 */}
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索知识库..."
                className="apple-input h-8 w-44 pl-8 pr-7 text-[12.5px]"
              />
              {keyword && (
                <button
                  type="button"
                  onClick={() => setKeyword('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700"
                  aria-label="清空搜索"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* 排序下拉 */}
            <div className="relative" ref={sortMenuRef}>
              <button
                type="button"
                onClick={() => setSortOpen((v) => !v)}
                className="apple-btn-secondary h-8 px-2.5 text-[12px]"
              >
                <ArrowDownUp className="h-3.5 w-3.5 text-gray-400" />
                <span>{activeSortLabel}</span>
                <ChevronDown className="h-3 w-3 text-gray-400" />
              </button>
              {sortOpen && (
                <div className="apple-popover animate-apple-pop absolute right-0 top-9 z-30 w-36 p-1.5 text-[12px]">
                  {SORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setSortBy(opt.value);
                        setSortOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        sortBy === opt.value
                          ? 'bg-[var(--surface-sidebar-active)] font-medium text-gray-900'
                          : 'text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {sortBy === opt.value && <Check className="h-3.5 w-3.5" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 全库搜索问答入口 */}
            <button
              type="button"
              disabled={!engineStatus?.healthy || bases.length === 0}
              onClick={onOpenSearch}
              className="apple-btn-secondary h-8 px-3 text-[12px]"
            >
              <Search className="h-3.5 w-3.5" />
              <span>全库搜索问答</span>
            </button>

            {/* 创建知识库按钮 */}
            <button
              type="button"
              disabled={!engineStatus?.healthy}
              onClick={onCreateKb}
              className="apple-btn-primary h-8 px-3 text-[12px]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>创建知识库</span>
            </button>
          </div>
        </div>
        <p className="text-[12.5px] text-gray-500">
          本地优先的多格式文档解析、混合检索与自动 Wiki 知识图谱工作空间
        </p>
      </header>

      {/* 未配置 Embedding 提醒 */}
      {engineStatus && !engineStatus.embeddingConfigured && (
        <div className="mb-4 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-800">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>尚未配置向量模型（Embedding），文档入库后将无法完成语义索引。</span>
          </div>
          <Link
            href="/settings#kb-settings"
            className="shrink-0 font-semibold underline hover:text-amber-950"
          >
            前往配置 →
          </Link>
        </div>
      )}

      {/* 主滚动卡片网格区 */}
      <div className="flex-1 overflow-y-auto pb-8 pt-1">
        {loading && bases.length === 0 ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,268px),1fr))] gap-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="flex min-h-[136px] animate-pulse flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5"
              >
                <div className="mb-3 h-5 w-3/5 rounded bg-[var(--surface-subtle)]" />
                <div className="mb-1.5 h-3.5 w-full rounded bg-[var(--surface-subtle)]" />
                <div className="h-3.5 w-4/5 rounded bg-[var(--surface-subtle)]" />
                <div className="mt-auto flex items-center gap-2 pt-3">
                  <div className="h-4 w-10 rounded bg-[var(--surface-subtle)]" />
                  <div className="h-4 w-10 rounded bg-[var(--surface-subtle)]" />
                </div>
              </div>
            ))}
            {startingEngine && (
              <div className="col-span-full flex items-center justify-center gap-2 py-4 text-[12.5px] text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在唤醒本地知识库引擎...
              </div>
            )}
          </div>
        ) : bases.length === 0 ? (
          <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-control)] p-8 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-600">
              <Library className="h-6 w-6" />
            </div>
            <h2 className="text-[15px] font-semibold text-gray-900">还没有知识库</h2>
            <p className="mt-1 max-w-md text-[12.5px] leading-6 text-gray-500">
              创建你的第一个知识库，拖入 PDF、Word、Markdown 或网页链接，即可开启本地混合检索、自动 Wiki 百科与外部 MCP 访问。
            </p>
            {engineStatus?.healthy && (
              <button
                type="button"
                onClick={onCreateKb}
                className="apple-btn-primary mt-4 h-9 px-4 text-[12.5px]"
              >
                <Plus className="h-4 w-4" />
                创建第一个知识库
              </button>
            )}
          </div>
        ) : totalVisible === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center text-center text-[13px] text-gray-400">
            <Search className="mb-2 h-6 w-6 opacity-40" />
            <div>没有找到匹配「{keyword}」的知识库</div>
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="apple-btn-secondary mt-3 h-8 px-3 text-[12px]"
            >
              清空筛选
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* 置顶分组 */}
            {pinnedBases.length > 0 && (
              <section>
                <button
                  type="button"
                  onClick={() => setPinnedCollapsed((v) => !v)}
                  className="mb-2 flex items-center gap-1.5 px-1 py-0.5 text-[12px] font-medium text-gray-500 hover:text-gray-900"
                >
                  <Pin className="h-3.5 w-3.5 text-amber-500" />
                  <span>已置顶</span>
                  <span className="tabular-nums text-gray-400">{pinnedBases.length}</span>
                  {pinnedCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 text-gray-400" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                  )}
                </button>
                {!pinnedCollapsed && (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,268px),1fr))] gap-3">
                    {pinnedBases.map(renderCard)}
                  </div>
                )}
              </section>
            )}

            {/* 我的知识库分组 */}
            {otherBases.length > 0 && (
              <section>
                {pinnedBases.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setOthersCollapsed((v) => !v)}
                    className="mb-2 flex items-center gap-1.5 px-1 py-0.5 text-[12px] font-medium text-gray-500 hover:text-gray-900"
                  >
                    <FolderClosed className="h-3.5 w-3.5 text-gray-400" />
                    <span>我的知识库</span>
                    <span className="tabular-nums text-gray-400">{otherBases.length}</span>
                    {othersCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 text-gray-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                    )}
                  </button>
                )}
                {!othersCollapsed && (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,268px),1fr))] gap-3">
                    {otherBases.map(renderCard)}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
