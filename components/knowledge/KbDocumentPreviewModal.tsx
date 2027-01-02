'use client';

import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  NotebookPen,
  X,
} from 'lucide-react';
import type { EnrichedKnowledge } from '@/lib/weknora/types';
import { formatDocBytes } from '@/components/knowledge/DocumentListView';
import {
  classifyPreviewKind,
  formatDocFileType,
} from '@/components/knowledge/workspace-utils';

export interface KbDocumentPreviewModalProps {
  previewDoc: EnrichedKnowledge;
  displayedDocs: EnrichedKnowledge[];
  previewFullscreen: boolean;
  previewRawMode: boolean;
  previewLoading: boolean;
  previewText: string;
  openingDocId: string | null;
  onToggleFullscreen: () => void;
  onToggleRawMode: () => void;
  onClose: () => void;
  onNavigateDoc: (doc: EnrichedKnowledge) => void;
  onCopyText: (text: string, label: string) => void;
  onOpenSourceFile: (doc: EnrichedKnowledge, mode?: 'open' | 'reveal') => void;
  onOpenChunksDrawer: (doc: EnrichedKnowledge) => void;
}

export default function KbDocumentPreviewModal({
  previewDoc,
  displayedDocs,
  previewFullscreen,
  previewRawMode,
  previewLoading,
  previewText,
  openingDocId,
  onToggleFullscreen,
  onToggleRawMode,
  onClose,
  onNavigateDoc,
  onCopyText,
  onOpenSourceFile,
  onOpenChunksDrawer,
}: KbDocumentPreviewModalProps) {
  const kind = classifyPreviewKind(previewDoc);
  const previewUrl = `/api/kb/documents/${encodeURIComponent(previewDoc.id)}/preview`;
  const currentIdx = displayedDocs.findIndex((d) => d.id === previewDoc.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < displayedDocs.length - 1;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] ${
        previewFullscreen ? 'p-0' : 'p-4'
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex flex-col overflow-hidden bg-[var(--surface-elevated)] shadow-2xl transition-all ${
          previewFullscreen
            ? 'h-screen w-screen rounded-none border-0'
            : 'h-[86vh] w-full max-w-5xl rounded-2xl border border-[var(--border-hairline)]'
        }`}
      >
        <div
          onDoubleClick={onToggleFullscreen}
          className="flex shrink-0 select-none flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-hairline)] px-5 py-3"
        >
          <div className="flex min-w-0 items-center gap-2">
            {displayedDocs.length > 1 && currentIdx >= 0 && (
              <div className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => hasPrev && onNavigateDoc(displayedDocs[currentIdx - 1])}
                  className="flex h-6 w-6 items-center justify-center rounded text-gray-600 hover:bg-[var(--surface-elevated)] hover:text-gray-900 disabled:opacity-30"
                  title="上一篇 (←)"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="px-1.5 font-mono text-[11px] tabular-nums text-gray-500">
                  {currentIdx + 1}/{displayedDocs.length}
                </span>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => hasNext && onNavigateDoc(displayedDocs[currentIdx + 1])}
                  className="flex h-6 w-6 items-center justify-center rounded text-gray-600 hover:bg-[var(--surface-elevated)] hover:text-gray-900 disabled:opacity-30"
                  title="下一篇 (→)"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <FileText className="h-4 w-4 shrink-0 text-gray-700" />
            <h3 className="truncate text-[14px] font-semibold text-gray-900">
              {previewDoc.title || previewDoc.file_name || previewDoc.id}
            </h3>
            {formatDocFileType(previewDoc) && (
              <span className="shrink-0 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-gray-500">
                {formatDocFileType(previewDoc)}
              </span>
            )}
            {previewDoc.file_size ? (
              <span className="shrink-0 text-[11px] text-gray-400">
                {formatDocBytes(previewDoc.file_size)}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {kind === 'markdown' && (
              <button
                type="button"
                onClick={onToggleRawMode}
                className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
              >
                {previewRawMode ? '阅读视图' : 'Markdown 原文'}
              </button>
            )}
            {(kind === 'markdown' || kind === 'text' || kind === 'url') && previewText && (
              <button
                type="button"
                onClick={() => onCopyText(previewText, '已复制全文内容')}
                className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                title="复制当前正文"
              >
                <Copy className="h-3.5 w-3.5" />
                复制
              </button>
            )}
            {previewDoc.type === 'file' && (
              <>
                <button
                  type="button"
                  disabled={openingDocId === previewDoc.id}
                  onClick={() => onOpenSourceFile(previewDoc, 'reveal')}
                  className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  打开目录
                </button>
                <button
                  type="button"
                  disabled={openingDocId === previewDoc.id}
                  onClick={() => onOpenSourceFile(previewDoc, 'open')}
                  className="apple-btn-primary h-7.5 px-3 text-[11.5px]"
                >
                  {openingDocId === previewDoc.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" />
                  )}
                  用本机应用打开
                </button>
              </>
            )}
            {previewDoc.type === 'url' && previewDoc.source && (
              <button
                type="button"
                onClick={() => onOpenSourceFile(previewDoc)}
                className="apple-btn-primary h-7.5 px-3 text-[11.5px]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                打开原网页
              </button>
            )}
            {previewDoc.note_id && (
              <Link href="/notes" className="apple-btn-primary h-7.5 px-3 text-[11.5px]">
                <NotebookPen className="h-3.5 w-3.5" />
                去笔记查看
              </Link>
            )}
            <button
              type="button"
              onClick={() => onOpenChunksDrawer(previewDoc)}
              className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
            >
              查看提取段落
            </button>
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="flex h-7.5 w-7.5 items-center justify-center rounded-lg text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              title={previewFullscreen ? '退出全屏 (F / Esc)' : '全屏预览 (F 或双击标题栏)'}
            >
              {previewFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-7.5 w-7.5 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800"
              title="关闭预览 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
          {kind === 'pdf' ? (
            <iframe
              src={previewUrl}
              title={previewDoc.title || previewDoc.file_name || 'PDF 预览'}
              className="h-full w-full border-0 bg-white"
            />
          ) : kind === 'image' ? (
            <div className="flex h-full w-full items-center justify-center overflow-auto p-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewUrl}
                alt={previewDoc.title || previewDoc.file_name || '图片预览'}
                className="max-h-full max-w-full rounded-xl object-contain shadow-sm"
              />
            </div>
          ) : kind === 'office' ? (
            <div className="flex h-full flex-col items-center justify-center space-y-4 p-8 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-600">
                <FileText className="h-7 w-7" />
              </div>
              <div className="max-w-md space-y-1">
                <div className="text-[14.5px] font-semibold text-gray-900">
                  {previewDoc.file_name || previewDoc.title}
                </div>
                <p className="text-[12px] leading-relaxed text-gray-500">
                  暂不支持在应用内直接预览该格式，可用本机应用打开原文件，或查看提取段落。
                </p>
              </div>
              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={openingDocId === previewDoc.id}
                  onClick={() => onOpenSourceFile(previewDoc)}
                  className="apple-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {openingDocId === previewDoc.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" />
                  )}
                  用本机默认应用打开
                </button>
                <button
                  type="button"
                  onClick={() => onOpenChunksDrawer(previewDoc)}
                  className="apple-btn-secondary h-9 px-4 text-[12.5px]"
                >
                  查看提取段落
                </button>
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col overflow-hidden">
              {kind === 'url' && previewDoc.source && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)]/70 px-5 py-2 text-[11.5px] text-gray-500">
                  <span className="truncate font-mono">{previewDoc.source}</span>
                  <button
                    type="button"
                    onClick={() => onOpenSourceFile(previewDoc)}
                    className="shrink-0 font-medium text-indigo-600 hover:underline"
                  >
                    在浏览器打开
                  </button>
                </div>
              )}
              <div className="flex-1 overflow-y-auto p-6">
                {previewLoading ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-[12.5px] text-gray-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    正在读取原文...
                  </div>
                ) : kind === 'markdown' && !previewRawMode ? (
                  <div className="prose prose-sm mx-auto max-w-3xl text-gray-800">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {previewText || '（暂无正文内容）'}
                    </ReactMarkdown>
                  </div>
                ) : (
                  <pre className="mx-auto max-w-4xl whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-gray-800">
                    {previewText || '（暂无正文内容）'}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
