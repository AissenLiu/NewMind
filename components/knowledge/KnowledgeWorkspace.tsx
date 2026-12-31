'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Edit3,
  ExternalLink,
  FilePlus2,
  FileText,
  FileUp,
  FolderInput,
  FolderOpen,
  Globe,
  ListTodo,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  NotebookPen,
  PenLine,
  Play,
  Search,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import ConfirmDialog from '@/components/ConfirmDialog';
import { openSettingsModal } from '@/components/settings/SettingsModal';
import DocumentBatchBar from '@/components/knowledge/DocumentBatchBar';
import DocumentCardView from '@/components/knowledge/DocumentCardView';
import DocumentListView, {
  formatDocBytes,
  formatFriendlyDocError,
} from '@/components/knowledge/DocumentListView';
import DocumentToolbar, {
  type DocFilterState,
  type DocSortKey,
  type DocViewMode,
} from '@/components/knowledge/DocumentToolbar';
import KnowledgeBaseListView from '@/components/knowledge/KnowledgeBaseListView';
import dynamic from 'next/dynamic';
import KnowledgeDetailHeader, {
  type KbDetailTab,
} from '@/components/knowledge/KnowledgeDetailHeader';
const WikiWorkspacePanel = dynamic(() => import('@/components/knowledge/WikiWorkspacePanel'), {
  ssr: false,
  loading: () => (
    <div className="flex flex-1 items-center justify-center text-[12.5px] text-gray-400">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      加载 Wiki 工作区中...
    </div>
  ),
});
import { useResizablePane } from '@/hooks/useResizablePane';
import { formatTaskGroupDate, toDateInputValue } from '@/lib/taskDates';
import { notifyTasksChanged } from '@/lib/notifications';
import { getOverlayDepth, registerOverlayEscape } from '@/lib/overlay-stack';
import type {
  EngineRuntimeStatus,
  EnrichedKnowledge,
  EnrichedKnowledgeBase,
  KbMcpAccess,
  WeKnoraChunk,
  WeKnoraSearchResult,
  WeKnoraTag,
} from '@/lib/weknora/types';

type AskSource = WeKnoraSearchResult & {
  knowledge_base_name?: string;
  refIndex: number;
};

type WorkspaceView = 'list' | 'detail' | 'search';

const DOCS_PAGE_SIZE = 30;
const DOC_VIEW_MODE_KEY = 'newmind-kb-doc-view-mode';
const PINNED_KB_IDS_KEY = 'newmind-kb-pinned-ids';

type DocPreviewKind = 'pdf' | 'image' | 'markdown' | 'text' | 'url' | 'office';

function formatDocFileType(doc: EnrichedKnowledge): string {
  const ft = (doc.file_type || doc.type || '').toLowerCase().trim();
  if (!ft) return '';
  if (ft === 'manual') return '文本';
  if (ft === 'url') return '网页';
  if (ft === 'faq') return '问答对';
  return ft.toUpperCase();
}

