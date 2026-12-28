'use client';

import {
  AlertCircle,
  Bot,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Layers,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import DocumentFileIcon from '@/components/knowledge/DocumentFileIcon';
import DocumentTagPopover from '@/components/knowledge/DocumentTagPopover';
import {
  formatDocBytes,
  formatDocShortTime,
  formatFriendlyDocError,
  getDocSourceMeta,
  getDocStatusPresentation,
} from '@/components/knowledge/DocumentListView';
import type { EnrichedKnowledge, WeKnoraTag } from '@/lib/weknora/types';

type DocumentCardViewProps = {
  docs: EnrichedKnowledge[];
  tags: WeKnoraTag[];
  selectedDocIds: string[];
  batchMode: boolean;
  activeChunkDocId: string | null;
  openDocMenuId: string | null;
  openingDocId: string | null;
  canMove: boolean;
  onToggleSelectDoc: (docId: string, shiftKey?: boolean) => void;
  onOpenPreview: (doc: EnrichedKnowledge) => void;
  onOpenChunks: (doc: EnrichedKnowledge) => void;
  onOpenSourceFile: (doc: EnrichedKnowledge, action?: 'open' | 'reveal') => void;
  onAssignTag: (docId: string, tagId: string) => void;
  onCreateTag: (name: string) => Promise<void>;
  onDeleteTag?: (tagId: string) => Promise<void>;
  onMoveDoc: (doc: EnrichedKnowledge) => void;
  onReparseDoc: (docId: string) => void;
  onDeleteDoc: (doc: EnrichedKnowledge) => void;
  onSetOpenDocMenuId: (id: string | null) => void;
};

export default function DocumentCardView({
  docs,
  tags,
  selectedDocIds,
  batchMode,
  activeChunkDocId,
  openDocMenuId,
  openingDocId,
  canMove,
  onToggleSelectDoc,
  onOpenPreview,
  onOpenChunks,
  onOpenSourceFile,
  onAssignTag,
  onCreateTag,
  onDeleteTag,
  onMoveDoc,
  onReparseDoc,
  onDeleteDoc,
  onSetOpenDocMenuId,
}: DocumentCardViewProps) {
  const selectedSet = new Set(selectedDocIds);

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(268px,100%),1fr))] gap-3.5 pb-20 pt-4">
      {docs.map((doc) => {
        const isSelected = selectedSet.has(doc.id);
        const isChunkOpen = activeChunkDocId === doc.id;
        const isMenuOpen = openDocMenuId === doc.id;
        const status = getDocStatusPresentation(doc.parse_status);
        const src = getDocSourceMeta(doc);
        const sizeLabel = formatDocBytes(doc.file_size);
        const timeLabel = formatDocShortTime(doc.updated_at || doc.created_at);
        const summaryText = (doc.description || '').trim();

        return (
          <div
            key={doc.id}
            role="button"
            tabIndex={0}
            onClick={(e) => {
              if (batchMode) {
                onToggleSelectDoc(doc.id, e.shiftKey);
              } else {
                onOpenPreview(doc);
              }
            }}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                if (batchMode) onToggleSelectDoc(doc.id);
                else onOpenPreview(doc);
              }
            }}
            className={`apple-card group relative flex min-h-[132px] flex-col p-4 text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-900/30 ${
              isSelected
                ? '!border-gray-900/50 !bg-[var(--surface-sidebar-active)]'
                : isChunkOpen
                ? '!border-[var(--border-control)] !bg-[var(--surface-subtle)]'
                : 'hover:border-[var(--border-control)] hover:shadow-[var(--shadow-card-float)]'
            }`}
          >
            {/* 顶部行：文件图标 + 两行标题 + 批量勾选或更多菜单 */}
            <div className="mb-2 flex items-start gap-2.5">
              <DocumentFileIcon
                size="sm"
                sourceType={doc.type}
                fileType={doc.file_type}
                fileName={doc.file_name || doc.title}
              />

              <div className="min-w-0 flex-1">
                <div
                  className="line-clamp-2 text-[14px] font-semibold leading-5 tracking-[-0.012em] text-gray-900 break-words"
                  title={doc.title || doc.file_name || doc.id}
                >
                  {doc.title || doc.file_name || doc.id}
                </div>
              </div>

              {batchMode ? (
                <div
                  className="flex h-6 w-6 shrink-0 items-center justify-center"
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={(e) =>
                      onToggleSelectDoc(
                        doc.id,
                        (e.nativeEvent as MouseEvent | undefined)?.shiftKey
                      )
                    }
                    className="h-3.5 w-3.5 cursor-pointer rounded accent-gray-900"
                  />
                </div>
              ) : (
                <div
                  className="relative shrink-0"
                  data-doc-action-menu
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onSetOpenDocMenuId(isMenuOpen ? null : doc.id)}
                    aria-label="更多操作"
                    className={`-mr-1 -mt-0.5 flex h-6 w-6 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-[var(--surface-subtle)] hover:text-gray-900 ${
                      isMenuOpen ? 'bg-[var(--surface-subtle)] text-gray-900' : ''
                    }`}
                  >
                    {openingDocId === doc.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <MoreHorizontal className="h-4 w-4" />
                    )}
                  </button>

                  {isMenuOpen && (
                    <div className="apple-popover animate-apple-pop absolute right-0 top-7 z-40 w-44 p-1.5 text-[12px]">
                      <button
                        type="button"
                        onClick={() => {
                          onSetOpenDocMenuId(null);
                          onOpenPreview(doc);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                      >
                        <Eye className="h-3.5 w-3.5 text-gray-400" />
                        预览原文
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSetOpenDocMenuId(null);
                          onOpenChunks(doc);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                      >
                        <Layers className="h-3.5 w-3.5 text-gray-400" />
                        查看提取段落
                      </button>
                      {doc.type === 'file' && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onSetOpenDocMenuId(null);
                              onOpenSourceFile(doc, 'open');
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                          >
                            <ExternalLink className="h-3.5 w-3.5 text-gray-400" />
                            用本机应用打开
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSetOpenDocMenuId(null);
                              onOpenSourceFile(doc, 'reveal');
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                          >
                            <FolderOpen className="h-3.5 w-3.5 text-gray-400" />
                            打开所在目录
                          </button>
                        </>
                      )}
                      {doc.type === 'url' && doc.source && (
                        <button
                          type="button"
                          onClick={() => {
                            onSetOpenDocMenuId(null);
                            onOpenSourceFile(doc, 'open');
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-gray-400" />
                          在浏览器打开
                        </button>
                      )}
                      {canMove && (
                        <button
                          type="button"
                          onClick={() => {
                            onSetOpenDocMenuId(null);
                            onMoveDoc(doc);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                        >
                          <FolderInput className="h-3.5 w-3.5 text-gray-400" />
                          移动到其他知识库...
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onSetOpenDocMenuId(null);
                          onReparseDoc(doc.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                      >
                        <RefreshCw className="h-3.5 w-3.5 text-gray-400" />
                        重新解析
                      </button>
                      <div className="my-1 border-t border-[var(--border-hairline)]" />
                      <button
                        type="button"
                        onClick={() => {
                          onSetOpenDocMenuId(null);
                          onDeleteDoc(doc);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除文档
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 中间状态或文档摘要 */}
            <div className="min-h-[34px] flex-1">
              {status.kind === 'processing' ? (
                <div className="flex items-center gap-1.5 pt-1 text-[12px] font-medium text-indigo-600">
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  <span>{status.label}...</span>
                </div>
              ) : status.kind === 'failed' ? (
                <div className="flex items-start gap-1.5 pt-0.5 text-[11.5px] text-red-600">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span
                    className="line-clamp-2"
                    title={formatFriendlyDocError(doc.error_message)}
                  >
                    {formatFriendlyDocError(doc.error_message)}
                  </span>
                </div>
              ) : status.kind === 'draft' ? (
                <div className="inline-flex items-center gap-1.5 pt-1 text-[11.5px] text-amber-600">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  草稿（待处理）
                </div>
              ) : summaryText ? (
                <p className="line-clamp-2 text-[12px] leading-[17px] text-gray-500">
                  {summaryText}
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11.5px] text-gray-400">
                  <span>{src.label}</span>
                  {sizeLabel && (
                    <>
                      <span>·</span>
                      <span>{sizeLabel}</span>
                    </>
                  )}
                  {doc.source_origin === 'mcp' && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-violet-50 px-1 py-0.2 text-[10px] font-medium text-violet-700">
                      <Bot className="h-2.5 w-2.5" />
                      AI 写入
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* 底部行：标签芯片 + 更新时间 */}
            <div className="mt-auto flex items-center justify-between gap-2 pt-2 text-[11px] text-gray-400">
              <div className="min-w-0 flex-1">
                <DocumentTagPopover
                  compact
                  tags={tags}
                  currentTagId={doc.tag_id}
                  onAssignTag={(tagId) => onAssignTag(doc.id, tagId)}
                  onCreateTag={onCreateTag}
                  onDeleteTag={onDeleteTag}
                />
              </div>
              <span className="shrink-0 tabular-nums" title="更新时间">
                {timeLabel}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
