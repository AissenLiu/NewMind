'use client';

import { Loader2, RotateCcw } from 'lucide-react';
import type { IdeaBoardRecord, IdeaBoardVersionRecord } from '@/lib/ideas/types';
import { formatRelativeTime, sourceBadge } from '@/components/ideas/ai-panel-utils';

export interface IdeaAiHistoryListProps {
  board: IdeaBoardRecord | null;
  versions: IdeaBoardVersionRecord[];
  readOnly: boolean;
  restoringId: string | null;
  onRestore: (versionId: string) => void;
}

export default function IdeaAiHistoryList({
  board,
  versions,
  readOnly,
  restoringId,
  onRestore,
}: IdeaAiHistoryListProps) {
  return (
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
                      onClick={() => onRestore(v.id)}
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
  );
}