function classifyPreviewKind(doc: EnrichedKnowledge): DocPreviewKind {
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

function matchesFileTypeFilter(doc: EnrichedKnowledge, filter: string): boolean {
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

function matchesStatusFilter(doc: EnrichedKnowledge, filter: string): boolean {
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

function matchesSourceFilter(doc: EnrichedKnowledge, filter: string): boolean {
  if (!filter) return true;
  if (filter === 'mcp') return doc.source_origin === 'mcp';
  if (filter === 'url') return doc.type === 'url';
  if (filter === 'manual') return doc.type === 'manual';
  if (filter === 'file') return doc.type !== 'url' && doc.type !== 'manual' && doc.source_origin !== 'mcp';
  return true;
}

export default function KnowledgeWorkspace() {
  // Engine & bases state
  const [engineStatus, setEngineStatus] = useState<EngineRuntimeStatus | null>(null);
  const [bases, setBases] = useState<EnrichedKnowledgeBase[]>([]);
  const [activeKbId, setActiveKbId] = useState<string | null>(null);
  const [loadingBases, setLoadingBases] = useState(true);
  const [startingEngine, setStartingEngine] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Two-level WeKnora navigation: list (card grid) <-> detail (breadcrumb + tabs) <-> search
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('list');
  const [detailTab, setDetailTab] = useState<KbDetailTab>('documents');
  const [searchReturnView, setSearchReturnView] = useState<'list' | 'detail'>('list');

  // Persisted UI preferences: document list/grid view & pinned KBs
  const [docViewMode, setDocViewMode] = useState<DocViewMode>('list');
  const [pinnedKbIds, setPinnedKbIds] = useState<string[]>([]);

  // Resizable right-side chunk drawer
  const chunkDrawerPane = useResizablePane({
    storageKey: 'newmind-kb-chunk-drawer-width',
    defaultWidth: 380,
    minWidth: 310,
    maxWidth: 560,
    direction: 'left',
  });

  // Create KB modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKbName, setNewKbName] = useState('');
  const [newKbDesc, setNewKbDesc] = useState('');
  const [newKbMcpAccess, setNewKbMcpAccess] = useState<KbMcpAccess>('readonly');
  const [creatingKb, setCreatingKb] = useState(false);

  // Edit KB modal
  const [editKbTarget, setEditKbTarget] = useState<EnrichedKnowledgeBase | null>(null);
  const [editKbName, setEditKbName] = useState('');
  const [editKbDesc, setEditKbDesc] = useState('');
  const [editKbMcpAccess, setEditKbMcpAccess] = useState<KbMcpAccess>('readonly');
  const [editKbChunkSize, setEditKbChunkSize] = useState('512');
  const [editKbChunkOverlap, setEditKbChunkOverlap] = useState('100');
  const [savingKb, setSavingKb] = useState(false);

  // Confirm dialogs & move modal
  const [deleteKbTarget, setDeleteKbTarget] = useState<EnrichedKnowledgeBase | null>(null);
  const [deleteDocTarget, setDeleteDocTarget] = useState<EnrichedKnowledge | null>(null);
  const [moveDocTargets, setMoveDocTargets] = useState<EnrichedKnowledge[]>([]);
  const [moveTargetKbId, setMoveTargetKbId] = useState<string>('');
  const [moveReparse, setMoveReparse] = useState(false);
  const [movingDoc, setMovingDoc] = useState(false);

  // Batch document selection
  const [batchMode, setBatchMode] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const lastSelectedIdxRef = useRef<number>(-1);

  // Documents, filters, sorting, tags
  const [docs, setDocs] = useState<EnrichedKnowledge[]>([]);
  const [docsTotal, setDocsTotal] = useState(0);
  const [docsPage, setDocsPage] = useState(1);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docKeyword, setDocKeyword] = useState('');
  const [debouncedDocKeyword, setDebouncedDocKeyword] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string>('');
  const [docFilters, setDocFilters] = useState<DocFilterState>({
    fileType: '',
    parseStatus: '',
    source: '',
  });
  const [docSortBy, setDocSortBy] = useState<DocSortKey>('updated_desc');
  const [tags, setTags] = useState<WeKnoraTag[]>([]);
  const [expandedErrorDocId, setExpandedErrorDocId] = useState<string | null>(null);
  const [openDocMenuId, setOpenDocMenuId] = useState<string | null>(null);
  const [retryingFailed, setRetryingFailed] = useState(false);

  // Modals for URL / Text ingestion & global drag-drop
  const [showUrlModal, setShowUrlModal] = useState(false);
  const [showTextModal, setShowTextModal] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  useEffect(() => {
    setModalError(null);
  }, [showCreateModal, editKbTarget, showUrlModal, showTextModal, moveDocTargets.length]);
  const [intakeUrl, setIntakeUrl] = useState('');
  const [intakeTitle, setIntakeTitle] = useState('');
  const [intakeText, setIntakeText] = useState('');
  const [intakeTagId, setIntakeTagId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const deepLinkKbIdRef = useRef<string | null>(null);
  const deepLinkDocIdRef = useRef<string | null>(null);

  // Source file preview modal
  const [previewDoc, setPreviewDoc] = useState<EnrichedKnowledge | null>(null);
  const [previewText, setPreviewText] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewRawMode, setPreviewRawMode] = useState(false);
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  const [openingDocId, setOpeningDocId] = useState<string | null>(null);

  // Chunk drawer
  const [chunkDoc, setChunkDoc] = useState<EnrichedKnowledge | null>(null);
  const [chunks, setChunks] = useState<WeKnoraChunk[]>([]);
  const [chunksTotal, setChunksTotal] = useState(0);
  const [chunksPage, setChunksPage] = useState(1);
  const [loadingChunks, setLoadingChunks] = useState(false);
  const [editingChunkId, setEditingChunkId] = useState<string | null>(null);
  const [editingChunkContent, setEditingChunkContent] = useState('');
  const [savingChunk, setSavingChunk] = useState(false);

  // Cross-KB Search & lightweight Q&A
  const [searchKbIds, setSearchKbIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [keywordOnly, setKeywordOnly] = useState(false);
  const [matchCount, setMatchCount] = useState(8);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<
    Array<WeKnoraSearchResult & { knowledge_base_name?: string }>
  >([]);
  const [asking, setAsking] = useState(false);
  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askSources, setAskSources] = useState<AskSource[]>([]);
  const [highlightedRef, setHighlightedRef] = useState<number | null>(null);
  const [convertingAction, setConvertingAction] = useState<'todo' | 'note' | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((prev) => (prev === msg ? null : prev)), 3200);
  }, []);

  // 初始化本地偏好（视图模式、置顶知识库）及 URL 深链 (?kbId=&docId=)
  useEffect(() => {
    try {
      const savedView = localStorage.getItem(DOC_VIEW_MODE_KEY);
      if (savedView === 'grid' || savedView === 'list') {
        setDocViewMode(savedView);
      }
      const savedPins = localStorage.getItem(PINNED_KB_IDS_KEY);
      if (savedPins) {
        const parsed = JSON.parse(savedPins);
        if (Array.isArray(parsed)) {
          setPinnedKbIds(parsed.filter((v): v is string => typeof v === 'string'));
        }
      }
      const sp = new URLSearchParams(window.location.search);
      const qKbId = sp.get('kbId')?.trim() || null;
      const qDocId = sp.get('docId')?.trim() || null;
      if (qKbId) deepLinkKbIdRef.current = qKbId;
      if (qDocId) deepLinkDocIdRef.current = qDocId;
    } catch {}
  }, []);

  const handleChangeDocViewMode = (mode: DocViewMode) => {
    setDocViewMode(mode);
    if (mode === 'list') setBatchMode(false);
    try {
      localStorage.setItem(DOC_VIEW_MODE_KEY, mode);
    } catch {}
  };

  const handleTogglePinKb = (kbId: string) => {
    setPinnedKbIds((prev) => {
      const next = prev.includes(kbId) ? prev.filter((id) => id !== kbId) : [kbId, ...prev];
      try {
        localStorage.setItem(PINNED_KB_IDS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  // 文档搜索防抖 300ms
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedDocKeyword(docKeyword.trim());
      setDocsPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [docKeyword]);

  const activeKb = useMemo(
    () => bases.find((b) => b.id === activeKbId) ?? null,
    [bases, activeKbId]
  );

  const movableTargetBases = useMemo(
    () => bases.filter((b) => b.id !== activeKbId),
    [bases, activeKbId]
  );

  // 客户端筛选 + 排序后的可见文档列表
  const displayedDocs = useMemo(() => {
    const filtered = docs.filter(
      (doc) =>
        matchesFileTypeFilter(doc, docFilters.fileType) &&
        matchesStatusFilter(doc, docFilters.parseStatus) &&
        matchesSourceFilter(doc, docFilters.source)
    );
    return [...filtered].sort((a, b) => {
      if (docSortBy === 'name_asc') {
        return (a.title || a.file_name || '').localeCompare(
          b.title || b.file_name || '',
          'zh-CN'
        );
      }
      if (docSortBy === 'name_desc') {
        return (b.title || b.file_name || '').localeCompare(
          a.title || a.file_name || '',
          'zh-CN'
        );
      }
      if (docSortBy === 'size_desc') {
        return (b.file_size || 0) - (a.file_size || 0);
      }
      const ta = new Date(a.updated_at || a.created_at || 0).getTime();
      const tb = new Date(b.updated_at || b.created_at || 0).getTime();
      return docSortBy === 'updated_asc' ? ta - tb : tb - ta;
    });
  }, [docs, docFilters, docSortBy]);

  const loadBasesAndStatus = useCallback(
    async (ensureStart = true, opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoadingBases(true);
      if (!opts?.silent) setBannerError(null);
      try {
        const statusRes = await fetch('/api/kb/status');
        const statusData = (await statusRes.json()) as EngineRuntimeStatus;
        setEngineStatus(statusData);

        if (!statusData.healthy && ensureStart) {
          if (statusData.mode === 'embedded' && !statusData.binaryFound) {
            setBases([]);
            if (!opts?.silent) setLoadingBases(false);
            return;
          }
          setStartingEngine(true);
          const startRes = await fetch('/api/kb/status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'start' }),
          });
          const startData = (await startRes.json()) as {
            status?: EngineRuntimeStatus;
            error?: string;
          };
          setStartingEngine(false);
          if (!startRes.ok) {
            throw new Error(startData.error || '知识库服务启动失败');
          }
          if (startData.status) setEngineStatus(startData.status);
        }

        const basesRes = await fetch('/api/kb/bases');
        const basesData = (await basesRes.json()) as {
          bases?: EnrichedKnowledgeBase[];
          error?: string;
        };
        if (!basesRes.ok) {
          throw new Error(basesData.error || '加载知识库列表失败');
        }
        const list = basesData.bases || [];
        setBases(list);

        const targetKb = deepLinkKbIdRef.current;
        if (targetKb && list.some((b) => b.id === targetKb)) {
          deepLinkKbIdRef.current = null;
          setActiveKbId(targetKb);
          setWorkspaceView('detail');
          setDetailTab('documents');
        } else {
          setActiveKbId((prev) => {
            if (prev && list.some((b) => b.id === prev)) return prev;
            return list[0]?.id ?? null;
          });
        }

        setSearchKbIds((prev) => {
          const valid = prev.filter((id) => list.some((b) => b.id === id));
          if (valid.length > 0) return valid;
          return list.map((b) => b.id);
        });
      } catch (err) {
        if (!opts?.silent) {
          setBannerError(err instanceof Error ? err.message : '加载知识库失败');
        }
      } finally {
        setStartingEngine(false);
        if (!opts?.silent) setLoadingBases(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadBasesAndStatus(true);
  }, [loadBasesAndStatus]);

  const loadDocumentsAndTags = useCallback(
    async (kbId: string, opts?: { silent?: boolean; pageOverride?: number }) => {
      if (!opts?.silent) setLoadingDocs(true);
      try {
        const page = opts?.pageOverride ?? docsPage;
        const qs = new URLSearchParams({
          page: String(page),
          pageSize: String(DOCS_PAGE_SIZE),
        });
        if (debouncedDocKeyword) qs.set('keyword', debouncedDocKeyword);
        if (selectedTagId) qs.set('tagId', selectedTagId);

        const [docsRes, tagsRes] = await Promise.all([
          fetch(`/api/kb/bases/${encodeURIComponent(kbId)}/documents?${qs.toString()}`),
          fetch(`/api/kb/bases/${encodeURIComponent(kbId)}/tags`),
        ]);
        if (docsRes.ok) {
          const d = (await docsRes.json()) as { data?: EnrichedKnowledge[]; total?: number };
          setDocs(d.data || []);
          setDocsTotal(d.total ?? 0);
        }
        if (tagsRes.ok) {
          const t = (await tagsRes.json()) as { tags?: WeKnoraTag[] };
          setTags(t.tags || []);
        }
      } catch (err) {
        if (!opts?.silent) {
          setBannerError(err instanceof Error ? err.message : '读取文档列表失败');
        }
      } finally {
        if (!opts?.silent) setLoadingDocs(false);
      }
    },
    [debouncedDocKeyword, selectedTagId, docsPage]
  );

  useEffect(() => {
    if (workspaceView !== 'detail' || !activeKbId) {
      return;
    }
    void loadDocumentsAndTags(activeKbId);
  }, [workspaceView, activeKbId, loadDocumentsAndTags]);

  // 有解析中文档时自动轮询刷新状态
  const hasProcessingDoc = useMemo(
    () =>
      docs.some((d) => {
        const s = (d.parse_status || '').toLowerCase();
        return (
          s === 'pending' ||
          s === 'processing' ||
          s === 'parsing' ||
          s === 'queued' ||
          s === 'finalizing' ||
          s === 'deleting'
        );
      }),
    [docs]
  );

  const failedDocsCount = useMemo(
    () =>
      docs.filter((d) => {
        const s = (d.parse_status || '').toLowerCase();
        return s === 'failed' || s === 'error';
      }).length,
    [docs]
  );

  const wasProcessingRef = useRef(false);
  useEffect(() => {
    if (wasProcessingRef.current && !hasProcessingDoc && activeKbId) {
      void loadBasesAndStatus(false, { silent: true });
    }
    wasProcessingRef.current = hasProcessingDoc;
  }, [hasProcessingDoc, activeKbId, loadBasesAndStatus]);

  useEffect(() => {
    if (workspaceView !== 'detail' || !activeKbId || !hasProcessingDoc) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void loadDocumentsAndTags(activeKbId, { silent: true });
      void loadBasesAndStatus(false, { silent: true });
    }, 3500);
    return () => clearInterval(timer);
  }, [workspaceView, activeKbId, hasProcessingDoc, loadDocumentsAndTags, loadBasesAndStatus]);

  const enterKbDetail = (kbId: string) => {
    setActiveKbId(kbId);
    setWorkspaceView('detail');
    setDetailTab('documents');
    setSelectedTagId('');
    setDocKeyword('');
    setDebouncedDocKeyword('');
    setDocFilters({ fileType: '', parseStatus: '', source: '' });
    setDocsPage(1);
    setChunkDoc(null);
    setExpandedErrorDocId(null);
    setBatchMode(false);
    setSelectedDocIds([]);
    lastSelectedIdxRef.current = -1;
  };

  const openSearchWorkspace = (from: 'list' | 'detail', scopeKbId?: string) => {
    setSearchReturnView(from);
    if (scopeKbId) {
      setSearchKbIds([scopeKbId]);
    } else if (bases.length > 0) {
      setSearchKbIds(bases.map((b) => b.id));
    }
    setChunkDoc(null);
    setWorkspaceView('search');
  };

  const openEditKbModal = (kb: EnrichedKnowledgeBase) => {
    setEditKbTarget(kb);
    setEditKbName(kb.name);
    setEditKbDesc(kb.description || '');
    setEditKbMcpAccess(kb.mcp_access || 'readonly');
    setEditKbChunkSize(String(kb.chunking_config?.chunk_size ?? 512));
    setEditKbChunkOverlap(String(kb.chunking_config?.chunk_overlap ?? 100));
  };

  const handleSaveEditKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editKbTarget || !editKbName.trim()) return;
    setSavingKb(true);
    setModalError(null);
    const parsedChunkSize = Number.parseInt(editKbChunkSize, 10);
    const parsedChunkOverlap = Number.parseInt(editKbChunkOverlap, 10);
    const clampedChunkSize = Number.isFinite(parsedChunkSize)
      ? Math.max(128, Math.min(4096, parsedChunkSize))
      : 512;
    const clampedChunkOverlap = Number.isFinite(parsedChunkOverlap)
      ? Math.max(0, Math.min(1024, parsedChunkOverlap))
      : 100;
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(editKbTarget.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editKbName.trim(),
          description: editKbDesc.trim(),
          mcp_access: editKbMcpAccess,
          chunk_size: clampedChunkSize,
          chunk_overlap: clampedChunkOverlap,
        }),
      });
      const data = (await res.json()) as { base?: EnrichedKnowledgeBase; error?: string };
      if (!res.ok) throw new Error(data.error || '保存知识库设置失败');
      if (data.base) {
        setBases((prev) => prev.map((b) => (b.id === data.base!.id ? data.base! : b)));
      }
      setEditKbTarget(null);
      setModalError(null);
      showToast('知识库设置已更新');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '保存知识库设置失败');
    } finally {
      setSavingKb(false);
    }
  };

  const handleCreateKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKbName.trim()) return;
    setCreatingKb(true);
    setModalError(null);
    try {
      const res = await fetch('/api/kb/bases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newKbName.trim(),
          description: newKbDesc.trim(),
          mcp_access: newKbMcpAccess,
        }),
      });
      const data = (await res.json()) as { base?: EnrichedKnowledgeBase; error?: string };
      if (!res.ok) throw new Error(data.error || '创建知识库失败');
      if (data.base) {
        setBases((prev) => [data.base!, ...prev]);
        setSearchKbIds((prev) => [data.base!.id, ...prev]);
        enterKbDetail(data.base.id);
      }
      setShowCreateModal(false);
      setModalError(null);
      setNewKbName('');
      setNewKbDesc('');
      setNewKbMcpAccess('readonly');
      showToast('知识库已创建');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setCreatingKb(false);
    }
  };

  const handleDeleteKb = async () => {
    if (!deleteKbTarget) return;
    const id = deleteKbTarget.id;
    setDeleteKbTarget(null);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || '删除失败');
      }
      setBases((prev) => {
        const next = prev.filter((b) => b.id !== id);
        if (activeKbId === id) {
          setActiveKbId(next[0]?.id ?? null);
          setWorkspaceView('list');
        }
        return next;
      });
      setChunkDoc(null);
      showToast('知识库已删除');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除知识库失败');
    }
  };

  const handleReorderKbs = async (sourceId: string, targetId: string) => {
    const fromIdx = bases.findIndex((b) => b.id === sourceId);
    const toIdx = bases.findIndex((b) => b.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

    const nextBases = [...bases];
    const [moved] = nextBases.splice(fromIdx, 1);
    nextBases.splice(toIdx, 0, moved);
    setBases(nextBases);

    try {
      const res = await fetch('/api/kb/bases/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: nextBases.map((b) => b.id) }),
      });
      if (!res.ok) throw new Error('保存知识库顺序失败');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '保存知识库顺序失败');
      void loadBasesAndStatus(false, { silent: true });
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    if (!activeKbId) return;
    const list = Array.from(files);
    if (list.length === 0) return;

    setUploading(true);
    setBannerError(null);
    let okCount = 0;
    const errs: string[] = [];

    for (const file of list) {
      try {
        const fd = new FormData();
        fd.append('file', file);
        if (selectedTagId) fd.append('tagId', selectedTagId);
        const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
          method: 'POST',
          body: fd,
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || '上传失败');
        okCount += 1;
      } catch (err) {
        const raw = err instanceof Error ? err.message : '上传失败';
        errs.push(`${file.name}: ${formatFriendlyDocError(raw)}`);
      }
    }

    setUploading(false);
    if (okCount > 0) {
      showToast(`已导入 ${okCount} 个文件，正在后台解析处理`);
      setDocsPage(1);
      void loadDocumentsAndTags(activeKbId, { pageOverride: 1 });
      void loadBasesAndStatus(false, { silent: true });
    }
    if (errs.length > 0) {
      setBannerError(errs.join('；'));
    }
  };

  const handleIngestUrlOrText = async (mode: 'url' | 'text', e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKbId) return;
    setUploading(true);
    setModalError(null);
    try {
      const payload =
        mode === 'url'
          ? { mode: 'url', url: intakeUrl.trim(), title: intakeTitle.trim(), tagId: intakeTagId }
          : {
              mode: 'text',
              title: intakeTitle.trim(),
              content: intakeText.trim(),
              tagId: intakeTagId,
            };

      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || '导入失败');

      setIntakeUrl('');
      setIntakeTitle('');
      setIntakeText('');
      setIntakeTagId('');
      setShowUrlModal(false);
      setShowTextModal(false);
      setModalError(null);
      showToast(mode === 'url' ? '网页链接已提交，正在后台解析' : '文本文档已添加，正在后台解析');
      setDocsPage(1);
      void loadDocumentsAndTags(activeKbId, { pageOverride: 1 });
      void loadBasesAndStatus(false, { silent: true });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateTagByName = async (name: string) => {
    if (!activeKbId || !name.trim()) return;
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      const data = (await res.json()) as { tag?: WeKnoraTag; error?: string };
      if (!res.ok) throw new Error(data.error || '创建标签失败');
      if (data.tag) setTags((prev) => [...prev, data.tag!]);
      showToast(`标签「${name.trim()}」已创建`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '创建标签失败');
    }
  };

  const handleDeleteTag = async (tagId: string) => {
    if (!activeKbId || !tagId) return;
    try {
      const res = await fetch(
        `/api/kb/bases/${encodeURIComponent(activeKbId)}/tags?tagId=${encodeURIComponent(tagId)}`,
        { method: 'DELETE' }
      );
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error || '删除标签失败');
      setTags((prev) => prev.filter((t) => t.id !== tagId));
      setDocs((prev) =>
        prev.map((d) => (d.tag_id === tagId ? { ...d, tag_id: undefined } : d))
      );
      if (selectedTagId === tagId) setSelectedTagId('');
      showToast('标签已删除');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除标签失败');
    }
  };

  const handleAssignDocTag = async (docId: string, tagId: string) => {
    try {
      const res = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tagId: tagId || null }),
      });
      if (!res.ok) throw new Error('更新标签失败');
      setDocs((prev) =>
        prev.map((d) => (d.id === docId ? { ...d, tag_id: tagId || undefined } : d))
      );
      showToast('文档标签已更新');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '更新标签失败');
    }
  };

  const handleReparseDoc = async (docId: string) => {
    try {
      const res = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reparse' }),
      });
      if (!res.ok) throw new Error('触发重新解析失败');
      setExpandedErrorDocId((prev) => (prev === docId ? null : prev));
      showToast('已重新提交解析');
      if (activeKbId) void loadDocumentsAndTags(activeKbId, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '重新解析失败');
    }
  };

  const handleReparseAllFailed = async () => {
    if (!activeKbId) return;
    setRetryingFailed(true);
    setBannerError(null);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'reparse_failed' }),
      });
      const data = (await res.json()) as {
        totalFailed?: number;
        triggered?: number;
        errors?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '批量重试失败');
      setExpandedErrorDocId(null);
      showToast(
        data.triggered
          ? `已重新提交 ${data.triggered} 篇失败文档进行解析`
          : '当前知识库没有需要重试的失败文档'
      );
      if (data.errors && data.errors.length > 0) {
        setBannerError(data.errors.join('；'));
      }
      void loadDocumentsAndTags(activeKbId, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '批量重试失败');
    } finally {
      setRetryingFailed(false);
    }
  };

  const openMoveDocModal = (targets: EnrichedKnowledge[]) => {
    if (targets.length === 0) return;
    const notReady = targets.filter((d) => (d.parse_status || '').toLowerCase() !== 'completed');
    if (notReady.length > 0) {
      showToast('仅「已就绪」状态的文档支持移动，请先等待解析完成或取消勾选未就绪文档');
      return;
    }
    if (targets.length > 20) {
      showToast('单次批量移动最多支持 20 篇文档');
      return;
    }
    if (movableTargetBases.length === 0) {
      showToast('请先新建另一个知识库后再移动文档');
      return;
    }
    setMoveDocTargets(targets);
    setMoveTargetKbId(movableTargetBases[0].id);
    setMoveReparse(false);
  };

  const handleConfirmMoveDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (moveDocTargets.length === 0 || !moveTargetKbId || !activeKbId) return;
    setMovingDoc(true);
    setModalError(null);
    try {
      const isBatch = moveDocTargets.length > 1;
      const res = isBatch
        ? await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: 'batch_move',
              knowledgeIds: moveDocTargets.map((d) => d.id),
              targetKbId: moveTargetKbId,
              moveMode: moveReparse ? 'reparse' : 'reuse_vectors',
            }),
          })
        : await fetch(`/api/kb/documents/${encodeURIComponent(moveDocTargets[0].id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'move',
              sourceKbId: activeKbId,
              targetKbId: moveTargetKbId,
              mode: moveReparse ? 'reparse' : 'reuse_vectors',
            }),
          });
      const data = (await res.json()) as {
        completed?: boolean;
        targetKbName?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '移动文档失败');

      const movedSet = new Set(moveDocTargets.map((d) => d.id));
      const targetName =
        data.targetKbName ||
        bases.find((b) => b.id === moveTargetKbId)?.name ||
        '目标知识库';
      setMoveDocTargets([]);
      setModalError(null);
      setSelectedDocIds((prev) => prev.filter((id) => !movedSet.has(id)));
      if (chunkDoc && movedSet.has(chunkDoc.id)) setChunkDoc(null);
      if (previewDoc && movedSet.has(previewDoc.id)) setPreviewDoc(null);
      if (data.completed) {
        setDocs((prev) => prev.filter((d) => !movedSet.has(d.id)));
        setDocsTotal((n) => Math.max(0, n - movedSet.size));
      }
      const countText = movedSet.size > 1 ? ` ${movedSet.size} 篇文档` : '';
      showToast(
        data.completed
          ? `已移动${countText}到「${targetName}」`
          : `已提交移动${countText}到「${targetName}」，正在后台处理`
      );
      void loadDocumentsAndTags(activeKbId, { silent: true });
      void loadBasesAndStatus(false, { silent: true });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '移动文档失败');
    } finally {
      setMovingDoc(false);
    }
  };

  const toggleSelectDoc = (docId: string, shiftKey = false) => {
    const idx = displayedDocs.findIndex((d) => d.id === docId);
    if (shiftKey && lastSelectedIdxRef.current >= 0 && idx >= 0) {
      const start = Math.min(lastSelectedIdxRef.current, idx);
      const end = Math.max(lastSelectedIdxRef.current, idx);
      const rangeIds = displayedDocs.slice(start, end + 1).map((d) => d.id);
      setSelectedDocIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
    } else {
      setSelectedDocIds((prev) =>
        prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
      );
    }
    if (idx >= 0) lastSelectedIdxRef.current = idx;
  };

  const handleToggleSelectAllVisible = (checked: boolean) => {
    if (checked) {
      setSelectedDocIds(displayedDocs.map((d) => d.id));
    } else {
      setSelectedDocIds([]);
    }
  };

  const handleBatchAssignTag = async (tagId: string) => {
    if (!activeKbId || selectedDocIds.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'batch_tag',
          knowledgeIds: selectedDocIds,
          tagId: tagId || null,
        }),
      });
      if (!res.ok) throw new Error('批量更新标签失败');
      const selectedSet = new Set(selectedDocIds);
      setDocs((prev) =>
        prev.map((d) => (selectedSet.has(d.id) ? { ...d, tag_id: tagId || undefined } : d))
      );
      showToast(`已为 ${selectedDocIds.length} 篇文档更新标签`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '批量更新标签失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleConfirmBatchDelete = async () => {
    if (!activeKbId || selectedDocIds.length === 0) return;
    setConfirmBatchDelete(false);
    setBatchBusy(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'batch_delete',
          knowledgeIds: selectedDocIds,
        }),
      });
      const data = (await res.json()) as { deleted?: number; errors?: string[]; error?: string };
      if (!res.ok) throw new Error(data.error || '批量删除失败');
      const deletedSet = new Set(selectedDocIds);
      setDocs((prev) => prev.filter((d) => !deletedSet.has(d.id)));
      setDocsTotal((n) => Math.max(0, n - (data.deleted ?? selectedDocIds.length)));
      if (chunkDoc && deletedSet.has(chunkDoc.id)) setChunkDoc(null);
      setSelectedDocIds([]);
      setBatchMode(false);
      showToast(`已删除 ${data.deleted ?? 0} 篇文档`);
      if (data.errors && data.errors.length > 0) {
        setBannerError(data.errors.slice(0, 3).join('；'));
      }
      void loadBasesAndStatus(false, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '批量删除失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleDeleteDoc = async () => {
    if (!deleteDocTarget) return;
    const docId = deleteDocTarget.id;
    setDeleteDocTarget(null);
    try {
      const res = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('删除文档失败');
      setDocs((prev) => prev.filter((d) => d.id !== docId));
      setDocsTotal((n) => Math.max(0, n - 1));
      setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
      if (chunkDoc?.id === docId) setChunkDoc(null);
      if (expandedErrorDocId === docId) setExpandedErrorDocId(null);
      showToast('文档已删除');
      void loadBasesAndStatus(false, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除文档失败');
    }
  };

  const copyText = async (text: string, successHint: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successHint);
    } catch {
      setBannerError('复制失败，请手动选中复制');
    }
  };

  const openPreviewModal = useCallback(async (doc: EnrichedKnowledge, keepFullscreen = false) => {
    setPreviewDoc(doc);
    setPreviewText('');
    setPreviewRawMode(false);
    if (!keepFullscreen) setPreviewFullscreen(false);
    const kind = classifyPreviewKind(doc);

    if (kind === 'pdf' || kind === 'image' || kind === 'office') {
      setPreviewLoading(false);
      return;
    }

    if (doc.metadata && typeof doc.metadata.content === 'string' && doc.metadata.content.trim()) {
      setPreviewText(doc.metadata.content);
      setPreviewLoading(false);
      return;
    }

    setPreviewLoading(true);
    try {
      if (kind === 'url') {
        const res = await fetch(
          `/api/kb/documents/${encodeURIComponent(doc.id)}/chunks?page=1&pageSize=50`
        );
        if (res.ok) {
          const data = (await res.json()) as { data?: WeKnoraChunk[] };
          const joined = (data.data || [])
            .sort((a, b) => a.chunk_index - b.chunk_index)
            .map((c) => c.content)
            .join('\n\n');
          setPreviewText(joined || '（暂无可预览正文，可点击上方「打开原网页」查看）');
        }
      } else {
        const res = await fetch(`/api/kb/documents/${encodeURIComponent(doc.id)}/preview`);
        if (res.ok) {
          const text = await res.text();
          setPreviewText(text);
        } else {
          const chunkRes = await fetch(
            `/api/kb/documents/${encodeURIComponent(doc.id)}/chunks?page=1&pageSize=50`
          );
          if (chunkRes.ok) {
            const data = (await chunkRes.json()) as { data?: WeKnoraChunk[] };
            const joined = (data.data || [])
              .sort((a, b) => a.chunk_index - b.chunk_index)
              .map((c) => c.content)
              .join('\n\n');
            setPreviewText(joined || '（无法读取源文件内容）');
          }
        }
      }
    } catch (err) {
      setPreviewText(`预览加载失败：${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  // 深链 (?kbId=&docId=) 自动定位并打开对应文档预览
  useEffect(() => {
    const targetDocId = deepLinkDocIdRef.current;
    if (!targetDocId) return;
    const matched = docs.find((d) => d.id === targetDocId);
    if (matched) {
      deepLinkDocIdRef.current = null;
      void openPreviewModal(matched);
      return;
    }
    if (docs.length > 0 && !loadingDocs) {
      deepLinkDocIdRef.current = null;
      void fetch(`/api/kb/documents/${encodeURIComponent(targetDocId)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { document?: EnrichedKnowledge } | null) => {
          if (data?.document) {
            void openPreviewModal(data.document);
          }
        })
        .catch(() => {});
    }
  }, [docs, loadingDocs, openPreviewModal]);

  // 5 个表单弹窗统一接入全局浮层 Escape 栈
  useEffect(() => {
    const hasFormModal = Boolean(
      showUrlModal || showTextModal || showCreateModal || editKbTarget || moveDocTargets.length > 0
    );
    if (!hasFormModal) return;
    return registerOverlayEscape(() => {
      if (moveDocTargets.length > 0) {
        if (!movingDoc) setMoveDocTargets([]);
      } else if (editKbTarget) {
        if (!savingKb) setEditKbTarget(null);
      } else if (showCreateModal) {
        if (!creatingKb) setShowCreateModal(false);
      } else if (showTextModal) {
        if (!uploading) setShowTextModal(false);
      } else if (showUrlModal) {
        if (!uploading) setShowUrlModal(false);
      }
    });
  }, [
    showUrlModal,
    showTextModal,
    showCreateModal,
    editKbTarget,
    moveDocTargets,
    movingDoc,
    savingKb,
    creatingKb,
    uploading,
  ]);

  // 预览弹窗快捷键（接入全局浮层栈，防止顶层弹窗打开时按键穿透）
  useEffect(() => {
    if (!previewDoc) return;
    const unregister = registerOverlayEscape(() => {
      if (previewFullscreen) {
        setPreviewFullscreen(false);
      } else {
        setPreviewDoc(null);
      }
    });
    const myDepth = getOverlayDepth();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (getOverlayDepth() > myDepth) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setPreviewFullscreen((v) => !v);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const idx = displayedDocs.findIndex((d) => d.id === previewDoc.id);
        if (idx < 0) return;
        const nextIdx = e.key === 'ArrowLeft' ? idx - 1 : idx + 1;
        if (nextIdx >= 0 && nextIdx < displayedDocs.length) {
          e.preventDefault();
          void openPreviewModal(displayedDocs[nextIdx], true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unregister();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [previewDoc, previewFullscreen, displayedDocs, openPreviewModal]);

  // 点击空白处关闭文档操作菜单
  useEffect(() => {
    if (!openDocMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-doc-action-menu]')) {
        setOpenDocMenuId(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [openDocMenuId]);

  const handleOpenSourceFile = async (
    doc: EnrichedKnowledge,
    action: 'open' | 'reveal' = 'open'
  ) => {
    if (action === 'open' && doc.type === 'url' && doc.source && /^https?:\/\//i.test(doc.source)) {
      window.open(doc.source, '_blank', 'noopener,noreferrer');
      return;
    }
    setOpeningDocId(doc.id);
    try {
      const res = await fetch(`/api/kb/documents/${encodeURIComponent(doc.id)}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        mode?: 'url' | 'preview_url' | 'system' | 'reveal';
        url?: string;
        fileName?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(
          data.error || (action === 'reveal' ? '打开所在目录失败' : '打开源文件失败')
        );
      }
      if ((data.mode === 'url' || data.mode === 'preview_url') && data.url) {
        window.open(data.url, '_blank', 'noopener,noreferrer');
      } else if (data.mode === 'reveal') {
        showToast(`已在文件管理器中定位「${data.fileName || doc.title || doc.file_name}」`);
      } else {
        showToast(`已用系统默认应用打开「${data.fileName || doc.title || doc.file_name}」`);
      }
    } catch (err) {
      setBannerError(
        err instanceof Error
          ? err.message
          : action === 'reveal'
          ? '打开所在目录失败'
          : '打开源文件失败'
      );
    } finally {
      setOpeningDocId(null);
    }
  };

  const openChunksDrawer = async (doc: EnrichedKnowledge, page = 1) => {
    setChunkDoc(doc);
    setChunksPage(page);
    setEditingChunkId(null);
    setLoadingChunks(true);
    try {
      const res = await fetch(
        `/api/kb/documents/${encodeURIComponent(doc.id)}/chunks?page=${page}&pageSize=20`
      );
      const data = (await res.json()) as {
        data?: WeKnoraChunk[];
        total?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '读取段落失败');
      setChunks(data.data || []);
      setChunksTotal(data.total ?? 0);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '读取段落失败');
    } finally {
      setLoadingChunks(false);
    }
  };

  const handleSaveChunk = async (chunkId: string) => {
    if (!chunkDoc) return;
    setSavingChunk(true);
    try {
      const res = await fetch(`/api/kb/documents/${encodeURIComponent(chunkDoc.id)}/chunks`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkId, content: editingChunkContent }),
      });
      if (!res.ok) throw new Error('保存段落失败');
      setChunks((prev) =>
        prev.map((c) => (c.id === chunkId ? { ...c, content: editingChunkContent } : c))
      );
      setEditingChunkId(null);
      showToast('段落内容已更新');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '保存段落失败');
    } finally {
      setSavingChunk(false);
    }
  };

  const handleRunSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setBannerError(null);
    setAskAnswer(null);
    setAskSources([]);
    setHighlightedRef(null);
    try {
      const res = await fetch('/api/kb/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: searchQuery.trim(),
          kbIds: searchKbIds,
          matchCount,
          disableVectorMatch: keywordOnly,
        }),
      });
      const data = (await res.json()) as {
        results?: Array<WeKnoraSearchResult & { knowledge_base_name?: string }>;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '搜索失败');
      setSearchResults(data.results || []);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '搜索失败');
    } finally {
      setSearching(false);
    }
  };

  const handleRunAsk = async () => {
    if (!searchQuery.trim()) return;
    setAsking(true);
    setBannerError(null);
    setHighlightedRef(null);
    try {
      const res = await fetch('/api/kb/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: searchQuery.trim(),
          kbIds: searchKbIds,
          matchCount: Math.min(8, matchCount),
        }),
      });
      const data = (await res.json()) as {
        answer?: string;
        sources?: AskSource[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'AI 问答失败');
      setAskAnswer(data.answer || '');
      setAskSources(data.sources || []);
      setSearchResults(data.sources || []);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'AI 问答失败');
    } finally {
      setAsking(false);
    }
  };

  const handleSaveAnswerToNote = async () => {
    if (!askAnswer) return;
    setConvertingAction('note');
    try {
      const sourceLines = askSources
        .map(
          (s) =>
            `- [${s.refIndex}] 《${s.knowledge_title || s.knowledge_id}》(${
              s.knowledge_base_name || '知识库'
            } #${s.chunk_index})`
        )
        .join('\n');
      const content = `# ${searchQuery.trim()}\n\n${askAnswer}\n\n## 参考出处\n${sourceLines}`;
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `知识摘录：${searchQuery.trim().slice(0, 32)}`,
          content,
        }),
      });
      if (!res.ok) throw new Error('保存笔记失败');
      showToast('已保存至「笔记」');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '存为笔记失败');
    } finally {
      setConvertingAction(null);
    }
  };

  const handleExtractAnswerToTasks = async () => {
    if (!askAnswer) return;
    setConvertingAction('todo');
    try {
      const now = new Date();
      const todayIso = toDateInputValue(now);
      const todayLabel = formatTaskGroupDate(now);
      let items: Array<{ text: string; date?: string; tag_text?: string }> = [];
      try {
        const aiRes = await fetch('/api/ai/extract-tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawText: `问题：${searchQuery}\n\n结论：\n${askAnswer}`,
            todayDate: todayIso,
          }),
        });
        if (aiRes.ok) {
          const aiData = (await aiRes.json()) as {
            tasks?: Array<{
              text?: string;
              dateLabel?: string;
              dateValue?: string;
              tag_text?: string;
            }>;
          };
          if (Array.isArray(aiData.tasks)) {
            items = aiData.tasks
              .filter((t) => t.text && t.text.trim())
              .map((t) => ({
                text: t.text!.trim(),
                date: t.dateLabel || t.dateValue || todayLabel,
                tag_text: t.tag_text,
              }));
          }
        }
      } catch {}

      if (items.length === 0) {
        items = [{ text: `跟进知识库结论：${searchQuery.trim().slice(0, 60)}`, date: todayLabel }];
      }

      let createdCount = 0;
      for (const item of items.slice(0, 8)) {
        const res = await fetch('/api/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: item.text,
            date: item.date || todayLabel,
            tag_text: item.tag_text || '知识库',
            notes: askAnswer.slice(0, 500),
          }),
        });
        if (res.ok) {
          createdCount += 1;
        }
      }
      if (createdCount === 0) {
        throw new Error('生成待办失败，请稍后重试');
      }
      notifyTasksChanged();
      showToast(`已生成 ${createdCount} 条待办至「我的任务」`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '提取待办失败');
    } finally {
      setConvertingAction(null);
    }
  };

  const toggleSearchKb = (kbId: string) => {
    setSearchKbIds((prev) =>
      prev.includes(kbId) ? prev.filter((id) => id !== kbId) : [...prev, kbId]
    );
  };

  // 文档区全局拖拽上传
  const handleDocsDragEnter = (e: React.DragEvent) => {
    if (!activeKbId || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };
  const handleDocsDragOver = (e: React.DragEvent) => {
    if (!activeKbId || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
  };
  const handleDocsDragLeave = (e: React.DragEvent) => {
    if (!activeKbId || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };
  const handleDocsDrop = (e: React.DragEvent) => {
    if (!activeKbId) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    if (e.dataTransfer.files?.length) {
      void uploadFiles(e.dataTransfer.files);
    }
  };

  const totalDocsPages = Math.max(1, Math.ceil(docsTotal / DOCS_PAGE_SIZE));
  const hasAnyActiveFilter =
    Boolean(debouncedDocKeyword) ||
    Boolean(selectedTagId) ||
    Boolean(docFilters.fileType) ||
    Boolean(docFilters.parseStatus) ||
    Boolean(docFilters.source);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--surface-canvas)]">
      {/* 隐藏文件选择器（全局复用） */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.md,.markdown,.txt,.html,.htm,.csv,.json"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void uploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* 全局错误与提示条 */}
      {bannerError && (
        <div className="mx-7 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-[12.5px] text-red-700">
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="line-clamp-2 break-all">{bannerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            className="shrink-0 text-red-400 hover:text-red-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {toastMsg && (
        <div className="pointer-events-none fixed bottom-6 right-6 z-50 animate-apple-toast">
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200/80 bg-[var(--surface-elevated)] px-3.5 py-2.5 text-[12.5px] font-medium text-emerald-700 shadow-lg">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{toastMsg}</span>
          </div>
        </div>
      )}

      {/* 知识库服务未就绪引导 */}
      {!loadingBases && !engineStatus?.healthy ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="apple-card max-w-lg space-y-4 p-7 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-700">
              <Cpu className="h-6 w-6" />
            </div>
            <h2 className="text-[16px] font-semibold text-gray-900">
              {engineStatus?.mode === 'external'
                ? '尚未连接到外部知识库服务'
                : engineStatus?.binaryFound
                ? '本地知识库服务未启动'
                : '知识库服务暂不可用'}
            </h2>
            <p className="text-[12.5px] leading-6 text-gray-500">
              {engineStatus?.mode === 'external'
                ? '请前往「设置 → AI 模型」检查外部知识库服务地址与密钥，或切回本地服务模式。'
                : engineStatus?.binaryFound
                ? '点击下方按钮即可启动本地知识库服务。'
                : '当前未检测到内置知识库组件，请重新安装应用，或前往「设置 → AI 模型」连接外部知识库服务。'}
            </p>
            <div className="flex items-center justify-center gap-2.5 pt-1">
              {engineStatus?.binaryFound && (
                <button
                  type="button"
                  disabled={startingEngine}
                  onClick={() => void loadBasesAndStatus(true)}
                  className="apple-btn-primary px-4 py-2 text-[12.5px]"
                >
                  {startingEngine ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  启动知识库服务
                </button>
              )}
              <button
                type="button"
                onClick={() => openSettingsModal('models')}
                className="apple-btn-secondary px-4 py-2 text-[12.5px] cursor-pointer"
              >
                <Settings className="h-3.5 w-3.5" />
                前往 AI 模型设置
              </button>
            </div>
          </div>
        </div>
      ) : workspaceView === 'list' ? (
        /* ================= Level 1：WeKnora 知识库卡片网格 ================= */
        <KnowledgeBaseListView
          bases={bases}
          loading={loadingBases}
          startingEngine={startingEngine}
          engineStatus={engineStatus}
          pinnedIds={pinnedKbIds}
          onTogglePin={handleTogglePinKb}
          onSelectKb={enterKbDetail}
          onCreateKb={() => setShowCreateModal(true)}
          onEditKb={openEditKbModal}
          onDeleteKb={(kb) => setDeleteKbTarget(kb)}
          onOpenSearch={() => openSearchWorkspace('list')}
          onReorderKbs={(s, t) => void handleReorderKbs(s, t)}
        />
      ) : workspaceView === 'search' ? (
        /* ================= 全局跨库搜索与 AI 引用问答 ================= */
        <div className="flex flex-1 flex-col overflow-hidden">
          <header
            data-tauri-drag-region
            className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-7 py-4"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setWorkspaceView('list')}
                className="rounded-lg px-1.5 py-1 text-[17px] font-semibold tracking-[-0.02em] text-gray-500 transition-colors hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                知识库
              </button>
              {searchReturnView === 'detail' && activeKb && (
                <>
                  <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
                  <button
                    type="button"
                    onClick={() => setWorkspaceView('detail')}
                    className="max-w-[200px] truncate rounded-lg px-1.5 py-1 text-[17px] font-semibold tracking-[-0.02em] text-gray-500 transition-colors hover:bg-[var(--surface-subtle)] hover:text-gray-900"
                  >
                    {activeKb.name}
                  </button>
                </>
              )}
              <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
              <span className="inline-flex items-center gap-1.5 px-1.5 text-[17px] font-semibold tracking-[-0.02em] text-gray-900">
                <Search className="h-4 w-4 text-gray-600" />
                资料搜索与问答
              </span>
            </div>

            <button
              type="button"
              onClick={() => setWorkspaceView(searchReturnView === 'detail' && activeKb ? 'detail' : 'list')}
              className="apple-btn-secondary h-8 px-3 text-[12px]"
            >
              返回{searchReturnView === 'detail' && activeKb ? `「${activeKb.name}」` : '知识库列表'}
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-7 py-5">
            <div className="mx-auto max-w-4xl space-y-4">
              <div className="apple-card space-y-3.5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11.5px] font-medium text-gray-500">搜索范围：</span>
                    {bases.map((kb) => {
                      const checked = searchKbIds.includes(kb.id);
                      return (
                        <button
                          key={kb.id}
                          type="button"
                          onClick={() => toggleSearchKb(kb.id)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                            checked
                              ? 'border-gray-900 bg-gray-900 text-white'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          {kb.mcp_access === 'private' && <Lock className="h-3 w-3 opacity-70" />}
                          {kb.name}
                        </button>
                      );
                    })}
                  </div>
                  {bases.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSearchKbIds(
                          searchKbIds.length === bases.length
                            ? activeKbId
                              ? [activeKbId]
                              : []
                            : bases.map((b) => b.id)
                        )
                      }
                      className="text-[11.5px] text-gray-500 hover:text-gray-900"
                    >
                      {searchKbIds.length === bases.length ? '仅搜当前库' : '全选全部知识库'}
                    </button>
                  )}
                </div>

                <form onSubmit={handleRunSearch} className="space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      autoFocus
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="输入关键词或想问的问题，从知识库中查找内容..."
                      className="apple-input h-10 flex-1 text-[13px]"
                    />
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="submit"
                        disabled={searching || asking || !searchQuery.trim()}
                        className="apple-btn-secondary h-10 px-4 text-[12.5px]"
                      >
                        {searching ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Search className="h-3.5 w-3.5" />
                        )}
                        仅搜原文
                      </button>
                      <button
                        type="button"
                        disabled={asking || searching || !searchQuery.trim()}
                        onClick={() => void handleRunAsk()}
                        className="apple-btn-primary h-10 px-4 text-[12.5px]"
                      >
                        {asking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        AI 回答
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-gray-500">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={keywordOnly}
                        onChange={(e) => setKeywordOnly(e.target.checked)}
                        className="h-3.5 w-3.5 accent-gray-900"
                      />
                      仅按字面关键词搜索
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <span>返回条数：</span>
                      <select
                        value={matchCount}
                        onChange={(e) => setMatchCount(Number(e.target.value))}
                        className="apple-input h-7 w-16 py-0 text-[11.5px]"
                      >
                        {[4, 6, 8, 12, 16].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span className="text-gray-400">
                      「仅搜原文」直接查找资料段落，不消耗对话模型额度
                    </span>
                  </div>
                </form>
              </div>

              {askAnswer !== null && (
                <div className="apple-card space-y-4 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-900">
                      <Sparkles className="h-4 w-4 text-indigo-500" />
                      AI 总结回答
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={convertingAction !== null}
                        onClick={() => void handleExtractAnswerToTasks()}
                        className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                      >
                        {convertingAction === 'todo' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ListTodo className="h-3.5 w-3.5" />
                        )}
                        提取为待办
                      </button>
                      <button
                        type="button"
                        disabled={convertingAction !== null}
                        onClick={() => void handleSaveAnswerToNote()}
                        className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                      >
                        {convertingAction === 'note' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <NotebookPen className="h-3.5 w-3.5" />
                        )}
                        存为笔记
                      </button>
                    </div>
                  </div>

                  <div className="prose prose-sm max-w-none text-gray-800">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{askAnswer}</ReactMarkdown>
                  </div>

                  {askSources.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[11px] text-gray-400">参考出处：</span>
                      {askSources.map((s) => (
                        <button
                          key={s.refIndex}
                          type="button"
                          onClick={() =>
                            setHighlightedRef(highlightedRef === s.refIndex ? null : s.refIndex)
                          }
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            highlightedRef === s.refIndex
                              ? 'border-gray-900 bg-gray-900 text-white'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          [{s.refIndex}] {s.knowledge_title || s.knowledge_id}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2.5">
                <div className="text-[12px] text-gray-500">
                  匹配到的资料段落（共 {searchResults.length} 条）
                </div>

                {searchResults.length === 0 ? (
                  <div className="apple-card py-12 text-center text-[12.5px] text-gray-400">
                    输入关键词或问题后，点「仅搜原文」查找相关段落，或点「AI 回答」生成带出处的总结
                  </div>
                ) : (
                  searchResults.map((hit, idx) => {
                    const refNum = idx + 1;
                    const isHighlighted = highlightedRef === refNum;
                    const scorePct = Math.min(100, Math.max(0, Math.round((hit.score ?? 0) * 100)));
                    return (
                      <div
                        key={`${hit.id}-${idx}`}
                        className={`apple-card space-y-2 p-4 transition-all ${
                          isHighlighted ? 'ring-2 ring-gray-900' : ''
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="rounded-md bg-gray-900 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                              [{refNum}]
                            </span>
                            <span className="truncate text-[13px] font-semibold text-gray-900">
                              {hit.knowledge_title || hit.knowledge_filename || hit.knowledge_id}
                            </span>
                            {hit.knowledge_base_name && (
                              <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] text-gray-500">
                                {hit.knowledge_base_name}
                              </span>
                            )}
                            <span className="font-mono text-[11px] text-gray-400">
                              第 {hit.chunk_index + 1} 段
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2" title="与搜索词的相关度">
                            <span className="text-[11px] text-gray-400">相关度</span>
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                              <div
                                className="h-full rounded-full bg-emerald-500"
                                style={{ width: `${scorePct}%` }}
                              />
                            </div>
                            <span className="font-mono text-[11.5px] font-semibold tabular-nums text-gray-700">
                              {scorePct}%
                            </span>
                          </div>
                        </div>
                        <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-gray-700">
                          {hit.content}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      ) : activeKb ? (
        /* ================= Level 2：WeKnora 知识库详情工作区 ================= */
        <div className="flex flex-1 flex-col overflow-hidden">
          <KnowledgeDetailHeader
            kb={activeKb}
            bases={bases}
            activeTab={detailTab}
            onBackToList={() => {
              setWorkspaceView('list');
              setChunkDoc(null);
            }}
            onSwitchKb={enterKbDetail}
            onChangeTab={(tab) => {
              setDetailTab(tab);
              if (tab !== 'documents') setChunkDoc(null);
            }}
            onOpenSearch={() => openSearchWorkspace('detail', activeKb.id)}
            onOpenSettings={() => openEditKbModal(activeKb)}
            onCreateKb={() => setShowCreateModal(true)}
            onDeleteKb={() => setDeleteKbTarget(activeKb)}
          />

          {/* 未配置 Embedding 提醒 */}
          {engineStatus && !engineStatus.embeddingConfigured && (
            <div className="mx-7 mb-2 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50 px-3.5 py-2 text-[12px] text-amber-800">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>尚未配置语义搜索模型，导入文档后暂无法使用语义搜索。</span>
              </div>
              <button
                type="button"
                onClick={() => openSettingsModal('models')}
                className="shrink-0 font-semibold underline hover:text-amber-950 cursor-pointer"
              >
                去配置 →
              </button>
            </div>
          )}

          {detailTab === 'documents' ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* 主文档列（支持全局文件拖拽上传） */}
              <div
                className="relative flex min-w-0 flex-1 flex-col overflow-hidden px-7 pt-1"
                onDragEnter={handleDocsDragEnter}
                onDragOver={handleDocsDragOver}
                onDragLeave={handleDocsDragLeave}
                onDrop={handleDocsDrop}
              >
                {/* 全局拖拽上传覆盖层 */}
                {dragOver && (
                  <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-gray-900/15 backdrop-blur-[1px]">
                    <div className="rounded-2xl border-2 border-dashed border-gray-900 bg-[var(--surface-elevated)] px-8 py-6 text-center shadow-xl">
                      <FileUp className="mx-auto mb-2 h-7 w-7 text-gray-900" />
                      <div className="text-[14px] font-semibold text-gray-900">
                        松开鼠标即可上传至「{activeKb.name}」
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-gray-400">
                        支持 PDF、Word、Excel、PPT、Markdown、TXT、HTML、CSV、JSON
                      </div>
                    </div>
                  </div>
                )}

                {/* WeKnora 风格单行文档筛选与操作工具栏 */}
                <DocumentToolbar
                  kbName={activeKb.name}
                  docsTotal={docsTotal}
                  visibleCount={displayedDocs.length}
                  docKeyword={docKeyword}
                  onDocKeywordChange={setDocKeyword}
                  tags={tags}
                  selectedTagId={selectedTagId}
                  onSelectTagId={(id) => {
                    setSelectedTagId(id);
                    setDocsPage(1);
                  }}
                  onCreateTag={handleCreateTagByName}
                  filters={docFilters}
                  onChangeFilters={setDocFilters}
                  sortBy={docSortBy}
                  onChangeSortBy={setDocSortBy}
                  viewMode={docViewMode}
                  onChangeViewMode={handleChangeDocViewMode}
                  batchMode={batchMode}
                  onToggleBatchMode={() => {
                    setBatchMode((v) => {
                      if (v) setSelectedDocIds([]);
                      return !v;
                    });
                  }}
                  hasDocs={displayedDocs.length > 0}
                  failedDocsCount={failedDocsCount}
                  retryingFailed={retryingFailed}
                  onReparseAllFailed={() => void handleReparseAllFailed()}
                  loadingDocs={loadingDocs}
                  uploading={uploading}
                  onRefresh={() => {
                    void loadDocumentsAndTags(activeKb.id);
                    void loadBasesAndStatus(false, { silent: true });
                  }}
                  onTriggerUploadFile={() => fileInputRef.current?.click()}
                  onOpenUrlModal={() => {
                    setIntakeUrl('');
                    setIntakeTitle('');
                    setIntakeTagId(selectedTagId);
                    setShowUrlModal(true);
                  }}
                  onOpenTextModal={() => {
                    setIntakeTitle('');
                    setIntakeText('');
                    setIntakeTagId(selectedTagId);
                    setShowTextModal(true);
                  }}
                />

                {/* 文档滚动区：骨架屏 / 空状态 / 列表视图 / 卡片视图 */}
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {loadingDocs && docs.length === 0 ? (
                    docViewMode === 'list' ? (
                      <div className="space-y-2 pt-4">
                        {Array.from({ length: 7 }).map((_, i) => (
                          <div
                            key={i}
                            className="flex h-15 animate-pulse items-center gap-3 rounded-xl bg-[var(--surface-subtle)]/50 px-4"
                          >
                            <div className="h-9 w-8 rounded bg-[var(--surface-subtle)]" />
                            <div className="flex-1 space-y-1.5">
                              <div className="h-3.5 w-2/5 rounded bg-[var(--surface-subtle)]" />
                              <div className="h-2.5 w-1/4 rounded bg-[var(--surface-subtle)]" />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))] gap-2.5 pt-3">
                        {Array.from({ length: 8 }).map((_, i) => (
                          <div
                            key={i}
                            className="h-[126px] animate-pulse rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/40 p-3"
                          />
                        ))}
                      </div>
                    )
                  ) : displayedDocs.length === 0 ? (
                    hasAnyActiveFilter ? (
                      <div className="flex min-h-[280px] flex-col items-center justify-center text-center text-[13px] text-gray-400">
                        <Search className="mb-2 h-6 w-6 opacity-40" />
                        <div>没有符合当前筛选条件的文档</div>
                        <button
                          type="button"
                          onClick={() => {
                            setDocKeyword('');
                            setSelectedTagId('');
                            setDocFilters({ fileType: '', parseStatus: '', source: '' });
                          }}
                          className="apple-btn-secondary mt-3 h-8 px-3 text-[12px]"
                        >
                          清空全部筛选
                        </button>
                      </div>
                    ) : (
                      /* WeKnora 风格简洁空状态上传区 */
                      <div className="flex min-h-[340px] flex-col items-center justify-center py-10">
                        <div
                          onClick={() => fileInputRef.current?.click()}
                          className="flex w-full max-w-lg cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-control)] bg-[var(--surface-subtle)]/35 px-8 py-10 text-center transition-colors hover:border-gray-400 hover:bg-[var(--surface-subtle)]/70"
                        >
                          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-elevated)] text-gray-700 shadow-xs">
                            {uploading ? (
                              <Loader2 className="h-6 w-6 animate-spin" />
                            ) : (
                              <FileUp className="h-6 w-6" />
                            )}
                          </div>
                          <div className="text-[14.5px] font-semibold text-gray-900">
                            {uploading ? '正在上传并解析文档...' : '拖拽文件到此处，或点击上传文档'}
                          </div>
                          <p className="mt-1 text-[12px] text-gray-500">
                            支持 PDF、Word、Excel、PPT、Markdown、TXT、HTML、CSV、JSON
                          </p>
                          <div
                            className="mt-5 flex flex-wrap items-center justify-center gap-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={uploading}
                              onClick={() => fileInputRef.current?.click()}
                              className="apple-btn-primary h-8.5 px-3.5 text-[12px]"
                            >
                              <FilePlus2 className="h-3.5 w-3.5" />
                              上传本地文档
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIntakeUrl('');
                                setIntakeTitle('');
                                setIntakeTagId('');
                                setShowUrlModal(true);
                              }}
                              className="apple-btn-secondary h-8.5 px-3 text-[12px]"
                            >
                              <Globe className="h-3.5 w-3.5" />
                              导入网页链接
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIntakeTitle('');
                                setIntakeText('');
                                setIntakeTagId('');
                                setShowTextModal(true);
                              }}
                              className="apple-btn-secondary h-8.5 px-3 text-[12px]"
                            >
                              <PenLine className="h-3.5 w-3.5" />
                              新建文本文档
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  ) : docViewMode === 'list' ? (
                    <DocumentListView
                      docs={displayedDocs}
                      tags={tags}
                      selectedDocIds={selectedDocIds}
                      activeChunkDocId={chunkDoc?.id ?? null}
                      openDocMenuId={openDocMenuId}
                      openingDocId={openingDocId}
                      expandedErrorDocId={expandedErrorDocId}
                      canMove={movableTargetBases.length > 0}
                      onToggleSelectDoc={toggleSelectDoc}
                      onToggleSelectAll={handleToggleSelectAllVisible}
                      onOpenPreview={(doc) => void openPreviewModal(doc)}
                      onOpenChunks={(doc) => void openChunksDrawer(doc, 1)}
                      onOpenSourceFile={(doc, action) => void handleOpenSourceFile(doc, action)}
                      onAssignTag={(docId, tagId) => void handleAssignDocTag(docId, tagId)}
                      onCreateTag={handleCreateTagByName}
                      onDeleteTag={handleDeleteTag}
                      onMoveDoc={(doc) => openMoveDocModal([doc])}
                      onReparseDoc={(docId) => void handleReparseDoc(docId)}
                      onDeleteDoc={(doc) => setDeleteDocTarget(doc)}
                      onSetOpenDocMenuId={setOpenDocMenuId}
                      onSetExpandedErrorDocId={setExpandedErrorDocId}
                      onCopyText={(txt, hint) => void copyText(txt, hint)}
                    />
                  ) : (
                    <DocumentCardView
                      docs={displayedDocs}
                      tags={tags}
                      selectedDocIds={selectedDocIds}
                      batchMode={batchMode}
                      activeChunkDocId={chunkDoc?.id ?? null}
                      openDocMenuId={openDocMenuId}
                      openingDocId={openingDocId}
                      canMove={movableTargetBases.length > 0}
                      onToggleSelectDoc={toggleSelectDoc}
                      onOpenPreview={(doc) => void openPreviewModal(doc)}
                      onOpenChunks={(doc) => void openChunksDrawer(doc, 1)}
                      onOpenSourceFile={(doc, action) => void handleOpenSourceFile(doc, action)}
                      onAssignTag={(docId, tagId) => void handleAssignDocTag(docId, tagId)}
                      onCreateTag={handleCreateTagByName}
                      onDeleteTag={handleDeleteTag}
                      onMoveDoc={(doc) => openMoveDocModal([doc])}
                      onReparseDoc={(docId) => void handleReparseDoc(docId)}
                      onDeleteDoc={(doc) => setDeleteDocTarget(doc)}
                      onSetOpenDocMenuId={setOpenDocMenuId}
                    />
                  )}

                  {/* 分页栏 */}
                  {docsTotal > DOCS_PAGE_SIZE && (
                    <div className="mb-16 flex items-center justify-between border-t border-[var(--border-hairline)] py-3 text-[12px] text-gray-500">
                      <span>
                        共 {docsTotal} 篇文档 · 第 {docsPage} / {totalDocsPages} 页
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={docsPage <= 1}
                          onClick={() => setDocsPage((p) => Math.max(1, p - 1))}
                          className="apple-btn-secondary h-7.5 px-2.5 text-[12px] disabled:opacity-40"
                        >
                          上一页
                        </button>
                        <button
                          type="button"
                          disabled={docsPage >= totalDocsPages}
                          onClick={() => setDocsPage((p) => Math.min(totalDocsPages, p + 1))}
                          className="apple-btn-secondary h-7.5 px-2.5 text-[12px] disabled:opacity-40"
                        >
                          下一页
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* WeKnora 风格底部悬浮批量操作栏 */}
                <DocumentBatchBar
                  visible={batchMode}
                  count={selectedDocIds.length}
                  busy={batchBusy}
                  tags={tags}
                  canMove={movableTargetBases.length > 0}
                  onSelectAllLoaded={() => setSelectedDocIds(displayedDocs.map((d) => d.id))}
                  onClearSelection={() => {
                    setSelectedDocIds([]);
                    setBatchMode(false);
                  }}
                  onBatchTag={(tagId) => void handleBatchAssignTag(tagId)}
                  onBatchMove={() => {
                    const picked = docs.filter((d) => selectedDocIds.includes(d.id));
                    openMoveDocModal(picked);
                  }}
                  onBatchDelete={() => setConfirmBatchDelete(true)}
                />
              </div>

              {/* 右侧可拖拽调宽分块抽屉 (WeKnora DocContent 侧栏) */}
              {chunkDoc && (
                <aside
                  style={{ width: chunkDrawerPane.width }}
                  className="relative flex shrink-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-elevated)]"
                >
                  <div
                    onPointerDown={chunkDrawerPane.handlePointerDown}
                    onDoubleClick={chunkDrawerPane.resetWidth}
                    title="拖拽调整侧栏宽度，双击恢复默认"
                    className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize transition-colors hover:bg-indigo-500/20"
                  />
                  <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-semibold text-gray-900">
                        {chunkDoc.title || chunkDoc.file_name}
                      </div>
                      <div className="text-[11px] text-gray-400">
                        共 {chunksTotal} 个提取段落（支持直接编辑）
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setChunkDoc(null)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
                    {loadingChunks ? (
                      <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-gray-400">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        加载段落...
                      </div>
                    ) : chunks.length === 0 ? (
                      <div className="py-10 text-center text-[12px] text-gray-400">
                        暂无提取段落（文档可能仍在解析中或解析失败）
                      </div>
                    ) : (
                      chunks.map((c) => {
                        const isEditing = editingChunkId === c.id;
                        return (
                          <div
                            key={c.id}
                            className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3"
                          >
                            <div className="flex items-center justify-between text-[11px] text-gray-400">
                              <span className="font-mono font-semibold text-gray-600">
                                第 {c.chunk_index + 1} 段
                              </span>
                              {!isEditing && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingChunkId(c.id);
                                    setEditingChunkContent(c.content);
                                  }}
                                  className="inline-flex items-center gap-1 text-gray-500 hover:text-gray-900"
                                >
                                  <Edit3 className="h-3 w-3" />
                                  编辑
                                </button>
                              )}
                            </div>
                            {isEditing ? (
                              <div className="space-y-2">
                                <textarea
                                  rows={5}
                                  value={editingChunkContent}
                                  onChange={(e) => setEditingChunkContent(e.target.value)}
                                  className="apple-input text-[12px] leading-relaxed"
                                />
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingChunkId(null)}
                                    className="apple-btn-secondary h-7 px-2.5 text-[11.5px]"
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingChunk}
                                    onClick={() => void handleSaveChunk(c.id)}
                                    className="apple-btn-primary h-7 px-2.5 text-[11.5px]"
                                  >
                                    {savingChunk ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Check className="h-3 w-3" />
                                    )}
                                    保存
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-gray-700">
                                {c.content}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {chunksTotal > 20 && (
                    <div className="flex items-center justify-between border-t border-[var(--border-hairline)] px-4 py-2.5 text-[11.5px]">
                      <button
                        type="button"
                        disabled={chunksPage <= 1}
                        onClick={() => void openChunksDrawer(chunkDoc, chunksPage - 1)}
                        className="apple-btn-secondary h-7 px-2.5 text-[11.5px] disabled:opacity-40"
                      >
                        上一页
                      </button>
                      <span className="tabular-nums text-gray-500">
                        第 {chunksPage} / {Math.ceil(chunksTotal / 20)} 页
                      </span>
                      <button
                        type="button"
                        disabled={chunksPage * 20 >= chunksTotal}
                        onClick={() => void openChunksDrawer(chunkDoc, chunksPage + 1)}
                        className="apple-btn-secondary h-7 px-2.5 text-[11.5px] disabled:opacity-40"
                      >
                        下一页
                      </button>
                    </div>
                  )}
                </aside>
              )}
            </div>
          ) : (
            /* Wiki 或 知识图谱视图（通过 WeKnora 面包屑分段 Tab 直接切换） */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-[var(--border-hairline)]">
              <WikiWorkspacePanel
                kb={activeKb}
                chatConfigured={Boolean(engineStatus?.chatConfigured)}
                preferredView={detailTab === 'graph' ? 'graph' : 'wiki'}
                onToast={showToast}
                onError={(msg) => setBannerError(msg)}
                onKbUpdated={() => void loadBasesAndStatus(false, { silent: true })}
              />
            </div>
          )}
        </div>
      ) : null}

      {/* ================= 弹窗集合 ================= */}

      {/* 导入网页 URL 弹窗 */}
      {showUrlModal && activeKb && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !uploading && setShowUrlModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet w-full max-w-md max-h-[90vh] overflow-y-auto space-y-4 p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">导入网页链接</h3>
              <button
                type="button"
                disabled={uploading}
                onClick={() => setShowUrlModal(false)}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => void handleIngestUrlOrText('url', e)}
              className="space-y-3.5"
            >
              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">
                  网页链接
                </label>
                <input
                  type="url"
                  required
                  autoFocus
                  value={intakeUrl}
                  onChange={(e) => setIntakeUrl(e.target.value)}
                  placeholder="https://..."
                  className="apple-input h-9.5 text-[13px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">
                  自定义标题（可选）
                </label>
                <input
                  type="text"
                  value={intakeTitle}
                  onChange={(e) => setIntakeTitle(e.target.value)}
                  placeholder="留空则自动读取网页标题"
                  className="apple-input h-9 text-[12.5px]"
                />
              </div>
              {tags.length > 0 && (
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-gray-600">
                    标签（可选）
                  </label>
                  <select
                    value={intakeTagId}
                    onChange={(e) => setIntakeTagId(e.target.value)}
                    className="apple-input h-9 py-0 text-[12.5px]"
                  >
                    <option value="">不设置标签</option>
                    {tags.map((t) => (
                      <option key={t.id} value={t.id}>
                        #{t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => setShowUrlModal(false)}
                  className="apple-btn-secondary h-9 px-3.5 text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={uploading || !intakeUrl.trim()}
                  className="apple-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  导入网页
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 在线录入文本 / Markdown 弹窗 */}
      {showTextModal && activeKb && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !uploading && setShowTextModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet w-full max-w-xl max-h-[90vh] overflow-y-auto space-y-4 p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">新建文本文档</h3>
              <button
                type="button"
                disabled={uploading}
                onClick={() => setShowTextModal(false)}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => void handleIngestUrlOrText('text', e)}
              className="space-y-3.5"
            >
              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">
                  文档标题（可选）
                </label>
                <input
                  type="text"
                  autoFocus
                  value={intakeTitle}
                  onChange={(e) => setIntakeTitle(e.target.value)}
                  placeholder="留空自动提取正文首行作为标题"
                  className="apple-input h-9 text-[13px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">
                  正文内容
                </label>
                <textarea
                  rows={8}
                  required
                  value={intakeText}
                  onChange={(e) => setIntakeText(e.target.value)}
                  placeholder="粘贴或编写会议纪要、读书笔记、行业报告、项目方案..."
                  className="apple-input py-2 text-[12.5px] leading-relaxed"
                />
              </div>
              {tags.length > 0 && (
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-gray-600">
                    标签（可选）
                  </label>
                  <select
                    value={intakeTagId}
                    onChange={(e) => setIntakeTagId(e.target.value)}
                    className="apple-input h-9 py-0 text-[12.5px]"
                  >
                    <option value="">不设置标签</option>
                    {tags.map((t) => (
                      <option key={t.id} value={t.id}>
                        #{t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => setShowTextModal(false)}
                  className="apple-btn-secondary h-9 px-3.5 text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={uploading || !intakeText.trim()}
                  className="apple-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  添加文档
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 新建知识库弹窗 */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !creatingKb && setShowCreateModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet w-full max-w-md max-h-[90vh] overflow-y-auto space-y-4 p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">创建知识库</h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateKb} className="space-y-3.5">
              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">
                  知识库名称
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newKbName}
                  onChange={(e) => setNewKbName(e.target.value)}
                  placeholder="例如：项目资料、读书笔记、行业报告"
                  className="apple-input h-9 text-[13px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">简介</label>
                <textarea
                  rows={2}
                  value={newKbDesc}
                  onChange={(e) => setNewKbDesc(e.target.value)}
                  placeholder="例如：存放项目方案、会议纪要与复盘总结"
                  className="apple-input py-2 text-[12.5px]"
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-gray-900">允许 AI 检索</div>
                  <div className="text-[11px] text-gray-400">
                    关闭后仅自己可见，不会提供给已连接的外部 AI
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={newKbMcpAccess !== 'private'}
                  onClick={() =>
                    setNewKbMcpAccess((prev) => (prev === 'private' ? 'readonly' : 'private'))
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    newKbMcpAccess !== 'private' ? 'bg-gray-900' : 'bg-gray-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      newKbMcpAccess !== 'private' ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="apple-btn-secondary h-9 px-3.5 text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creatingKb || !newKbName.trim()}
                  className="apple-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {creatingKb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  创建知识库
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 编辑知识库设置弹窗 */}
      {editKbTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !savingKb && setEditKbTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet w-full max-w-md max-h-[90vh] overflow-y-auto space-y-4 p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">知识库设置</h3>
              <button
                type="button"
                onClick={() => setEditKbTarget(null)}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEditKb} className="space-y-3.5">
              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">
                  知识库名称
                </label>
                <input
                  type="text"
                  required
                  value={editKbName}
                  onChange={(e) => setEditKbName(e.target.value)}
                  className="apple-input h-9 text-[13px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-gray-600">简介</label>
                <textarea
                  rows={2}
                  value={editKbDesc}
                  onChange={(e) => setEditKbDesc(e.target.value)}
                  className="apple-input py-2 text-[12.5px]"
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-gray-900">允许 AI 检索</div>
                  <div className="text-[11px] text-gray-400">
                    关闭后仅自己可见，不会提供给已连接的外部 AI
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editKbMcpAccess !== 'private'}
                  onClick={() =>
                    setEditKbMcpAccess((prev) => (prev === 'private' ? 'readonly' : 'private'))
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    editKbMcpAccess !== 'private' ? 'bg-gray-900' : 'bg-gray-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      editKbMcpAccess !== 'private' ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-gray-600">
                    单段字数
                  </label>
                  <input
                    type="number"
                    min={128}
                    max={4096}
                    value={editKbChunkSize}
                    onChange={(e) => setEditKbChunkSize(e.target.value)}
                    onBlur={() => {
                      const n = Number.parseInt(editKbChunkSize, 10);
                      setEditKbChunkSize(
                        String(Number.isFinite(n) ? Math.max(128, Math.min(4096, n)) : 512)
                      );
                    }}
                    className="apple-input h-9 text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-gray-600">
                    段间衔接
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1024}
                    value={editKbChunkOverlap}
                    onChange={(e) => setEditKbChunkOverlap(e.target.value)}
                    onBlur={() => {
                      const n = Number.parseInt(editKbChunkOverlap, 10);
                      setEditKbChunkOverlap(
                        String(Number.isFinite(n) ? Math.max(0, Math.min(1024, n)) : 100)
                      );
                    }}
                    className="apple-input h-9 text-[12.5px]"
                  />
                </div>
              </div>
              <p className="text-[11px] text-gray-400">
                修改后对新上传或重新解析的文档生效。
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditKbTarget(null)}
                  className="apple-btn-secondary h-9 px-3.5 text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingKb || !editKbName.trim()}
                  className="apple-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {savingKb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保存设置
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 源文件预览弹窗 */}
      {previewDoc &&
        (() => {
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
              onClick={() => {
                setPreviewFullscreen(false);
                setPreviewDoc(null);
              }}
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
                  onDoubleClick={() => setPreviewFullscreen((v) => !v)}
                  className="flex shrink-0 select-none flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-hairline)] px-5 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {displayedDocs.length > 1 && currentIdx >= 0 && (
                      <div className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
                        <button
                          type="button"
                          disabled={!hasPrev}
                          onClick={() =>
                            hasPrev && void openPreviewModal(displayedDocs[currentIdx - 1], true)
                          }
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
                          onClick={() =>
                            hasNext && void openPreviewModal(displayedDocs[currentIdx + 1], true)
                          }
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
                        onClick={() => setPreviewRawMode((v) => !v)}
                        className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                      >
                        {previewRawMode ? '阅读视图' : 'Markdown 原文'}
                      </button>
                    )}
                    {(kind === 'markdown' || kind === 'text' || kind === 'url') && previewText && (
                      <button
                        type="button"
                        onClick={() => void copyText(previewText, '已复制全文内容')}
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
                          onClick={() => void handleOpenSourceFile(previewDoc, 'reveal')}
                          className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          打开目录
                        </button>
                        <button
                          type="button"
                          disabled={openingDocId === previewDoc.id}
                          onClick={() => void handleOpenSourceFile(previewDoc, 'open')}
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
                        onClick={() => void handleOpenSourceFile(previewDoc)}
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
                      onClick={() => {
                        const doc = previewDoc;
                        setPreviewFullscreen(false);
                        setPreviewDoc(null);
                        void openChunksDrawer(doc, 1);
                      }}
                      className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                    >
                      查看提取段落
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewFullscreen((v) => !v)}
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
                      onClick={() => {
                        setPreviewFullscreen(false);
                        setPreviewDoc(null);
                      }}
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
                          onClick={() => void handleOpenSourceFile(previewDoc)}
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
                          onClick={() => {
                            const doc = previewDoc;
                            setPreviewDoc(null);
                            void openChunksDrawer(doc, 1);
                          }}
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
                            onClick={() => void handleOpenSourceFile(previewDoc)}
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
        })()}

      {/* 移动文档到其他知识库弹窗 */}
      {moveDocTargets.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !movingDoc && setMoveDocTargets([])}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet w-full max-w-md max-h-[90vh] overflow-y-auto space-y-4 p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">
                {moveDocTargets.length > 1
                  ? `批量移动 ${moveDocTargets.length} 篇文档`
                  : '移动到其他知识库'}
              </h3>
              <button
                type="button"
                disabled={movingDoc}
                onClick={() => setMoveDocTargets([])}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="truncate rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[12px] text-gray-600">
              {moveDocTargets.length > 1 ? (
                <>
                  已选 <span className="font-medium text-gray-900">{moveDocTargets.length}</span>{' '}
                  篇文档（如《{moveDocTargets[0].title || moveDocTargets[0].file_name}》等）
                </>
              ) : (
                <>
                  文档：
                  <span className="font-medium text-gray-900">
                    {moveDocTargets[0].title || moveDocTargets[0].file_name}
                  </span>
                </>
              )}
            </div>

            <form onSubmit={handleConfirmMoveDoc} className="space-y-3.5">
              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                  {modalError}
                </div>
              )}
              <div className="space-y-1.5">
                <label className="block text-[12px] font-medium text-gray-600">
                  选择目标知识库
                </label>
                <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                  {movableTargetBases.map((kb) => {
                    const selected = kb.id === moveTargetKbId;
                    return (
                      <button
                        key={kb.id}
                        type="button"
                        onClick={() => setMoveTargetKbId(kb.id)}
                        className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-all ${
                          selected
                            ? 'border-gray-900 bg-gray-900 text-white'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-700 hover:border-gray-400'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 truncate text-[12.5px] font-semibold">
                            {kb.mcp_access === 'private' && (
                              <Lock className="h-3 w-3 shrink-0 opacity-70" />
                            )}
                            <span className="truncate">{kb.name}</span>
                          </div>
                          {kb.description && (
                            <div
                              className={`mt-0.5 truncate text-[11px] ${
                                selected ? 'text-white/70' : 'text-gray-400'
                              }`}
                            >
                              {kb.description}
                            </div>
                          )}
                        </div>
                        <span
                          className={`ml-2 shrink-0 text-[11px] tabular-nums ${
                            selected ? 'text-white/80' : 'text-gray-400'
                          }`}
                        >
                          {kb.knowledge_count ?? 0} 篇
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-2 pt-0.5 text-[11.5px] text-gray-500">
                <input
                  type="checkbox"
                  checked={moveReparse}
                  onChange={(e) => setMoveReparse(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-gray-900"
                />
                <span>
                  按目标知识库设置重新解析（默认直接迁移，不消耗额外模型额度）
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={movingDoc}
                  onClick={() => setMoveDocTargets([])}
                  className="apple-btn-secondary h-9 px-3.5 text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={movingDoc || !moveTargetKbId}
                  className="apple-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {movingDoc ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderInput className="h-3.5 w-3.5" />
                  )}
                  确认移动
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 批量删除文档确认框 */}
      <ConfirmDialog
        open={confirmBatchDelete}
        title={`确认删除 ${selectedDocIds.length} 篇文档`}
        description={`将永久删除已选中的 ${selectedDocIds.length} 篇文档，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleConfirmBatchDelete()}
        onCancel={() => setConfirmBatchDelete(false)}
      />

      {/* 删除知识库确认框 */}
      <ConfirmDialog
        open={Boolean(deleteKbTarget)}
        title="确认删除知识库"
        description={`将永久删除知识库「${deleteKbTarget?.name || ''}」及其全部文档，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleDeleteKb()}
        onCancel={() => setDeleteKbTarget(null)}
      />

      {/* 删除文档确认框 */}
      <ConfirmDialog
        open={Boolean(deleteDocTarget)}
        title="确认删除文档"
        description={`将永久删除文档「${
          deleteDocTarget?.title || deleteDocTarget?.file_name || ''
        }」，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleDeleteDoc()}
        onCancel={() => setDeleteDocTarget(null)}
      />
    </div>
  );
}
