'use client';

import {
  AlertCircle,
  Bot,
  Copy,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Globe,
  Layers,
  Loader2,
  MoreHorizontal,
  PenLine,
  RefreshCw,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react';
import DocumentFileIcon from '@/components/knowledge/DocumentFileIcon';
import DocumentTagPopover from '@/components/knowledge/DocumentTagPopover';
import { openSettingsModal } from '@/components/settings/SettingsModal';
import type { EnrichedKnowledge, WeKnoraTag } from '@/lib/weknora/types';

export type DocStatusPresentation = {
  label: string;
  kind: 'success' | 'processing' | 'failed' | 'draft' | 'muted';
};

export function getDocStatusPresentation(status?: string): DocStatusPresentation {
  const s = (status || '').toLowerCase();
  if (s === 'completed' || s === 'success' || s === 'done') {
    return { label: '已就绪', kind: 'success' };
  }
  if (s === 'failed' || s === 'error') {
    return { label: '解析失败', kind: 'failed' };
  }
  if (s === 'pending' || s === 'processing' || s === 'parsing' || s === 'queued') {
    return { label: '解析中', kind: 'processing' };
  }
  if (s === 'finalizing') {
    return { label: '整理中', kind: 'processing' };
  }
  if (s === 'draft') {
    return { label: '草稿', kind: 'draft' };
  }
  if (s === 'deleting') {
    return { label: '删除中', kind: 'processing' };
  }
  if (s === 'cancelled' || s === 'canceled') {
    return { label: '已取消', kind: 'muted' };
  }
  if (s === 'unprocessed') {
    return { label: '待解析', kind: 'muted' };
  }
  return { label: '处理中', kind: 'processing' };
}

export function formatDocBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDocShortTime(raw?: string): string {
  if (!raw) return '--';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '--';
  const yy = String(d.getFullYear()).slice(2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yy}-${mm}-${dd} ${hh}:${min}`;
}

export function getDocSourceMeta(doc: EnrichedKnowledge): {
  label: string;
  kind: 'mcp' | 'url' | 'manual' | 'upload';
} {
  if (doc.source_origin === 'mcp') return { label: 'AI 写入', kind: 'mcp' };
  if (doc.type === 'url') return { label: '网页导入', kind: 'url' };
  if (doc.type === 'manual') return { label: '在线录入', kind: 'manual' };
  return { label: '本地上传', kind: 'upload' };
}

export function formatFriendlyDocError(msg?: string): string {
  if (!msg || !msg.trim()) return '解析失败，请稍后重试';
  const trimmed = msg.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('unauthorized') ||
    lower.includes('api key') ||
    lower.includes('invalid token')
  ) {
    return '语义搜索模型密钥无效或无权限，请检查 AI 模型配置';
  }
  if (lower.includes('404') || lower.includes('not found')) {
    return '语义搜索模型名称或接口地址有误，请检查 AI 模型配置';
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('quota')) {
    return '模型请求过于频繁或额度不足，请稍后重试';
  }
  if (lower.includes('ssrf')) {
    return '模型接口地址访问受限，请检查模型配置或重启应用';
  }
  if (lower.includes('embedding')) {
    return '语义搜索模型处理失败，请检查模型配置后重试';
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('deadline')) {
    return '文档处理超时，请稍后重试';
  }
  if (lower.includes('econnrefused') || lower.includes('connection refused') || lower.includes('network')) {
    return '无法连接模型服务，请检查网络或服务状态';
  }
  if (
    lower.includes('ocr is required') ||
    lower.includes('needs_ocr') ||
    lower.includes('needs ocr') ||
    lower.includes('no extractable text') ||
    lower.includes('scanned_pdf')
  ) {
    return '该 PDF 为纯图片扫描件（不含可选中文字），当前离线模式暂不支持图片 OCR，请先转为文字版 PDF 或 Markdown 后再导入';
  }
  if (lower.includes('emf/wmf') || lower.includes('vector-media') || lower.includes('vector media')) {
    return '该 Office 文档包含旧版 EMF/WMF 矢量图片，离线引擎暂不支持直接转换，请另存为 PDF 或移除矢量图后重试';
  }
  if (lower.includes('encrypted') || lower.includes('password')) {
    return '该文档已加密或受密码保护，请解除密码保护后重新上传';
  }
  if (
    lower.includes('resource_limit') ||
    lower.includes('too large for the parser') ||
    lower.includes('max_xml_nodes')
  ) {
    return '文档内容过大或结构过于复杂，超出本地解析上限，请拆分后导入';
  }
  if (lower.includes('docreader') || lower.includes('doc reader') || lower.includes('parser engine')) {
    return '当前版本的离线文档解析组件不支持该文件，请更新到最新版本，或在设置中接入外部知识库服务';
  }
  if (lower.includes('unsupported') || lower.includes('corrupt') || lower.includes('malformed')) {
    return '暂不支持该文件格式或文件已损坏';
  }
  const hasChinese = /[\u4e00-\u9fa5]/.test(trimmed);
  if (hasChinese && trimmed.length <= 80) {
    return trimmed;
  }
  return '文档解析失败，请点击重试或检查文件格式与模型配置';
}

function isModelConfigError(msg?: string): boolean {
  if (!msg) return false;
  const lower = msg.toLowerCase();
  return (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('token') ||
    lower.includes('api key') ||
    lower.includes('embedding') ||
    lower.includes('ssrf') ||
    lower.includes('unauthorized') ||
    lower.includes('not found')
  );
}

type DocumentListViewProps = {
  docs: EnrichedKnowledge[];
  tags: WeKnoraTag[];
  selectedDocIds: string[];
  activeChunkDocId: string | null;
  openDocMenuId: string | null;
  openingDocId: string | null;
  expandedErrorDocId: string | null;
  canMove: boolean;
  onToggleSelectDoc: (docId: string, shiftKey?: boolean) => void;
  onToggleSelectAll: (checked: boolean) => void;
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
  onSetExpandedErrorDocId: (id: string | null) => void;
  onCopyText: (text: string, hint: string) => void;
};

export default function DocumentListView({
  docs,
  tags,
  selectedDocIds,
  activeChunkDocId,
  openDocMenuId,
  openingDocId,
  expandedErrorDocId,
  canMove,
  onToggleSelectDoc,
  onToggleSelectAll,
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
  onSetExpandedErrorDocId,
  onCopyText,
}: DocumentListViewProps) {
  const selectedSet = new Set(selectedDocIds);
  const allSelected = docs.length > 0 && docs.every((d) => selectedSet.has(d.id));
  const someSelected = docs.some((d) => selectedSet.has(d.id)) && !allSelected;

  return (
    <div className="w-full overflow-x-auto">
    <div className="flex min-w-[520px] w-full flex-col pt-1" role="table" aria-label="文档列表">
      {/* WeKnora 风格吸顶表头 */}
      <div
        role="row"
        className="sticky top-0 z-10 grid h-10 grid-cols-[28px_minmax(180px,1fr)_minmax(110px,22%)_96px_34px] items-center gap-x-3 bg-[var(--surface-canvas)] px-2 text-[12px] font-medium text-gray-400"
      >
        <div role="columnheader" className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = someSelected;
            }}
            onChange={(e) => onToggleSelectAll(e.target.checked)}
            aria-label="全选本页文档"
            className="h-3.5 w-3.5 cursor-pointer rounded accent-gray-900"
          />
        </div>
        <div role="columnheader">文档名称</div>
        <div role="columnheader">标签</div>
        <div role="columnheader">状态</div>
        <div role="columnheader" />
      </div>

      {/* 表格主体 */}
      <div role="rowgroup" className="flex flex-col gap-0.5 pb-20 pt-1">
        {docs.map((doc, idx) => {
          const isSelected = selectedSet.has(doc.id);
          const isChunkOpen = activeChunkDocId === doc.id;
          const isMenuOpen = openDocMenuId === doc.id;
          const isErrorExpanded = expandedErrorDocId === doc.id;
          const status = getDocStatusPresentation(doc.parse_status);
          const src = getDocSourceMeta(doc);
          const sizeLabel = formatDocBytes(doc.file_size);
          const timeLabel = formatDocShortTime(doc.updated_at || doc.created_at);
          const openUpward = docs.length >= 4 && idx >= docs.length - 2;

          return (
            <div key={doc.id} className="flex flex-col">
              <div
                role="row"
                onClick={() => onOpenPreview(doc)}
                className={`group grid min-h-[64px] cursor-pointer grid-cols-[28px_minmax(180px,1fr)_minmax(110px,22%)_96px_34px] items-center gap-x-3 rounded-xl px-2 py-2.5 transition-colors ${
                  isSelected
                    ? 'bg-[var(--surface-sidebar-active)]'
                    : isChunkOpen || isMenuOpen
                    ? 'bg-[var(--surface-subtle)]'
                    : 'hover:bg-[var(--surface-subtle)]/80'
                }`}
              >
                {/* 勾选框 */}
                <div
                  role="cell"
                  className="flex items-center justify-center"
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
                    aria-label={doc.title || doc.file_name || doc.id}
                    className={`h-3.5 w-3.5 cursor-pointer rounded accent-gray-900 transition-opacity ${
                      isSelected
                        ? 'opacity-100'
                        : 'opacity-40 group-hover:opacity-100 focus-visible:opacity-100'
                    }`}
                  />
                </div>

                {/* 文件图标 + 名称 + 来源/大小/时间元信息 */}
                <div role="cell" className="flex min-w-0 items-center gap-3">
                  <DocumentFileIcon
                    sourceType={doc.type}
                    fileType={doc.file_type}
                    fileName={doc.file_name || doc.title}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="truncate text-[13.5px] font-medium text-gray-900 group-hover:text-gray-950"
                        title={doc.title || doc.file_name || doc.id}
                      >
                        {doc.title || doc.file_name || doc.id}
                      </span>
                      {doc.source_origin === 'mcp' && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-950/60 dark:text-violet-300">
                          <Bot className="h-2.5 w-2.5" />
                          AI 写入
                        </span>
                      )}
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] tabular-nums text-gray-400">
                      <span className="inline-flex shrink-0 items-center gap-1">
                        {src.kind === 'mcp' ? (
                          <Bot className="h-3 w-3" />
                        ) : src.kind === 'url' ? (
                          <Globe className="h-3 w-3" />
                        ) : src.kind === 'manual' ? (
                          <PenLine className="h-3 w-3" />
                        ) : (
                          <Upload className="h-3 w-3" />
                        )}
                        {src.label}
                      </span>
                      {sizeLabel && (
                        <>
                          <span className="opacity-50">·</span>
                          <span className="shrink-0">{sizeLabel}</span>
                        </>
                      )}
                      <span className="opacity-50">·</span>
                      <span className="shrink-0" title="更新时间">
                        {timeLabel}
                      </span>
                      {doc.error_message && (
                        <>
                          <span className="opacity-50">·</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSetExpandedErrorDocId(isErrorExpanded ? null : doc.id);
                            }}
                            className="truncate text-left text-red-500 hover:text-red-700 hover:underline"
                          >
                            {isErrorExpanded ? '收起详情' : formatFriendlyDocError(doc.error_message)}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* 内联标签列 (WeKnora KnowledgeTagPopover) */}
                <div role="cell" className="min-w-0">
                  <DocumentTagPopover
                    tags={tags}
                    currentTagId={doc.tag_id}
                    onAssignTag={(tagId) => onAssignTag(doc.id, tagId)}
                    onCreateTag={onCreateTag}
                    onDeleteTag={onDeleteTag}
                  />
                </div>

                {/* 状态列（参照 WeKnora：极简状态圆点 + 语义文字） */}
                <div role="cell" className="min-w-0">
                  {status.kind === 'success' ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-gray-600">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      {status.label}
                    </span>
                  ) : status.kind === 'processing' ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-indigo-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {status.label}
                    </span>
                  ) : status.kind === 'failed' ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (doc.error_message) {
                          onSetExpandedErrorDocId(isErrorExpanded ? null : doc.id);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-red-600 hover:underline"
                      title={formatFriendlyDocError(doc.error_message)}
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      {status.label}
                    </button>
                  ) : status.kind === 'draft' ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-amber-600">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                      {status.label}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-gray-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-gray-300" />
                      {status.label}
                    </span>
                  )}
                </div>

                {/* 操作列 */}
                <div
                  role="cell"
                  className="relative flex items-center justify-end"
                  data-doc-action-menu
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onSetOpenDocMenuId(isMenuOpen ? null : doc.id)}
                    aria-label="更多操作"
                    className={`flex h-7 w-7 items-center justify-center rounded-lg text-gray-500 transition-all hover:bg-[var(--surface-sidebar-active)] hover:text-gray-900 ${
                      isMenuOpen || isSelected
                        ? 'opacity-100 bg-[var(--surface-sidebar-active)] text-gray-900'
                        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                    }`}
                  >
                    {openingDocId === doc.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <MoreHorizontal className="h-4 w-4" />
                    )}
                  </button>

                  {isMenuOpen && (
                    <div
                      className={`apple-popover animate-apple-pop absolute right-0 z-40 w-44 p-1.5 text-[12px] ${
                        openUpward ? 'bottom-8.5' : 'top-8.5'
                      }`}
                    >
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
              </div>

              {/* 可展开的解析失败说明与排障引导 */}
              {isErrorExpanded && doc.error_message && (
                <div className="mx-10 mb-2 mt-0.5 space-y-2 rounded-xl border border-red-200/80 bg-red-50/80 p-3 text-[11.5px] text-red-700">
                  <div className="leading-relaxed">
                    {formatFriendlyDocError(doc.error_message)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onCopyText(doc.error_message || '', '已复制错误详情')}
                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white/90 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-white"
                    >
                      <Copy className="h-3 w-3" />
                      复制详情
                    </button>
                    <button
                      type="button"
                      onClick={() => onReparseDoc(doc.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white/90 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-white"
                    >
                      <RefreshCw className="h-3 w-3" />
                      重新解析
                    </button>
                    {isModelConfigError(doc.error_message) && (
                      <button
                        type="button"
                        onClick={() => openSettingsModal('models')}
                        className="inline-flex items-center gap-1 rounded-md bg-red-700 px-2.5 py-1 text-[11px] font-medium text-[#ffffff] hover:bg-red-800 cursor-pointer"
                      >
                        <Settings className="h-3 w-3" />
                        去检查语义搜索模型配置
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
    </div>
  );
}
