'use client';

import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import AppleCheckbox from '@/components/AppleCheckbox';
import { formatShortMonthDay, type TaskItem } from '@/lib/taskTypes';

type OverdueRolloverBannerProps = {
  overdueTasks: TaskItem[];
  onRollover: (taskIds: string[]) => Promise<void>;
};

export default function OverdueRolloverBanner({
  overdueTasks,
  onRollover,
}: OverdueRolloverBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  if (overdueTasks.length === 0) return null;

  const activeSelectedIds = overdueTasks
    .filter((task) => selectedIds.has(task.id))
    .map((task) => task.id);
  const selectedCount = activeSelectedIds.length;
  const allSelected = selectedCount === overdueTasks.length;

  const toggleExpand = () => {
    setExpanded((prev) => {
      const next = !prev;
      if (next) {
        setSelectedIds(new Set(overdueTasks.map((t) => t.id)));
      }
      return next;
    });
  };

  const toggleItem = (taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(overdueTasks.map((t) => t.id)));
    }
  };

  const handleRolloverAll = async () => {
    setBusy(true);
    try {
      await onRollover(overdueTasks.map((t) => t.id));
      setExpanded(false);
    } finally {
      setBusy(false);
    }
  };

  const handleRolloverSelected = async () => {
    if (activeSelectedIds.length === 0) return;
    setBusy(true);
    try {
      await onRollover(activeSelectedIds);
      setExpanded(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`mb-5 overflow-hidden border transition-all duration-200 ${
        expanded
          ? 'rounded-[var(--radius-lg)] border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-[var(--shadow-card-float)]'
          : 'rounded-[var(--radius-md)] border-[var(--border-hairline)] bg-[var(--surface-subtle)]/75 hover:bg-[var(--surface-subtle)]'
      }`}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <button
          type="button"
          onClick={toggleExpand}
          aria-expanded={expanded}
          className="group flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--apple-orange)]" aria-hidden="true" />
          <span className="text-[13px] font-medium text-gray-800 group-hover:text-gray-900 transition-colors">
            往期未完成
          </span>
          <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-1.5 text-[11px] font-medium text-gray-500 tabular-nums">
            {overdueTasks.length}
          </span>
          <ChevronRight
            className={`h-3.5 w-3.5 text-gray-400 transition-transform duration-200 group-hover:text-gray-600 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </button>

        {expanded ? (
          <button
            type="button"
            onClick={toggleExpand}
            className="shrink-0 h-7 rounded-[var(--radius-sm)] px-2.5 text-[12px] text-gray-400 hover:bg-[var(--surface-hover)] hover:text-gray-700 transition-colors cursor-pointer"
          >
            收起
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRolloverAll()}
            className="apple-btn-secondary shrink-0 h-7 px-2.5 text-[12px] cursor-pointer"
          >
            全部移到今天
          </button>
        )}
      </div>

      {expanded && (
        <div className="border-t border-[var(--border-hairline)] animate-apple-expand">
          <div className="max-h-52 overflow-y-auto px-2 py-1.5 space-y-0.5">
            {overdueTasks.map((task) => {
              const checked = selectedIds.has(task.id);
              return (
                <div
                  key={task.id}
                  onClick={() => toggleItem(task.id)}
                  className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] px-2.5 py-1.5 hover:bg-[var(--surface-hover)] cursor-pointer transition-colors"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <AppleCheckbox
                      checked={checked}
                      onChange={() => toggleItem(task.id)}
                      size="sm"
                      shape="squircle"
                      stopPropagation
                      ariaLabel={`选择 ${task.text}`}
                    />
                    <span
                      className={`truncate text-[13px] transition-colors ${
                        checked ? 'text-gray-800' : 'text-gray-400'
                      }`}
                    >
                      {task.text}
                    </span>
                  </span>
                  <span className="text-[12px] text-gray-400 tabular-nums shrink-0">
                    {formatShortMonthDay(task.date)}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--surface-subtle)]/45 px-4 py-2.5">
            <div className="flex items-center gap-3 text-[12px]">
              <button
                type="button"
                onClick={toggleSelectAll}
                className="font-medium text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
              >
                {allSelected ? '取消全选' : '全选'}
              </button>
              <span className="text-gray-400 tabular-nums">
                已选 {selectedCount} / {overdueTasks.length}
              </span>
            </div>

            <button
              type="button"
              disabled={busy || selectedCount === 0}
              onClick={() => void handleRolloverSelected()}
              className="apple-btn-primary h-7 px-3 text-[12px] cursor-pointer"
            >
              {allSelected ? '全部移到今天' : `移到今天 (${selectedCount})`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
