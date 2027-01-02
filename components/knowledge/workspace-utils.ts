import type { EnrichedKnowledge, WeKnoraSearchResult } from '@/lib/weknora/types';

export type AskSource = WeKnoraSearchResult & {
  knowledge_base_name?: string;
  refIndex: number;
};

export type WorkspaceView = 'list' | 'detail' | 'search';

export const DOCS_PAGE_SIZE = 30;
export const DOC_VIEW_MODE_KEY = 'newmind-kb-doc-view-mode';
export const PINNED_KB_IDS_KEY = 'newmind-kb-pinned-ids';

export type DocPreviewKind = 'pdf' | 'image' | 'markdown' | 'text' | 'url' | 'office';

export function formatDocFileType(doc: EnrichedKnowledge): string {
  const ft = (doc.file_type || doc.type || '').toLowerCase().trim();
  if (!ft) return '';
  if (ft === 'manual') return '文本';
  if (ft === 'url') return '网页';
  if (ft === 'faq') return '问答对';
  return ft.toUpperCase();
}

export function classifyPreviewKind(doc: EnrichedKnowledge): DocPreviewKind {
  if (doc.type === 'url') return 'url';
  const ext = (
    doc.file_type ||
    (doc.file_name?.includes('.') ? doc.file_name.split('.').pop() : '') ||
    ''
  )
    .replace(/^\./, '')
    .toLowerCase();
  if (doc.type === 'manual' || ext === 'manual' || ext === 'md' || ext === 'markdown') {
    return 'markdown';
  }
  if (ext === 'pdf') return 'pdf';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) return 'image';
  if (['txt', 'csv', 'json', 'html', 'htm', 'xml', 'log', 'yaml', 'yml'].includes(ext)) {
    return 'text';
  }
  return 'office';
}

export function matchesFileTypeFilter(doc: EnrichedKnowledge, filter: string): boolean {
  if (!filter) return true;
  if (filter === 'url') return doc.type === 'url';
  const ext = (
    doc.file_type ||
    (doc.file_name?.includes('.') ? doc.file_name.split('.').pop() : '') ||
    ''
  )
    .replace(/^\./, '')
    .toLowerCase();
  if (filter === 'pdf') return ext === 'pdf';
  if (filter === 'doc') return ext === 'doc' || ext === 'docx';
  if (filter === 'md') return ext === 'md' || ext === 'markdown' || doc.type === 'manual';
  if (filter === 'sheet') return ext === 'xls' || ext === 'xlsx' || ext === 'csv';
  if (filter === 'ppt') return ext === 'ppt' || ext === 'pptx';
  if (filter === 'text') {
    return ['txt', 'json', 'html', 'htm', 'xml', 'log', 'yaml', 'yml', 'manual'].includes(ext);
  }
  return true;
}

export function matchesStatusFilter(doc: EnrichedKnowledge, filter: string): boolean {
  if (!filter) return true;
  const s = (doc.parse_status || '').toLowerCase();
  if (filter === 'completed') return s === 'completed' || s === 'success' || s === 'done';
  if (filter === 'failed') return s === 'failed' || s === 'error';
  if (filter === 'draft') return s === 'draft';
  if (filter === 'processing') {
    return ['pending', 'processing', 'parsing', 'queued', 'finalizing'].includes(s);
  }
  return true;
}

export function matchesSourceFilter(doc: EnrichedKnowledge, filter: string): boolean {
  if (!filter) return true;
  if (filter === 'mcp') return doc.source_origin === 'mcp';
  if (filter === 'url') return doc.type === 'url';
  if (filter === 'manual') return doc.type === 'manual';
  if (filter === 'file') {
    return doc.type !== 'url' && doc.type !== 'manual' && doc.source_origin !== 'mcp';
  }
  return true;
}
