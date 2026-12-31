'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Clock, Loader2, RotateCcw } from 'lucide-react';
import type { IdeaBoardRecord, IdeaBoardVersionRecord } from '@/lib/ideas/types';
import { registerOverlayEscape } from '@/lib/overlay-stack';

type Props = {
  board: IdeaBoardRecord;
  versions: IdeaBoardVersionRecord[];
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  readOnly?: boolean;
  onRestored: (
    board: IdeaBoardRecord,
    versions: IdeaBoardVersionRecord[],
    restoredVersion: number
  ) => void;
  onSavedSnapshot: (
    board: IdeaBoardRecord,
    versions: IdeaBoardVersionRecord[],
    message: string
  ) => void;
};

function formatVersionTime(raw: string): string {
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

export default function IdeaVersionPopover({
  board,
  versions,
  saveState,
  readOnly = false,
  onRestored,
  onSavedSnapshot,
}: Props) {
  const [open, setOpen] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const unregisterEscape = registerOverlayEscape(() => setOpen(false));
    const onPointerDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      unregisterEscape();
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  const latestSnapshot = versions[0] ?? null;
  const hasUnarchivedEdits = Boolean(
    latestSnapshot && board.content !== latestSnapshot.content
  );

  const handleSaveSnapshot = async () => {
    if (readOnly || savingSnapshot) return;
    setSavingSnapshot(true);
    try {
      const res = await fetch(`/api/ideas/${encodeURIComponent(board.id)}/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note.trim() }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        created?: boolean;
        board?: IdeaBoardRecord;
        versions?: IdeaBoardVersionRecord[];
        message?: string;
      };
      if (data.board) {
        onSavedSnapshot(
          data.board,
          data.versions ?? versions,
          data.message || (data.created ? `已保存版本 v${data.board.version}` : '当前画布与最新版本一致')
        );
        if (data.created) {
          setNote('');
        }
      }
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleRestore = async (v: IdeaBoardVersionRecord) => {
    if (readOnly || restoringId) return;
    setRestoringId(v.id);
    try {
      const res = await fetch(`/api/ideas/${encodeURIComponent(board.id)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId: v.id }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        board?: IdeaBoardRecord;
        versions?: IdeaBoardVersionRecord[];
      };
      if (data.board) {
        onRestored(data.board, data.versions ?? versions, v.version);
        setOpen(false);
      }
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`hidden md:inline-flex items-center gap-1 rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
          open
            ? 'bg-[var(--surface-subtle)] text-gray-900'
            : 'text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-700'
        }`}
        title="查看历史版本或手动存档"
        aria-expanded={open}
      >
        {saveState === 'saving' ? (
          <>
            <Loader2 className="h-3 w-3 animate-spin" />
            <span>保存中</span>
          </>
        ) : saveState === 'error' ? (
          <span className="text-[var(--apple-red)]">保存失败</span>
        ) : (
          <>
            <Check className="h-3 w-3 text-[var(--apple-green)]" />
            <span>已保存</span>
          </>
        )}
        <ChevronDown className="h-3 w-3 opacity-60" />
      </button>

      {open && (
        <div className="apple-popover animate-apple-sheet absolute left-0 top-full z-40 mt-1.5 flex w-[304px] max-h-[420px] flex-col overflow-hidden rounded-[var(--radius-lg)]">
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5 py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[12.5px] font-semibold text-gray-900">历史版本</span>
              <span className="font-mono text-[11px] text-gray-400">{versions.length}</span>
            </div>
            {hasUnarchivedEdits && (
              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] text-gray-500">
                有未存档更改
              </span>
            )}
          </div>

          {!readOnly && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveSnapshot();
              }}
              className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 px-2.5 py-2"
            >
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="添加版本备注（可选）..."
                className="apple-input h-7 min-w-0 flex-1 px-2 text-[11.5px]"
              />
              <button
                type="submit"
                disabled={savingSnapshot}
                className="apple-btn-primary h-7 shrink-0 px-2.5 text-[11.5px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                {savingSnapshot && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>存档</span>
              </button>
            </form>
          )}

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {versions.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center text-[12px] text-gray-400">
                <Clock className="mb-1.5 h-4 w-4 opacity-60" />
                <span>暂无历史快照</span>
              </div>
            ) : (
              versions.map((v, idx) => {
                const badge = sourceBadge(v.source);
                const isCurrent =
                  v.content === board.content &&
                  (idx === 0 || v.version === board.version);
                return (
                  <div
                    key={v.id}
                    className={`rounded-[var(--radius-sm)] px-2.5 py-2 transition-colors ${
                      isCurrent
                        ? 'bg-[var(--surface-subtle)]'
                        : 'hover:bg-[var(--surface-sidebar-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[11.5px] font-semibold text-gray-900">
                          v{v.version}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <span className="text-[11px] text-gray-400 shrink-0">
                        {formatVersionTime(v.created_at)}
                      </span>
                    </div>

                    {v.note && (
                      <p className="mt-1 text-[11.5px] text-gray-600 line-clamp-2">{v.note}</p>
                    )}

                    <div className="mt-1.5 flex items-center justify-end">
                      {isCurrent ? (
                        <span className="text-[11px] text-gray-400">当前</span>
                      ) : (
                        !readOnly && (
                          <button
                            type="button"
                            disabled={restoringId === v.id}
                            onClick={() => void handleRestore(v)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-600 hover:text-gray-900 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {restoringId === v.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3" />
                            )}
                            恢复
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
