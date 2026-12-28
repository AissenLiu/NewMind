'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpenText,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderClosed,
  Info,
  Network,
  Plus,
  Search,
  Settings,
  Trash2,
} from 'lucide-react';
import type { EnrichedKnowledgeBase } from '@/lib/weknora/types';

export type KbDetailTab = 'documents' | 'wiki' | 'graph';

type KnowledgeDetailHeaderProps = {
  kb: EnrichedKnowledgeBase;
  bases: EnrichedKnowledgeBase[];
  activeTab: KbDetailTab;
  onBackToList: () => void;
  onSwitchKb: (kbId: string) => void;
  onChangeTab: (tab: KbDetailTab) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onCreateKb: () => void;
  onDeleteKb: () => void;
};

const SUPPORTED_EXTS = [
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'md',
  'txt',
  'html',
  'csv',
  'json',
];

function formatDateTime(raw?: string): string {
  if (!raw) return '--';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '--';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export default function KnowledgeDetailHeader({
  kb,
  bases,
  activeTab,
  onBackToList,
  onSwitchKb,
  onChangeTab,
  onOpenSearch,
  onOpenSettings,
  onCreateKb,
  onDeleteKb,
}: KnowledgeDetailHeaderProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const switcherRef = useRef<HTMLDivElement | null>(null);
  const infoRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!switcherOpen && !infoOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (switcherOpen && switcherRef.current && !switcherRef.current.contains(target)) {
        setSwitcherOpen(false);
      }
      if (infoOpen && infoRef.current && !infoRef.current.contains(target)) {
        setInfoOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [switcherOpen, infoOpen]);

  // 参照 WeKnora KBSwitcherDropdown：当前知识库置顶显示
  const sortedSwitcherBases = useMemo(() => {
    const current = bases.find((b) => b.id === kb.id);
    if (!current) return bases;
    return [current, ...bases.filter((b) => b.id !== kb.id)];
  }, [bases, kb.id]);

  const mcpInfo = useMemo(() => {
    if (kb.mcp_access === 'private') {
      return { label: '仅自己可见', tone: 'bg-gray-100 text-gray-600' };
    }
    return { label: '允许 AI 检索', tone: 'bg-blue-50 text-blue-700' };
  }, [kb.mcp_access]);

  const tabs: Array<{ key: KbDetailTab; label: string; icon: typeof FileText }> = [
    { key: 'documents', label: '文档', icon: FileText },
    { key: 'wiki', label: 'Wiki', icon: BookOpenText },
    { key: 'graph', label: '图谱', icon: Network },
  ];

  return (
    <header
      data-tauri-drag-region
      className="shrink-0 border-b border-[var(--border-hairline)] px-6"
    >
      <div className="flex h-[52px] items-center justify-between gap-3">
        {/* 左侧面包屑 + 内联视图切换（统一 52px 顶栏基线） */}
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onBackToList}
            className="rounded-[var(--radius-sm)] px-1.5 py-1 text-[16px] font-semibold tracking-[-0.018em] text-gray-400 transition-colors hover:bg-[var(--surface-subtle)] hover:text-gray-900 cursor-pointer shrink-0"
          >
            知识库
          </button>

          <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />

          {/* 知识库下拉切换器 (KBSwitcherDropdown) */}
          <div className="relative min-w-0" ref={switcherRef}>
            <button
              type="button"
              onClick={() => setSwitcherOpen((v) => !v)}
              className={`inline-flex max-w-[240px] items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[16px] font-semibold tracking-[-0.018em] text-gray-900 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer ${
                switcherOpen ? 'bg-[var(--surface-subtle)]' : ''
              }`}
              title={kb.name}
            >
              <span className="truncate">{kb.name}</span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${
                  switcherOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {switcherOpen && (
              <div className="apple-popover animate-apple-pop absolute left-0 top-10 z-40 flex max-h-[min(60vh,400px)] w-64 flex-col overflow-hidden p-1.5">
                <div className="flex-1 space-y-0.5 overflow-y-auto">
                  {sortedSwitcherBases.map((item) => {
                    const isCurrent = item.id === kb.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSwitcherOpen(false);
                          if (!isCurrent) onSwitchKb(item.id);
                        }}
                        className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-[var(--surface-sidebar-active)] font-semibold text-gray-900'
                            : 'text-gray-700 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                        }`}
                      >
                        <FolderClosed
                          className={`h-3.5 w-3.5 shrink-0 ${
                            isCurrent ? 'text-gray-900 icon-active' : 'text-gray-400'
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate">{item.name}</span>
                        <span className="shrink-0 text-[11px] tabular-nums text-gray-400">
                          {item.knowledge_count ?? 0}
                        </span>
                        {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-gray-900" />}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1 border-t border-[var(--border-hairline)] pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSwitcherOpen(false);
                      onCreateKb();
                    }}
                    className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[13px] font-medium text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建知识库
                  </button>
                </div>
              </div>
            )}
          </div>

          <span className="mx-1 hidden sm:inline-block h-4 w-px bg-[var(--border-hairline)] shrink-0" />

          {/* 内联分段视图切换（严格同心圆角 10px - 2px = 8px） */}
          <div
            role="tablist"
            aria-label="知识库视图"
            className="apple-segment shrink-0"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onChangeTab(tab.key)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] px-3 text-[12px] transition-all cursor-pointer ${
                    isActive
                      ? 'apple-segment-active font-semibold'
                      : 'font-medium text-gray-500 hover:text-gray-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 右侧动作锚点：搜索问答 + 信息卡片 + 设置按钮 */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenSearch}
            className="apple-btn-secondary h-8 px-3 text-[13px] cursor-pointer"
            title="跨库或本库搜索与 AI 引用问答"
          >
            <Search className="h-3.5 w-3.5" />
            <span>搜索问答</span>
          </button>

          {/* 知识库信息浮层 (KBInfoPopover) */}
          <div className="relative" ref={infoRef}>
            <button
              type="button"
              onClick={() => setInfoOpen((v) => !v)}
              className={`flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
                infoOpen
                  ? 'bg-[var(--surface-subtle)] text-gray-900'
                  : 'text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
              }`}
              title="知识库信息"
              aria-label="知识库信息"
            >
              <Info className="h-4 w-4" />
            </button>

            {infoOpen && (
              <div className="apple-popover animate-apple-pop absolute right-0 top-10 z-40 flex max-h-[min(70vh,520px)] w-[336px] flex-col overflow-hidden p-4 text-[12px]">
                <div className="mb-3 border-b border-[var(--border-hairline)] pb-2.5 text-[14px] font-semibold text-gray-900">
                  知识库信息
                </div>
                <div className="flex-1 space-y-4 overflow-y-auto pr-0.5">
                  <section className="space-y-2">
                    <h4 className="flex items-center gap-2 text-[12px] font-semibold text-gray-900">
                      <span className="h-3.5 w-[3px] rounded-full bg-gray-900" />
                      基本信息
                    </h4>
                    {kb.description && (
                      <div className="flex gap-2">
                        <span className="w-16 shrink-0 text-gray-400">简介</span>
                        <span className="flex-1 text-gray-600 leading-relaxed">
                          {kb.description}
                        </span>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-gray-400">文档数</span>
                      <span className="font-medium tabular-nums text-gray-900">
                        {kb.knowledge_count ?? 0} 篇
                        {typeof kb.chunk_count === 'number' && kb.chunk_count > 0
                          ? `（${kb.chunk_count} 个分块）`
                          : ''}
                      </span>
                    </div>
                    {kb.created_at && (
                      <div className="flex gap-2">
                        <span className="w-16 shrink-0 text-gray-400">创建时间</span>
                        <span className="tabular-nums text-gray-600">
                          {formatDateTime(kb.created_at)}
                        </span>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-gray-400">支持格式</span>
                      <div className="flex flex-1 flex-wrap gap-1">
                        {SUPPORTED_EXTS.map((ext) => (
                          <span
                            key={ext}
                            className="rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-gray-500"
                          >
                            .{ext}
                          </span>
                        ))}
                      </div>
                    </div>
                  </section>

                  <section className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                    <h4 className="flex items-center gap-2 text-[12px] font-semibold text-gray-900">
                      <span className="h-3.5 w-[3px] rounded-full bg-gray-900" />
                      能力与权限
                    </h4>
                    <div className="flex items-center gap-2">
                      <span className="w-16 shrink-0 text-gray-400">AI 检索</span>
                      <span className={`rounded-[var(--radius-xs)] px-2 py-0.5 text-[11px] font-medium ${mcpInfo.tone}`}>
                        {mcpInfo.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-16 shrink-0 text-gray-400">已启用</span>
                      <div className="flex flex-wrap gap-1">
                        <span className="rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-gray-600">
                          混合检索
                        </span>
                        {kb.indexing_strategy?.wiki_enabled && (
                          <span className="rounded-[var(--radius-xs)] bg-[var(--apple-blue-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--apple-blue)]">
                            自动 Wiki
                          </span>
                        )}
                      </div>
                    </div>
                  </section>

                  <section className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                    <h4 className="flex items-center gap-2 text-[12px] font-semibold text-gray-900">
                      <span className="h-3.5 w-[3px] rounded-full bg-gray-900" />
                      分块配置
                    </h4>
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-gray-400">分块大小</span>
                      <span className="tabular-nums text-gray-700">
                        {kb.chunking_config?.chunk_size ?? 512} 字符
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-gray-400">分块重叠</span>
                      <span className="tabular-nums text-gray-700">
                        {kb.chunking_config?.chunk_overlap ?? 100} 字符
                      </span>
                    </div>
                  </section>

                  <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-3">
                    <button
                      type="button"
                      onClick={() => {
                        setInfoOpen(false);
                        onOpenSettings();
                      }}
                      className="text-[12px] font-medium text-gray-700 hover:text-gray-900 hover:underline cursor-pointer"
                    >
                      编辑知识库设置
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInfoOpen(false);
                        onDeleteKb();
                      }}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--apple-red)] hover:opacity-80 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除知识库
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 知识库设置按钮 */}
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 transition-colors hover:bg-[var(--surface-subtle)] hover:text-gray-900 cursor-pointer"
            title="知识库设置"
            aria-label="知识库设置"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
