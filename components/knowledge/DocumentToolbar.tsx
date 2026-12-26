'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  CheckSquare,
  ChevronDown,
  FilePlus2,
  Filter,
  Globe,
  LayoutGrid,
  List,
  Loader2,
  PenLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Tag,
  X,
} from 'lucide-react';
import type { WeKnoraTag } from '@/lib/weknora/types';

export type DocViewMode = 'list' | 'grid';
export type DocSortKey = 'updated_desc' | 'updated_asc' | 'name_asc' | 'name_desc' | 'size_desc';

export type DocFilterState = {
  fileType: string;
  parseStatus: string;
  source: string;
};

type DocumentToolbarProps = {
  kbName: string;
  docsTotal: number;
  visibleCount: number;
  docKeyword: string;
  onDocKeywordChange: (v: string) => void;
  tags: WeKnoraTag[];
  selectedTagId: string;
  onSelectTagId: (id: string) => void;
  onCreateTag: (name: string) => Promise<void>;
  filters: DocFilterState;
  onChangeFilters: (next: DocFilterState) => void;
  sortBy: DocSortKey;
  onChangeSortBy: (sort: DocSortKey) => void;
  viewMode: DocViewMode;
  onChangeViewMode: (mode: DocViewMode) => void;
  batchMode: boolean;
  onToggleBatchMode: () => void;
  hasDocs: boolean;
  failedDocsCount: number;
  retryingFailed: boolean;
  onReparseAllFailed: () => void;
  loadingDocs: boolean;
  uploading: boolean;
  onRefresh: () => void;
  onTriggerUploadFile: () => void;
  onOpenUrlModal: () => void;
  onOpenTextModal: () => void;
};

const FILE_TYPE_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'pdf', label: 'PDF' },
  { value: 'doc', label: 'Word (DOC/DOCX)' },
  { value: 'md', label: 'Markdown' },
  { value: 'sheet', label: '表格 (XLS/CSV)' },
  { value: 'ppt', label: '演示文稿 (PPT)' },
  { value: 'text', label: '纯文本 / JSON / HTML' },
  { value: 'url', label: '网页链接' },
];

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'completed', label: '已就绪' },
  { value: 'processing', label: '解析中' },
  { value: 'failed', label: '解析失败' },
  { value: 'draft', label: '草稿' },
];

const SOURCE_OPTIONS = [
  { value: '', label: '全部来源' },
  { value: 'file', label: '本地上传' },
  { value: 'url', label: '网页导入' },
  { value: 'manual', label: '手动文本' },
  { value: 'mcp', label: 'AI 写入' },
];

const SORT_OPTIONS: Array<{ value: DocSortKey; label: string; group: string }> = [
  { value: 'updated_desc', label: '最近更新（新→旧）', group: '按时间' },
  { value: 'updated_asc', label: '最近更新（旧→新）', group: '按时间' },
  { value: 'name_asc', label: '名称（A→Z）', group: '按名称与大小' },
  { value: 'name_desc', label: '名称（Z→A）', group: '按名称与大小' },
  { value: 'size_desc', label: '文件大小（大→小）', group: '按名称与大小' },
];

