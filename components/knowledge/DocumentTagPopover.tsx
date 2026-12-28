'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, Plus, Tag, Trash2, X } from 'lucide-react';
import type { WeKnoraTag } from '@/lib/weknora/types';

type DocumentTagPopoverProps = {
  tags: WeKnoraTag[];
  currentTagId?: string;
  compact?: boolean;
  onAssignTag: (tagId: string) => void;
  onCreateTag: (name: string) => Promise<void>;
  onDeleteTag?: (tagId: string) => Promise<void>;
};

export default function DocumentTagPopover({
  tags,
  currentTagId,
  compact = false,
  onAssignTag,
  onCreateTag,
  onDeleteTag,
}: DocumentTagPopoverProps) {
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [deletingTagId, setDeletingTagId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const currentTag = tags.find((t) => t.id === currentTagId) ?? null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      await onCreateTag(newName.trim());
      setNewName('');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative inline-flex max-w-full"
      onClick={(e) => e.stopPropagation()}
    >
      {currentTag ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title={`标签：${currentTag.name}（点击修改）`}
          className={`inline-flex max-w-full items-center gap-1 rounded-[5px] bg-[var(--surface-subtle)] text-gray-600 transition-colors hover:bg-[var(--surface-sidebar-active)] hover:text-gray-900 ${
            compact ? 'h-5 px-1.5 text-[11px]' : 'px-2 py-0.5 text-[12px]'
          }`}
        >
          <span className="truncate">{currentTag.name}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`inline-flex items-center gap-1 rounded-[5px] text-gray-400 transition-all hover:text-gray-700 ${
            compact
              ? 'h-5 px-1 text-[11px] opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
              : 'border border-dashed border-[var(--border-hairline)] px-2 py-0.5 text-[11.5px] opacity-0 hover:bg-[var(--surface-subtle)] group-hover:opacity-100 focus-visible:opacity-100'
          } ${open ? 'opacity-100' : ''}`}
        >
          <Plus className="h-3 w-3 shrink-0" />
          <span>添加标签</span>
        </button>
      )}

      {open && (
        <div className="apple-popover animate-apple-pop absolute left-0 top-full z-40 mt-1.5 w-52 p-2 text-[12px]">
          <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-medium text-gray-400">
            <span>选择标签</span>
            {currentTag && (
              <button
                type="button"
                onClick={() => {
                  onAssignTag('');
                  setOpen(false);
                }}
                className="inline-flex items-center gap-0.5 text-gray-400 hover:text-gray-800"
              >
                <X className="h-3 w-3" />
                清除
              </button>
            )}
          </div>

          <div className="max-h-36 space-y-0.5 overflow-y-auto">
            {tags.length === 0 ? (
              <div className="py-2 text-center text-[11.5px] text-gray-400">暂无标签</div>
            ) : (
              tags.map((tag) => {
                const active = tag.id === currentTagId;
                return (
                  <div
                    key={tag.id}
                    className={`group/tagrow flex w-full items-center gap-1 rounded-lg px-1.5 py-1 transition-colors ${
                      active
                        ? 'bg-[var(--surface-sidebar-active)] font-medium text-gray-900'
                        : 'text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onAssignTag(active ? '' : tag.id);
                        setOpen(false);
                      }}
                      className="flex min-w-0 flex-1 items-center justify-between gap-1.5 px-0.5 py-0.5 text-left"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <Tag className="h-3 w-3 shrink-0 text-gray-400" />
                        <span className="truncate">{tag.name}</span>
                      </span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                    {onDeleteTag && (
                      <button
                        type="button"
                        disabled={deletingTagId === tag.id}
                        onClick={async (e) => {
                          e.stopPropagation();
                          setDeletingTagId(tag.id);
                          try {
                            await onDeleteTag(tag.id);
                          } finally {
                            setDeletingTagId(null);
                          }
                        }}
                        title={`删除标签「${tag.name}」`}
                        aria-label={`删除标签 ${tag.name}`}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-gray-400 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover/tagrow:opacity-100 focus-visible:opacity-100"
                      >
                        {deletingTagId === tag.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 className="h-3 w-3" />
                        )}
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <form
            onSubmit={handleCreate}
            className="mt-2 flex items-center gap-1 border-t border-[var(--border-hairline)] pt-2"
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="+ 新建标签..."
              className="apple-input h-7 flex-1 px-2 text-[11.5px]"
            />
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="apple-btn-secondary h-7 px-2 text-[11px] shrink-0"
            >
              {creating ? <Loader2 className="h-3 w-3 animate-spin" /> : '添加'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
