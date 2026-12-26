'use client';

import { useEffect, useRef, useState } from 'react';
import { FolderInput, Loader2, Tag, Trash2 } from 'lucide-react';
import type { WeKnoraTag } from '@/lib/weknora/types';

type DocumentBatchBarProps = {
  visible: boolean;
  count: number;
  busy: boolean;
  tags: WeKnoraTag[];
  canMove: boolean;
  onSelectAllLoaded: () => void;
  onClearSelection: () => void;
  onBatchTag: (tagId: string) => void;
  onBatchMove: () => void;
  onBatchDelete: () => void;
};

export default function DocumentBatchBar({
  visible,
  count,
  busy,
  tags,
  canMove,
  onSelectAllLoaded,
  onClearSelection,
  onBatchTag,
  onBatchMove,
  onBatchDelete,
}: DocumentBatchBarProps) {
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const tagMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!tagMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (tagMenuRef.current && !tagMenuRef.current.contains(e.target as Node)) {
        setTagMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [tagMenuOpen]);

  if (!visible && count === 0) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-5">
      <div
        role="region"
        aria-label={`已选 ${count} 篇文档`}
        className="pointer-events-auto animate-apple-toast flex w-full max-w-[820px] flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-control)] bg-[var(--surface-elevated)] px-3.5 py-2 shadow-[0_8px_28px_rgba(15,23,42,0.12)]"
      >
        {/* 左侧计数与快捷选择 */}
        <div className="flex items-center gap-2 text-[12px]">
          <span className="font-medium text-gray-700 tabular-nums">
            已选 <b className="text-gray-900">{count}</b> 项
          </span>
          <span className="text-gray-300">|</span>
          <button
            type="button"
            disabled={busy}
            onClick={onSelectAllLoaded}
            className="rounded-md px-1.5 py-0.5 text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900 disabled:opacity-40"
          >
            全选本页
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClearSelection}
            className="rounded-md px-1.5 py-0.5 text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900 disabled:opacity-40"
          >
            取消选择
          </button>
        </div>

        {/* 右侧批量动作按钮组 */}
        <div className="flex flex-wrap items-center gap-2">
          {tags.length > 0 && (
            <div className="relative" ref={tagMenuRef}>
              <button
                type="button"
                disabled={busy || count === 0}
                onClick={() => setTagMenuOpen((v) => !v)}
                className="apple-btn-secondary h-7.5 px-2.5 text-[12px]"
              >
                <Tag className="h-3.5 w-3.5" />
                <span>批量打标签</span>
              </button>

              {tagMenuOpen && (
                <div className="apple-popover animate-apple-pop absolute bottom-9.5 right-0 z-40 max-h-56 w-44 overflow-y-auto p-1.5 text-[12px]">
                  <button
                    type="button"
                    onClick={() => {
                      setTagMenuOpen(false);
                      onBatchTag('');
                    }}
                    className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
                  >
                    清除标签
                  </button>
                  <div className="my-1 border-t border-[var(--border-hairline)]" />
                  {tags.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setTagMenuOpen(false);
                        onBatchTag(t.id);
                      }}
                      className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
                    >
                      <Tag className="h-3 w-3 shrink-0 text-gray-400" />
                      <span className="truncate">{t.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {canMove && (
            <button
              type="button"
              disabled={busy || count === 0}
              onClick={onBatchMove}
              className="apple-btn-secondary h-7.5 px-2.5 text-[12px]"
            >
              <FolderInput className="h-3.5 w-3.5" />
              <span>批量移动</span>
            </button>
          )}

          <button
            type="button"
            disabled={busy || count === 0}
            onClick={onBatchDelete}
            className="inline-flex h-7.5 items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 text-[12px] font-medium text-red-600 transition-colors hover:bg-red-100 disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            <span>批量删除</span>
          </button>
        </div>
      </div>
    </div>
  );
}