export default function DocumentToolbar({
  kbName,
  docsTotal,
  visibleCount,
  docKeyword,
  onDocKeywordChange,
  tags,
  selectedTagId,
  onSelectTagId,
  onCreateTag,
  filters,
  onChangeFilters,
  sortBy,
  onChangeSortBy,
  viewMode,
  onChangeViewMode,
  batchMode,
  onToggleBatchMode,
  hasDocs,
  failedDocsCount,
  retryingFailed,
  onReparseAllFailed,
  loadingDocs,
  uploading,
  onRefresh,
  onTriggerUploadFile,
  onOpenUrlModal,
  onOpenTextModal,
}: DocumentToolbarProps) {
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const [newTagName, setNewTagName] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);

  const filterRef = useRef<HTMLDivElement | null>(null);
  const sortRef = useRef<HTMLDivElement | null>(null);
  const addRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!filterOpen && !sortOpen && !addMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (filterOpen && filterRef.current && !filterRef.current.contains(target)) {
        setFilterOpen(false);
      }
      if (sortOpen && sortRef.current && !sortRef.current.contains(target)) {
        setSortOpen(false);
      }
      if (addMenuOpen && addRef.current && !addRef.current.contains(target)) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [filterOpen, sortOpen, addMenuOpen]);

  const activeFilterCount =
    (filters.fileType ? 1 : 0) +
    (filters.parseStatus ? 1 : 0) +
    (filters.source ? 1 : 0) +
    (selectedTagId ? 1 : 0);

  const isFiltering = activeFilterCount > 0 || Boolean(docKeyword.trim());
  const activeSortShort =
    SORT_OPTIONS.find((o) => o.value === sortBy)?.label.split('（')[0] || '最近更新';

  const selectedTag = tags.find((t) => t.id === selectedTagId) ?? null;

  const filteredTags = tagSearch.trim()
    ? tags.filter((t) => t.name.toLowerCase().includes(tagSearch.trim().toLowerCase()))
    : tags;

  const handleClearAllFilters = () => {
    onChangeFilters({ fileType: '', parseStatus: '', source: '' });
    onSelectTagId('');
  };

  const handleSubmitNewTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    setCreatingTag(true);
    try {
      await onCreateTag(newTagName.trim());
      setNewTagName('');
    } finally {
      setCreatingTag(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5 shrink-0">
      {/* 左侧路径 + 文档计数 + 已激活筛选标签 + 失败重试 */}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="truncate max-w-[200px] text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
          {kbName}
        </span>
        <span className="text-[12px] tabular-nums text-gray-400">
          {isFiltering
            ? `筛选出 ${visibleCount} 篇`
            : `共 ${docsTotal} 篇文档`}
        </span>

        {/* 快捷回显已激活的筛选条件 */}
        {selectedTag && (
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[12px] text-gray-700">
            <Tag className="h-3 w-3 text-gray-400" />
            {selectedTag.name}
            <button
              type="button"
              onClick={() => onSelectTagId('')}
              className="text-gray-400 hover:text-gray-800 cursor-pointer"
              aria-label="移除标签筛选"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        )}
        {filters.fileType && (
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[12px] text-gray-700">
            {FILE_TYPE_OPTIONS.find((o) => o.value === filters.fileType)?.label}
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, fileType: '' })}
              className="text-gray-400 hover:text-gray-800"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        )}
        {filters.parseStatus && (
          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[11.5px] text-gray-700">
            {STATUS_OPTIONS.find((o) => o.value === filters.parseStatus)?.label}
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, parseStatus: '' })}
              className="text-gray-400 hover:text-gray-800"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        )}
        {filters.source && (
          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[11.5px] text-gray-700">
            {SOURCE_OPTIONS.find((o) => o.value === filters.source)?.label}
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, source: '' })}
              className="text-gray-400 hover:text-gray-800"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        )}

        {failedDocsCount > 0 && (
          <button
            type="button"
            disabled={retryingFailed}
            onClick={onReparseAllFailed}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 text-[11.5px] font-medium text-red-700 transition-colors hover:bg-red-100"
            title="一键重新解析本库所有解析失败的文档"
          >
            {retryingFailed ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RotateCcw className="h-3 w-3" />
            )}
            重试失败 ({failedDocsCount})
          </button>
        )}
      </div>

      {/* 右侧 WeKnora 工具控件组：搜索 / 筛选浮层 / 批量 / 排序 / 视图切换 / + 添加文档 */}
      <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
        {/* 文档搜索框 */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={docKeyword}
            onChange={(e) => onDocKeywordChange(e.target.value)}
            placeholder="搜索文档..."
            className="apple-input h-8 w-[196px] pl-8 pr-7 text-[12.5px]"
          />
          {docKeyword && (
            <button
              type="button"
              onClick={() => onDocKeywordChange('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700"
              aria-label="清空搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* 筛选浮层按钮 (WeKnora doc-filter-toggle + doc-filter-panel) */}
        <div className="relative" ref={filterRef}>
          <button
            type="button"
            onClick={() => setFilterOpen((v) => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              filterOpen || activeFilterCount > 0
                ? 'border-[var(--border-control)] bg-[var(--surface-subtle)] text-gray-900'
                : 'border-[var(--border-hairline)] bg-transparent text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-gray-900 px-1 text-[10px] font-semibold tabular-nums text-white">
                {activeFilterCount}
              </span>
            )}
          </button>

          {filterOpen && (
            <section className="apple-popover animate-apple-pop absolute right-0 top-9.5 z-40 w-[300px] p-3.5 text-[12px]">
              <div className="mb-3 flex items-center justify-between border-b border-[var(--border-hairline)] pb-2">
                <strong className="text-[13px] font-semibold text-gray-900">筛选文档</strong>
                <button
                  type="button"
                  disabled={activeFilterCount === 0}
                  onClick={handleClearAllFilters}
                  className="text-[11.5px] text-gray-500 hover:text-gray-900 disabled:opacity-40"
                >
                  清空筛选
                </button>
              </div>

              <div className="space-y-2.5">
                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-gray-500">文件类型</span>
                  <select
                    value={filters.fileType}
                    onChange={(e) => onChangeFilters({ ...filters, fileType: e.target.value })}
                    className="apple-input h-8 py-0 text-[12px]"
                  >
                    {FILE_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-gray-500">解析状态</span>
                  <select
                    value={filters.parseStatus}
                    onChange={(e) => onChangeFilters({ ...filters, parseStatus: e.target.value })}
                    className="apple-input h-8 py-0 text-[12px]"
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-gray-500">来源</span>
                  <select
                    value={filters.source}
                    onChange={(e) => onChangeFilters({ ...filters, source: e.target.value })}
                    className="apple-input h-8 py-0 text-[12px]"
                  >
                    {SOURCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 标签筛选与新建标签 */}
                <div className="border-t border-[var(--border-hairline)] pt-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-gray-500">
                      标签 {selectedTagId ? '(已选 1)' : ''}
                    </span>
                    {selectedTagId && (
                      <button
                        type="button"
                        onClick={() => onSelectTagId('')}
                        className="text-[11px] text-gray-400 hover:text-gray-800"
                      >
                        清除
                      </button>
                    )}
                  </div>

                  {tags.length > 5 && (
                    <input
                      type="text"
                      value={tagSearch}
                      onChange={(e) => setTagSearch(e.target.value)}
                      placeholder="过滤标签..."
                      className="apple-input h-7.5 text-[11.5px]"
                    />
                  )}

                  <div className="max-h-32 space-y-0.5 overflow-y-auto">
                    {filteredTags.length === 0 ? (
                      <div className="py-2 text-center text-[11.5px] text-gray-400">
                        暂无标签
                      </div>
                    ) : (
                      filteredTags.map((tag) => {
                        const active = selectedTagId === tag.id;
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => onSelectTagId(active ? '' : tag.id)}
                            className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors ${
                              active
                                ? 'bg-[var(--surface-sidebar-active)] font-medium text-gray-900'
                                : 'text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                            }`}
                          >
                            <span className="inline-flex items-center gap-1.5 truncate">
                              <Tag className="h-3 w-3 shrink-0 text-gray-400" />
                              <span className="truncate">{tag.name}</span>
                            </span>
                            {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>

                  <form onSubmit={handleSubmitNewTag} className="flex items-center gap-1.5 pt-1">
                    <input
                      type="text"
                      value={newTagName}
                      onChange={(e) => setNewTagName(e.target.value)}
                      placeholder="输入新标签名..."
                      className="apple-input h-7.5 flex-1 text-[11.5px]"
                    />
                    <button
                      type="submit"
                      disabled={creatingTag || !newTagName.trim()}
                      className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px] shrink-0"
                    >
                      {creatingTag ? <Loader2 className="h-3 w-3 animate-spin" /> : '新建'}
                    </button>
                  </form>
                </div>
              </div>
            </section>
          )}
        </div>

        {/* 卡片视图下的「批量管理」入口（列表视图直接支持行首勾选） */}
        {viewMode === 'grid' && hasDocs && (
          <button
            type="button"
            onClick={onToggleBatchMode}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              batchMode
                ? 'border-gray-900 bg-gray-900 text-white'
                : 'border-[var(--border-hairline)] bg-transparent text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
            }`}
          >
            {batchMode ? <X className="h-3.5 w-3.5" /> : <CheckSquare className="h-3.5 w-3.5" />}
            <span>{batchMode ? '退出批量' : '批量管理'}</span>
          </button>
        )}

        {/* 排序下拉 (WeKnora doc-sort-trigger) */}
        <div className="relative" ref={sortRef}>
          <button
            type="button"
            onClick={() => setSortOpen((v) => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              sortOpen
                ? 'border-[var(--border-control)] bg-[var(--surface-subtle)] text-gray-900'
                : 'border-[var(--border-hairline)] bg-transparent text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
            }`}
          >
            <ArrowDownUp className="h-3.5 w-3.5 text-gray-400" />
            <span className="hidden xl:inline">排序 · {activeSortShort}</span>
            <ChevronDown
              className={`h-3 w-3 text-gray-400 transition-transform ${sortOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {sortOpen && (
            <div className="apple-popover animate-apple-pop absolute right-0 top-9.5 z-40 w-48 p-1.5 text-[12px]">
              {SORT_OPTIONS.map((opt) => {
                const active = sortBy === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChangeSortBy(opt.value);
                      setSortOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                      active
                        ? 'bg-[var(--surface-sidebar-active)] font-medium text-gray-900'
                        : 'text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {active && <Check className="h-3.5 w-3.5" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 视图切换：卡片网格 vs 表格列表 (WeKnora doc-view-toggle) */}
        <div
          role="group"
          aria-label="切换文档视图"
          className="inline-flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5"
        >
          <button
            type="button"
            onClick={() => onChangeViewMode('grid')}
            aria-pressed={viewMode === 'grid'}
            title="卡片视图"
            className={`flex h-7 w-7 items-center justify-center rounded-md transition-all ${
              viewMode === 'grid'
                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onChangeViewMode('list')}
            aria-pressed={viewMode === 'list'}
            title="列表视图"
            className={`flex h-7 w-7 items-center justify-center rounded-md transition-all ${
              viewMode === 'list'
                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            <List className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 刷新按钮 */}
        <button
          type="button"
          onClick={onRefresh}
          title="刷新文档列表"
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-gray-500 transition-colors hover:bg-[var(--surface-subtle)] hover:text-gray-900"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingDocs ? 'animate-spin' : ''}`} />
        </button>

        {/* WeKnora 主 CTA：+ 添加文档下拉菜单 (KbUploadSourceDropdown) */}
        <div className="relative" ref={addRef}>
          <button
            type="button"
            disabled={uploading}
            onClick={() => setAddMenuOpen((v) => !v)}
            className="apple-btn-primary h-8 px-3 text-[12px]"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            <span>{uploading ? '上传中...' : '添加文档'}</span>
          </button>

          {addMenuOpen && (
            <div className="apple-popover animate-apple-pop absolute right-0 top-9.5 z-40 w-48 p-1.5 text-[12.5px]">
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  onTriggerUploadFile();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-gray-700 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                <FilePlus2 className="h-4 w-4 text-gray-500" />
                <span>上传本地文档</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  onOpenUrlModal();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-gray-700 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                <Globe className="h-4 w-4 text-gray-500" />
                <span>导入网页链接</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  onOpenTextModal();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-gray-700 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                <PenLine className="h-4 w-4 text-gray-500" />
                <span>新建文本文档</span>
              </button>
              <div className="mt-1 border-t border-[var(--border-hairline)] px-2.5 pt-1.5 pb-0.5 text-[10.5px] text-gray-400">
                也可直接拖拽文件到页面上传
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
