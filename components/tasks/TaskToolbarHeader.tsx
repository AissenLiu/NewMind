'use client';

import { memo, type RefObject } from 'react';
import {
  ChevronsDownUp,
  ChevronsUpDown,
  PanelRightClose,
  PanelRightOpen,
  SlidersHorizontal,
} from 'lucide-react';

export type CompletionFilter = 'today' | 'active' | 'all' | 'completed';

export interface TaskToolbarHeaderProps {
  completionFilter: CompletionFilter;
  completionFilterOptions: Array<{ key: CompletionFilter; label: string }>;
  onSelectCompletionFilter: (filter: CompletionFilter) => void;
  showCollapseToggle: boolean;
  hasCollapsedDisplayedGroup: boolean;
  onToggleAllGroups: () => void;
  availableTags: Array<{ text: string; color: string }>;
  filterTag: string;
  showTagFilterMenu: boolean;
  filterMenuRef: RefObject<HTMLDivElement | null>;
  onToggleTagFilterMenu: () => void;
  onSelectFilterTag: (tag: string) => void;
  rightPanelCollapsed: boolean;
  onToggleRightPanel: () => void;
}

const TaskToolbarHeader = memo(function TaskToolbarHeader({
  completionFilter,
  completionFilterOptions,
  onSelectCompletionFilter,
  showCollapseToggle,
  hasCollapsedDisplayedGroup,
  onToggleAllGroups,
  availableTags,
  filterTag,
  showTagFilterMenu,
  filterMenuRef,
  onToggleTagFilterMenu,
  onSelectFilterTag,
  rightPanelCollapsed,
  onToggleRightPanel,
}: TaskToolbarHeaderProps) {
  return (
    <header
      data-tauri-drag-region
      className="h-[52px] shrink-0 flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6"
    >
      <div className="flex items-center gap-4 min-w-0">
        <h1 className="text-[16px] font-semibold tracking-[-0.018em] text-gray-900 shrink-0">
          今日待办
        </h1>

        <div className="apple-segment">
          {completionFilterOptions.map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => onSelectCompletionFilter(option.key)}
              className={`rounded-[var(--radius-sm)] px-3 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                completionFilter === option.key
                  ? 'apple-segment-active'
                  : 'text-gray-500 hover:text-gray-800'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {showCollapseToggle && (
          <button
            type="button"
            onClick={onToggleAllGroups}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 active:scale-95 transition-all cursor-pointer"
            title={hasCollapsedDisplayedGroup ? '展开全部分组' : '折叠全部分组'}
            aria-label={hasCollapsedDisplayedGroup ? '展开全部分组' : '折叠全部分组'}
          >
            {hasCollapsedDisplayedGroup ? (
              <ChevronsUpDown className="w-4 h-4" />
            ) : (
              <ChevronsDownUp className="w-4 h-4" />
            )}
          </button>
        )}

        {(availableTags.length > 0 || filterTag) && (
          <div className="relative" ref={filterMenuRef}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleTagFilterMenu();
              }}
              className={`relative flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-all active:scale-95 cursor-pointer ${
                filterTag
                  ? 'bg-[var(--apple-green-soft)] text-[var(--apple-green)]'
                  : 'text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
              }`}
              title={filterTag ? `当前标签筛选：#${filterTag}` : '按标签筛选'}
              aria-label="按标签筛选"
            >
              <SlidersHorizontal className="w-4 h-4" />
              {filterTag && (
                <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[var(--apple-green)]" />
              )}
            </button>

            {showTagFilterMenu && (
              <div
                className="apple-popover animate-apple-pop absolute right-0 top-full mt-2 z-30 w-44 p-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-2.5 py-1 text-[11px] font-medium text-gray-400">
                  按标签筛选
                </div>
                <button
                  type="button"
                  onClick={() => onSelectFilterTag('')}
                  className={`w-full flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer ${
                    !filterTag
                      ? 'bg-[var(--surface-subtle)] font-medium text-gray-900'
                      : 'text-gray-600 hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <span>全部标签</span>
                </button>
                {availableTags.map((tag) => (
                  <button
                    key={tag.text}
                    type="button"
                    onClick={() => onSelectFilterTag(filterTag === tag.text ? '' : tag.text)}
                    className={`w-full flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer ${
                      filterTag === tag.text
                        ? 'bg-[var(--surface-subtle)] font-medium text-gray-900'
                        : 'text-gray-600 hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: tag.color }}
                    />
                    <span className="truncate">{tag.text}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onToggleRightPanel}
          className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 active:scale-95 transition-all cursor-pointer"
          title={rightPanelCollapsed ? '展开右侧栏' : '收起右侧栏'}
          aria-label={rightPanelCollapsed ? '展开右侧栏' : '收起右侧栏'}
        >
          {rightPanelCollapsed ? (
            <PanelRightOpen className="w-4 h-4" />
          ) : (
            <PanelRightClose className="w-4 h-4" />
          )}
        </button>
      </div>
    </header>
  );
});

export default TaskToolbarHeader;
