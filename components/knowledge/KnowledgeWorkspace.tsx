'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Edit3,
  ExternalLink,
  FileText,
  FileUp,
  FolderInput,
  FolderOpen,
  Globe,
  GripVertical,
  Layers,
  ListTodo,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Network,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import ConfirmDialog from '@/components/ConfirmDialog';
import WikiWorkspacePanel from '@/components/knowledge/WikiWorkspacePanel';
import { useResizablePane } from '@/hooks/useResizablePane';
import type {
  EngineRuntimeStatus,
  EnrichedKnowledge,
  EnrichedKnowledgeBase,
  KbMcpAccess,
  WeKnoraChunk,
  WeKnoraSearchResult,
  WeKnoraTag,
} from '@/lib/weknora/types';

type NoteSyncStatus = {
  notesKbId: string;
  autoSync: boolean;
  totalNotes: number;
  syncedNotes: number;
  pendingNotes: number;
  lastSyncedAt: string | null;
};

type AskSource = WeKnoraSearchResult & {
  knowledge_base_name?: string;
  refIndex: number;
};

type McpAuditItem = {
  id: string;
  toolName: string;
  args: Record<string, unknown> | null;
  ok: boolean;
  error: string | null;
  durationMs: number | null;
  clientOrigin: string | null;
  createdAt: string;
};

const KB_SIDEBAR_COLLAPSED_KEY = 'focusflow-kb-sidebar-collapsed';
const DOCS_PAGE_SIZE = 30;

const MCP_ACCESS_META: Record<
  KbMcpAccess,
  { label: string; short: string; desc: string; dot: string }
> = {
  private: {
    label: '仅自己可见',
    short: '私密',
    desc: '仅本地使用，外部工具不可访问',
    dot: 'bg-gray-400',
  },
  readonly: {
    label: '外部只读',
    short: '只读',
    desc: '允许外部工具搜索和阅读内容',
    dot: 'bg-gray-500',
  },
  readwrite: {
    label: '外部可写',
    short: '可写',
    desc: '允许搜索、阅读与写入，禁止删除',
    dot: 'bg-emerald-500',
  },
};

function formatParseStatus(status?: string): { label: string; tone: string } {
  const s = (status || '').toLowerCase();
  if (s === 'completed' || s === 'success' || s === 'done') {
    return { label: '已就绪', tone: 'bg-emerald-50 text-emerald-700' };
  }
  if (s === 'failed' || s === 'error') {
    return { label: '解析失败', tone: 'bg-red-50 text-red-600' };
  }
  if (s === 'pending' || s === 'processing' || s === 'parsing' || s === 'queued') {
    return { label: '解析中', tone: 'bg-amber-50 text-amber-700' };
  }
  if (s === 'finalizing') {
    return { label: '整理中', tone: 'bg-sky-50 text-sky-700' };
  }
  if (s === 'draft') {
    return { label: '草稿（未索引）', tone: 'bg-gray-100 text-gray-500' };
  }
  if (s === 'deleting') {
    return { label: '删除中', tone: 'bg-gray-100 text-gray-500' };
  }
  if (s === 'cancelled' || s === 'canceled') {
    return { label: '已取消', tone: 'bg-gray-100 text-gray-500' };
  }
  if (s === 'unprocessed') {
    return { label: '待解析', tone: 'bg-gray-100 text-gray-500' };
  }
  return { label: '处理中', tone: 'bg-gray-100 text-gray-600' };
}

function formatDocFileType(doc: EnrichedKnowledge): string {
  const ft = (doc.file_type || doc.type || '').toLowerCase().trim();
  if (!ft) return '';
  if (ft === 'manual') return doc.source_origin === 'note_sync' ? '笔记文本' : '文本';
  if (ft === 'url') return '网页';
  if (ft === 'faq') return '问答对';
  return ft.toUpperCase();
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

function summarizeMcpArgs(args: Record<string, unknown> | null): string {
  if (!args) return '';
  const entries = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .slice(0, 3)
    .map(([k, v]) => {
      const str = typeof v === 'string' ? v : JSON.stringify(v);
      return `${k}=${str.length > 36 ? `${str.slice(0, 35)}…` : str}`;
    });
  return entries.join(' · ');
}

type DocPreviewKind = 'pdf' | 'image' | 'markdown' | 'text' | 'url' | 'office';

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

export default function KnowledgeWorkspace() {
  // Engine & bases state
  const [engineStatus, setEngineStatus] = useState<EngineRuntimeStatus | null>(null);
  const [bases, setBases] = useState<EnrichedKnowledgeBase[]>([]);
  const [activeKbId, setActiveKbId] = useState<string | null>(null);
  const [loadingBases, setLoadingBases] = useState(true);
  const [startingEngine, setStartingEngine] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Active workspace tab
  const [activeTab, setActiveTab] = useState<'docs' | 'wiki' | 'search'>('docs');

  // Resizable & collapsible panes
  const [kbSidebarCollapsed, setKbSidebarCollapsed] = useState(false);
  const kbSidebarPane = useResizablePane({
    storageKey: 'focusflow-kb-sidebar-width',
    defaultWidth: 244,
    minWidth: 200,
    maxWidth: 340,
    direction: 'right',
  });
  const chunkDrawerPane = useResizablePane({
    storageKey: 'focusflow-kb-chunk-drawer-width',
    defaultWidth: 380,
    minWidth: 310,
    maxWidth: 560,
    direction: 'left',
  });

  // Header & footer popovers
  const [showMcpMenu, setShowMcpMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showNoteSyncPopover, setShowNoteSyncPopover] = useState(false);
  const mcpMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const noteSyncPopoverRef = useRef<HTMLDivElement | null>(null);

  // Create KB modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKbName, setNewKbName] = useState('');
  const [newKbDesc, setNewKbDesc] = useState('');
  const [newKbAccess, setNewKbAccess] = useState<KbMcpAccess>('readonly');
  const [creatingKb, setCreatingKb] = useState(false);

  // Edit KB modal
  const [showEditKbModal, setShowEditKbModal] = useState(false);
  const [editKbName, setEditKbName] = useState('');
  const [editKbDesc, setEditKbDesc] = useState('');
  const [editKbAccess, setEditKbAccess] = useState<KbMcpAccess>('readonly');
  const [editKbChunkSize, setEditKbChunkSize] = useState(512);
  const [editKbChunkOverlap, setEditKbChunkOverlap] = useState(100);
  const [savingKb, setSavingKb] = useState(false);

  // Confirm dialogs (KB & document) & Move document modal (single or batch)
  const [deleteKbTarget, setDeleteKbTarget] = useState<EnrichedKnowledgeBase | null>(null);
  const [deleteDocTarget, setDeleteDocTarget] = useState<EnrichedKnowledge | null>(null);
  const [moveDocTargets, setMoveDocTargets] = useState<EnrichedKnowledge[]>([]);
  const [moveTargetKbId, setMoveTargetKbId] = useState<string>('');
  const [moveReparse, setMoveReparse] = useState(false);
  const [movingDoc, setMovingDoc] = useState(false);

  // Knowledge base drag-to-reorder
  const [draggingKbId, setDraggingKbId] = useState<string | null>(null);
  const [dragOverKbId, setDragOverKbId] = useState<string | null>(null);

  // Batch document selection mode
  const [batchMode, setBatchMode] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  // Documents & tags (with debounce & pagination)
  const [docs, setDocs] = useState<EnrichedKnowledge[]>([]);
  const [docsTotal, setDocsTotal] = useState(0);
  const [docsPage, setDocsPage] = useState(1);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docKeyword, setDocKeyword] = useState('');
  const [debouncedDocKeyword, setDebouncedDocKeyword] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string>('');
  const [tags, setTags] = useState<WeKnoraTag[]>([]);
  const [newTagName, setNewTagName] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);
  const [expandedErrorDocId, setExpandedErrorDocId] = useState<string | null>(null);
  const [openDocMenuId, setOpenDocMenuId] = useState<string | null>(null);
  const [retryingFailed, setRetryingFailed] = useState(false);

  // Collapsible Intake panel & global dropzone
  const [intakeExpanded, setIntakeExpanded] = useState(false);
  const [intakeMode, setIntakeMode] = useState<'file' | 'url' | 'text'>('file');
  const [intakeUrl, setIntakeUrl] = useState('');
  const [intakeTitle, setIntakeTitle] = useState('');
  const [intakeText, setIntakeText] = useState('');
  const [intakeTagId, setIntakeTagId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Source file preview modal & system open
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

  // MCP audit drawer
  const [showMcpDrawer, setShowMcpDrawer] = useState(false);
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpToolsCount, setMcpToolsCount] = useState(12);
  const [mcpLogs, setMcpLogs] = useState<McpAuditItem[]>([]);
  const [loadingMcpLogs, setLoadingMcpLogs] = useState(false);

  // Note sync
  const [noteSyncStatus, setNoteSyncStatus] = useState<NoteSyncStatus | null>(null);
  const [syncingNotes, setSyncingNotes] = useState(false);

  // Search & lightweight Q&A tab
  const [searchKbIds, setSearchKbIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [keywordOnly, setKeywordOnly] = useState(false);
  const [matchCount, setMatchCount] = useState(8);
  const [searching, setSearching] = useState(false);
  const [searchDurationMs, setSearchDurationMs] = useState<number | null>(null);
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

  // 初始化左侧折叠状态
  useEffect(() => {
    try {
      if (localStorage.getItem(KB_SIDEBAR_COLLAPSED_KEY) === '1') {
        setKbSidebarCollapsed(true);
      }
    } catch {}
  }, []);

  const toggleKbSidebar = () => {
    setKbSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(KB_SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  // 点击外部关闭头部下拉菜单与笔记同步浮层
  useEffect(() => {
    if (!showMcpMenu && !showMoreMenu && !showNoteSyncPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      if (showMcpMenu && mcpMenuRef.current && !mcpMenuRef.current.contains(e.target as Node)) {
        setShowMcpMenu(false);
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
      if (
        showNoteSyncPopover &&
        noteSyncPopoverRef.current &&
        !noteSyncPopoverRef.current.contains(e.target as Node)
      ) {
        setShowNoteSyncPopover(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [showMcpMenu, showMoreMenu, showNoteSyncPopover]);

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
    () => bases.filter((b) => b.id !== activeKbId && !b.is_notes_kb),
    [bases, activeKbId]
  );

  const loadNoteSyncStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/kb/notes-sync');
      if (res.ok) {
        const data = (await res.json()) as NoteSyncStatus;
        setNoteSyncStatus(data);
      }
    } catch {}
  }, []);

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
            throw new Error(startData.error || 'WeKnora 引擎启动失败');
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
        setActiveKbId((prev) => {
          if (prev && list.some((b) => b.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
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
    void loadNoteSyncStatus();
  }, [loadBasesAndStatus, loadNoteSyncStatus]);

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
    if (!activeKbId) {
      setDocs([]);
      setTags([]);
      setDocsTotal(0);
      return;
    }
    void loadDocumentsAndTags(activeKbId);
  }, [activeKbId, loadDocumentsAndTags]);

  // 有解析中/整理中/删除中的文档时自动轮询刷新状态，并在全部结束时自动更新左侧文档/段落计数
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
    if (!activeKbId || !hasProcessingDoc) return;
    const timer = setInterval(() => {
      void loadDocumentsAndTags(activeKbId, { silent: true });
      void loadBasesAndStatus(false, { silent: true });
    }, 3500);
    return () => clearInterval(timer);
  }, [activeKbId, hasProcessingDoc, loadDocumentsAndTags, loadBasesAndStatus]);

  const loadMcpLogs = useCallback(async () => {
    setLoadingMcpLogs(true);
    try {
      const res = await fetch('/api/kb/mcp-logs?limit=30');
      if (res.ok) {
        const data = (await res.json()) as {
          endpoint?: string;
          toolsCount?: number;
          logs?: McpAuditItem[];
        };
        setMcpEndpoint(data.endpoint || '');
        setMcpToolsCount(data.toolsCount ?? 12);
        setMcpLogs(data.logs || []);
      }
    } catch {}
    finally {
      setLoadingMcpLogs(false);
    }
  }, []);

  const openMcpDrawer = () => {
    setShowMcpDrawer(true);
    void loadMcpLogs();
  };

  const openEditKbModal = (kb: EnrichedKnowledgeBase) => {
    setEditKbName(kb.name);
    setEditKbDesc(kb.description || '');
    setEditKbAccess(kb.mcp_access);
    setEditKbChunkSize(kb.chunking_config?.chunk_size ?? 512);
    setEditKbChunkOverlap(kb.chunking_config?.chunk_overlap ?? 100);
    setShowMoreMenu(false);
    setShowEditKbModal(true);
  };

  const handleSaveEditKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKb || !editKbName.trim()) return;
    setSavingKb(true);
    setBannerError(null);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKb.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editKbName.trim(),
          description: editKbDesc.trim(),
          mcp_access: editKbAccess,
          chunk_size: Math.max(128, Math.min(4096, Number(editKbChunkSize) || 512)),
          chunk_overlap: Math.max(0, Math.min(1024, Number(editKbChunkOverlap) || 100)),
        }),
      });
      const data = (await res.json()) as { base?: EnrichedKnowledgeBase; error?: string };
      if (!res.ok) throw new Error(data.error || '保存知识库设置失败');
      if (data.base) {
        setBases((prev) => prev.map((b) => (b.id === data.base!.id ? data.base! : b)));
      }
      setShowEditKbModal(false);
      showToast('知识库设置已更新');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '保存知识库设置失败');
    } finally {
      setSavingKb(false);
    }
  };

  const handleCreateKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKbName.trim()) return;
    setCreatingKb(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/kb/bases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newKbName.trim(),
          description: newKbDesc.trim(),
          mcp_access: newKbAccess,
        }),
      });
      const data = (await res.json()) as { base?: EnrichedKnowledgeBase; error?: string };
      if (!res.ok) throw new Error(data.error || '创建知识库失败');
      if (data.base) {
        setBases((prev) => [data.base!, ...prev]);
        setActiveKbId(data.base.id);
        setSearchKbIds([data.base.id]);
      }
      setShowCreateModal(false);
      setNewKbName('');
      setNewKbDesc('');
      setNewKbAccess('readonly');
      showToast('知识库已创建');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setCreatingKb(false);
    }
  };

  const handleChangeMcpAccess = async (kbId: string, access: KbMcpAccess) => {
    setShowMcpMenu(false);
    setBases((prev) =>
      prev.map((b) => (b.id === kbId ? { ...b, mcp_access: access } : b))
    );
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kbId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mcp_access: access }),
      });
      if (!res.ok) throw new Error('更新 MCP 权限失败');
      showToast(`已切换为「${MCP_ACCESS_META[access].label}」`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '更新权限失败');
      void loadBasesAndStatus(false, { silent: true });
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
        }
        return next;
      });
      setChunkDoc(null);
      showToast('知识库已删除');
      void loadNoteSyncStatus();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除知识库失败');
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
        if (intakeTagId) fd.append('tagId', intakeTagId);
        const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/documents`, {
          method: 'POST',
          body: fd,
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || '上传失败');
        okCount += 1;
      } catch (err) {
        errs.push(`${file.name}: ${err instanceof Error ? err.message : '失败'}`);
      }
    }

    setUploading(false);
    if (okCount > 0) {
      showToast(`已导入 ${okCount} 个文件，引擎正在后台解析与索引`);
      setDocsPage(1);
      void loadDocumentsAndTags(activeKbId, { pageOverride: 1 });
      void loadBasesAndStatus(false, { silent: true });
    }
    if (errs.length > 0) {
      setBannerError(errs.join('；'));
    }
  };

  const handleIngestUrlOrText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKbId) return;
    setUploading(true);
    setBannerError(null);
    try {
      const payload =
        intakeMode === 'url'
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
      setIntakeExpanded(false);
      showToast(intakeMode === 'url' ? '网页已提交抓取与索引' : '文本已入库并开始索引');
      setDocsPage(1);
      void loadDocumentsAndTags(activeKbId, { pageOverride: 1 });
      void loadBasesAndStatus(false, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKbId || !newTagName.trim()) return;
    setCreatingTag(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(activeKbId)}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newTagName.trim() }),
      });
      const data = (await res.json()) as { tag?: WeKnoraTag; error?: string };
      if (!res.ok) throw new Error(data.error || '创建标签失败');
      if (data.tag) setTags((prev) => [...prev, data.tag!]);
      setNewTagName('');
      showToast('标签已创建');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '创建标签失败');
    } finally {
      setCreatingTag(false);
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
          ? `已重新提交 ${data.triggered} 篇失败文档进行解析与向量化`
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
    const valid = targets.filter((d) => d.source_origin !== 'note_sync');
    if (valid.length === 0) {
      showToast('「我的笔记」同步文档暂不支持移出到其他知识库');
      return;
    }
    const notReady = valid.filter((d) => (d.parse_status || '').toLowerCase() !== 'completed');
    if (notReady.length > 0) {
      showToast('仅「已就绪」状态的文档支持移动，请先等待解析完成或取消勾选未就绪文档');
      return;
    }
    if (valid.length > 20) {
      showToast('单次批量移动最多支持 20 篇文档');
      return;
    }
    if (movableTargetBases.length === 0) {
      showToast('请先新建另一个知识库后再移动文档');
      return;
    }
    setMoveDocTargets(valid);
    setMoveTargetKbId(movableTargetBases[0].id);
    setMoveReparse(false);
  };

  const handleConfirmMoveDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (moveDocTargets.length === 0 || !moveTargetKbId || !activeKbId) return;
    setMovingDoc(true);
    setBannerError(null);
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
        effectiveMode?: 'reuse_vectors' | 'reparse';
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '移动文档失败');

      const movedSet = new Set(moveDocTargets.map((d) => d.id));
      const targetName =
        data.targetKbName ||
        bases.find((b) => b.id === moveTargetKbId)?.name ||
        '目标知识库';
      setMoveDocTargets([]);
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
          : `已提交移动${countText}到「${targetName}」，后台正在迁移索引`
      );
      void loadDocumentsAndTags(activeKbId, { silent: true });
      void loadBasesAndStatus(false, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '移动文档失败');
    } finally {
      setMovingDoc(false);
    }
  };

  // 左侧知识库拖拽排序并持久化
  const handleDropReorderKb = async (targetKbId: string) => {
    const sourceId = draggingKbId;
    setDraggingKbId(null);
    setDragOverKbId(null);
    if (!sourceId || sourceId === targetKbId) return;

    const fromIdx = bases.findIndex((b) => b.id === sourceId);
    const toIdx = bases.findIndex((b) => b.id === targetKbId);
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

  const toggleSelectDoc = (docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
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

    // 手动文本 / 同步笔记优先直接读取 metadata.content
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

  // 预览弹窗快捷键：Esc 退出全屏或关闭，F 切换全屏，←/→ 切换上一篇/下一篇
  useEffect(() => {
    if (!previewDoc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') {
        if (previewFullscreen) {
          setPreviewFullscreen(false);
        } else {
          setPreviewDoc(null);
        }
        return;
      }
      if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setPreviewFullscreen((v) => !v);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const idx = docs.findIndex((d) => d.id === previewDoc.id);
        if (idx < 0) return;
        const nextIdx = e.key === 'ArrowLeft' ? idx - 1 : idx + 1;
        if (nextIdx >= 0 && nextIdx < docs.length) {
          e.preventDefault();
          void openPreviewModal(docs[nextIdx], true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewDoc, previewFullscreen, docs, openPreviewModal]);

  // 点击空白处关闭文档行操作菜单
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
        throw new Error(data.error || (action === 'reveal' ? '打开所在目录失败' : '打开源文件失败'));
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
      if (!res.ok) throw new Error(data.error || '读取分块失败');
      setChunks(data.data || []);
      setChunksTotal(data.total ?? 0);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '读取分块失败');
    } finally {
      setLoadingChunks(false);
    }
  };

  const handleSaveChunk = async (chunkId: string) => {
    if (!chunkDoc) return;
    setSavingChunk(true);
    try {
      const res = await fetch(
        `/api/kb/documents/${encodeURIComponent(chunkDoc.id)}/chunks`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkId, content: editingChunkContent }),
        }
      );
      if (!res.ok) throw new Error('保存分块失败');
      setChunks((prev) =>
        prev.map((c) => (c.id === chunkId ? { ...c, content: editingChunkContent } : c))
      );
      setEditingChunkId(null);
      showToast('分块内容已更新并重建索引');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '保存分块失败');
    } finally {
      setSavingChunk(false);
    }
  };

  const handleSyncNotes = async () => {
    setSyncingNotes(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/kb/notes-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync' }),
      });
      const data = (await res.json()) as {
        summary?: { created: number; updated: number; deleted: number; skipped: number; failed: number };
        status?: NoteSyncStatus;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '笔记同步失败');
      if (data.status) setNoteSyncStatus(data.status);
      if (data.summary) {
        const s = data.summary;
        showToast(
          `笔记增量同步完成：新增 ${s.created}，更新 ${s.updated}，跳过未变 ${s.skipped}${s.deleted ? `，清理 ${s.deleted}` : ''}`
        );
      }
      await loadBasesAndStatus(false, { silent: true });
      if (activeKbId) void loadDocumentsAndTags(activeKbId, { silent: true });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '笔记同步失败');
    } finally {
      setSyncingNotes(false);
    }
  };

  const handleToggleAutoNoteSync = async (checked: boolean) => {
    try {
      const res = await fetch('/api/kb/notes-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_auto_sync', autoSync: checked }),
      });
      const data = (await res.json()) as { status?: NoteSyncStatus };
      if (res.ok && data.status) {
        setNoteSyncStatus(data.status);
        showToast(checked ? '已开启笔记保存后静默自动同步' : '已关闭笔记自动同步');
      }
    } catch {}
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
        durationMs?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '检索失败');
      setSearchResults(data.results || []);
      setSearchDurationMs(data.durationMs ?? null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '检索失败');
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
            `- [${s.refIndex}] 《${s.knowledge_title || s.knowledge_id}》(${s.knowledge_base_name || '知识库'} #${s.chunk_index})`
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
      const today = new Date().toISOString().slice(0, 10);
      let items: Array<{ text: string; date?: string; tag_text?: string }> = [];
      try {
        const aiRes = await fetch('/api/ai/extract-tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawText: `问题：${searchQuery}\n\n结论：\n${askAnswer}`,
            todayDate: today,
          }),
        });
        if (aiRes.ok) {
          const aiData = (await aiRes.json()) as {
            tasks?: Array<{ text?: string; dateLabel?: string; dateValue?: string; tag_text?: string }>;
          };
          if (Array.isArray(aiData.tasks)) {
            items = aiData.tasks
              .filter((t) => t.text && t.text.trim())
              .map((t) => ({
                text: t.text!.trim(),
                date: t.dateLabel || t.dateValue || today,
                tag_text: t.tag_text,
              }));
          }
        }
      } catch {}

      if (items.length === 0) {
        items = [{ text: `跟进知识库结论：${searchQuery.trim().slice(0, 60)}`, date: today }];
      }

      for (const item of items.slice(0, 8)) {
        await fetch('/api/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: item.text,
            date: item.date || today,
            tag_text: item.tag_text || '知识库',
            notes: askAnswer.slice(0, 500),
          }),
        });
      }
      showToast(`已生成 ${Math.min(items.length, 8)} 条待办至「我的任务」`);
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

  const showFullIntakeCard = intakeExpanded || (docsTotal === 0 && !debouncedDocKeyword && !selectedTagId);
  const totalDocsPages = Math.max(1, Math.ceil(docsTotal / DOCS_PAGE_SIZE));

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--surface-canvas)]">
      {/* 左侧知识库导航栏（支持折叠 + 拖拽调宽） */}
      {!kbSidebarCollapsed && (
        <aside
          style={{ width: kbSidebarPane.width }}
          className="relative flex shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--surface-shell)]/60"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3.5 py-3">
            <div className="flex items-center gap-2 min-w-0">
              <BookOpen className="h-4 w-4 text-gray-800 shrink-0" />
              <span className="text-[14px] font-semibold text-gray-900 truncate">知识库</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                disabled={!engineStatus?.healthy}
                className="apple-btn-primary h-7 px-2 text-[11.5px]"
                title="新建知识库"
              >
                <Plus className="h-3.5 w-3.5" />
                新建
              </button>
              <button
                type="button"
                onClick={toggleKbSidebar}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800 transition-colors"
                title="收起知识库侧栏"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 未配置向量模型提醒（仅缺配置时显示） */}
          {engineStatus && !engineStatus.embeddingConfigured && (
            <div className="border-b border-[var(--border-hairline)] px-3 py-2">
              <Link
                href="/settings#kb-settings"
                className="flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100/80 transition-colors"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">请先配置向量模型（Embedding）</span>
              </Link>
            </div>
          )}

          {/* 全局入口：独立跨库搜索问答 */}
          <div className="border-b border-[var(--border-hairline)] p-2">
            <button
              type="button"
              disabled={!engineStatus?.healthy}
              onClick={() => {
                setActiveTab('search');
                setChunkDoc(null);
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left transition-colors disabled:opacity-45 ${
                activeTab === 'search'
                  ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
                  : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Search
                  className={`h-3.5 w-3.5 shrink-0 ${
                    activeTab === 'search' ? 'text-gray-800' : 'text-gray-400'
                  }`}
                />
                <span className="text-[13px] truncate">搜索问答</span>
              </span>
              <span className="text-[10.5px] text-gray-400">全库</span>
            </button>
          </div>

          {/* 知识库列表 */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {bases.length > 0 && (
              <div className="px-2.5 pt-1 pb-0.5 text-[10.5px] font-medium text-gray-400">
                我的知识库
              </div>
            )}
            {loadingBases ? (
              <div className="flex items-center justify-center py-8 text-[12px] text-gray-400 gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                {startingEngine ? '首次唤醒引擎...' : '加载中...'}
              </div>
            ) : bases.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-control)] p-4 text-center text-[12px] text-gray-400 space-y-2">
                <div>暂无知识库</div>
                {engineStatus?.healthy && (
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="apple-btn-secondary h-7 px-3 text-[11.5px]"
                  >
                    创建第一个知识库
                  </button>
                )}
              </div>
            ) : (
              bases.map((kb) => {
                const isActive = activeTab !== 'search' && kb.id === activeKbId;
                const isDragging = draggingKbId === kb.id;
                const isDragOver = dragOverKbId === kb.id && draggingKbId !== kb.id;
                return (
                  <div
                    key={kb.id}
                    draggable={bases.length > 1}
                    onDragStart={(e) => {
                      setDraggingKbId(kb.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', kb.id);
                    }}
                    onDragOver={(e) => {
                      if (!draggingKbId || draggingKbId === kb.id) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverKbId !== kb.id) setDragOverKbId(kb.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverKbId === kb.id) setDragOverKbId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      void handleDropReorderKb(kb.id);
                    }}
                    onDragEnd={() => {
                      setDraggingKbId(null);
                      setDragOverKbId(null);
                    }}
                    className={`group relative rounded-xl transition-all ${
                      isDragging ? 'opacity-45' : ''
                    } ${isDragOver ? 'ring-2 ring-gray-900/60' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveKbId(kb.id);
                        if (activeTab === 'search') setActiveTab('docs');
                        setSelectedTagId('');
                        setDocsPage(1);
                        setChunkDoc(null);
                        setExpandedErrorDocId(null);
                        setBatchMode(false);
                        setSelectedDocIds([]);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left transition-colors ${
                        isActive
                          ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
                          : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                          {kb.is_notes_kb ? (
                            <NotebookPen
                              className={`h-3.5 w-3.5 transition-opacity ${
                                isActive ? 'text-gray-800' : 'text-gray-400'
                              } ${bases.length > 1 ? 'group-hover:opacity-0' : ''}`}
                            />
                          ) : (
                            <BookOpen
                              className={`h-3.5 w-3.5 transition-opacity ${
                                isActive ? 'text-gray-800' : 'text-gray-400'
                              } ${bases.length > 1 ? 'group-hover:opacity-0' : ''}`}
                            />
                          )}
                          {bases.length > 1 && (
                            <GripVertical
                              className="absolute inset-0 m-auto h-3.5 w-3.5 text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity cursor-grab"
                              aria-hidden="true"
                            />
                          )}
                        </span>
                        <span className="text-[13px] truncate">{kb.name}</span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 text-[11px] text-gray-400 tabular-nums">
                        {kb.is_processing && (
                          <Loader2
                            className="h-3 w-3 animate-spin text-amber-500"
                            aria-label="解析中"
                          />
                        )}
                        {kb.mcp_access === 'private' && (
                          <Lock
                            className="h-3 w-3 text-gray-400"
                            aria-label="仅自己可见"
                          />
                        )}
                        <span>{kb.knowledge_count ?? 0}</span>
                      </div>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* 极简单行底栏：引擎状态 + 笔记同步浮层触发器 + 引擎设置 */}
          <div
            ref={noteSyncPopoverRef}
            className="relative flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-3 py-2 bg-[var(--surface-elevated)]/60 text-[11.5px]"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  engineStatus?.healthy
                    ? 'bg-emerald-500'
                    : startingEngine
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-gray-300'
                }`}
              />
              <span className="truncate text-gray-500 font-medium">
                {startingEngine
                  ? '引擎启动中...'
                  : engineStatus?.healthy
                  ? `WeKnora ${engineStatus.mode === 'external' ? '外部' : 'Lite'}`
                  : '引擎休眠'}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setShowNoteSyncPopover((v) => !v)}
                className={`relative flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition-colors ${
                  showNoteSyncPopover
                    ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                    : 'text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                }`}
                title="笔记同步设置与一键同步"
              >
                <NotebookPen className="h-3.5 w-3.5" />
                <span>笔记同步</span>
                {noteSyncStatus && noteSyncStatus.pendingNotes > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-indigo-600 px-1 text-[9.5px] font-semibold text-white tabular-nums">
                    {noteSyncStatus.pendingNotes}
                  </span>
                )}
              </button>
              <Link
                href="/settings#kb-settings"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800 transition-colors"
                title="知识库引擎与模型设置"
              >
                <Settings className="h-3.5 w-3.5" />
              </Link>
            </div>

            {/* 向上弹出的笔记同步小浮层 */}
            {showNoteSyncPopover && (
              <div className="absolute bottom-11 left-2 right-2 z-30 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 shadow-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-gray-900">我的笔记同步</span>
                  {noteSyncStatus && (
                    <span className="text-[11px] text-gray-400 tabular-nums">
                      已同步 {noteSyncStatus.syncedNotes}/{noteSyncStatus.totalNotes}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={syncingNotes || !engineStatus?.healthy}
                  onClick={() => void handleSyncNotes()}
                  className="apple-btn-primary w-full h-8 text-[12px] justify-center"
                >
                  {syncingNotes ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {noteSyncStatus && noteSyncStatus.pendingNotes > 0
                    ? `立即同步（${noteSyncStatus.pendingNotes} 篇待更新）`
                    : '立即同步全部笔记'}
                </button>
                <label className="flex items-center justify-between text-[11.5px] text-gray-600 cursor-pointer pt-0.5">
                  <span>笔记保存后自动同步</span>
                  <input
                    type="checkbox"
                    checked={Boolean(noteSyncStatus?.autoSync)}
                    onChange={(e) => void handleToggleAutoNoteSync(e.target.checked)}
                    className="h-3.5 w-3.5 accent-gray-900 cursor-pointer"
                  />
                </label>
              </div>
            )}
          </div>

          {/* 右边缘拖拽调宽手柄 */}
          <div
            onPointerDown={kbSidebarPane.handlePointerDown}
            onDoubleClick={kbSidebarPane.resetWidth}
            title="拖拽调整栏宽，双击恢复默认"
            className="absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize hover:bg-indigo-500/20 transition-colors"
          />
        </aside>
      )}

      {/* 主工作区 */}
      <main className="flex flex-1 flex-col min-w-0 overflow-hidden">
        {/* 精简紧凑顶部栏（区分全局搜索问答 vs 单知识库视图） */}
        <header className="flex items-center justify-between gap-2.5 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-2.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {kbSidebarCollapsed && (
              <button
                type="button"
                onClick={toggleKbSidebar}
                className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900"
                title="展开知识库列表"
              >
                <PanelLeftOpen className="h-3.5 w-3.5" />
              </button>
            )}

            {activeTab === 'search' ? (
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Search className="h-4 w-4 text-gray-700 shrink-0" />
                  <h1 className="text-[14.5px] font-semibold text-gray-900 truncate">
                    全库搜索问答
                  </h1>
                </div>
                <p className="text-[11px] text-gray-400 truncate">
                  跨知识库查找原文段落，或结合命中内容生成带出处的 AI 回答
                </p>
              </div>
            ) : kbSidebarCollapsed && bases.length > 0 ? (
              <div className="flex items-center gap-1.5">
                <select
                  value={activeKbId || ''}
                  onChange={(e) => {
                    setActiveKbId(e.target.value);
                    setSelectedTagId('');
                    setDocsPage(1);
                    setChunkDoc(null);
                  }}
                  className="apple-input h-8 w-auto max-w-[200px] py-0 text-[13px] font-semibold"
                >
                  {bases.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.knowledge_count ?? 0})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setActiveTab('search')}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900"
                  title="全局搜索问答"
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="text-[14.5px] font-semibold text-gray-900 truncate">
                    {activeKb ? activeKb.name : '本地知识库中枢'}
                  </h1>
                  {activeKb?.is_notes_kb && (
                    <span className="shrink-0 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                      笔记同步库
                    </span>
                  )}
                </div>
                {activeKb?.description && (
                  <p className="text-[11px] text-gray-400 truncate max-w-[360px]">
                    {activeKb.description}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeTab === 'search' ? (
              kbSidebarCollapsed && activeKb && (
                <button
                  type="button"
                  onClick={() => setActiveTab('docs')}
                  className="apple-btn-secondary h-8 px-3 text-[12px]"
                >
                  返回「{activeKb.name}」
                </button>
              )
            ) : (
              <>
                {/* 仅保留归属于当前知识库的两个视图 Tab */}
                <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[12px]">
                  <button
                    type="button"
                    onClick={() => setActiveTab('docs')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                      activeTab === 'docs'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    资料
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('wiki')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                      activeTab === 'wiki'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    <Network className="h-3.5 w-3.5" />
                    Wiki & 图谱
                  </button>
                </div>

                {/* 极简权限切换（中性灰幽灵按钮，内置 MCP 接入入口） */}
                {activeKb && (
                  <div className="relative" ref={mcpMenuRef}>
                    <button
                      type="button"
                      onClick={() => setShowMcpMenu((v) => !v)}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors ${
                        showMcpMenu
                          ? 'bg-[var(--surface-subtle)] text-gray-900'
                          : 'text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                      }`}
                      title="设置外部工具（MCP）访问此知识库的权限"
                    >
                      {activeKb.mcp_access === 'private' ? (
                        <Lock className="h-3.5 w-3.5 text-gray-400" />
                      ) : (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${MCP_ACCESS_META[activeKb.mcp_access].dot}`}
                        />
                      )}
                      <span>{MCP_ACCESS_META[activeKb.mcp_access].label}</span>
                      <ChevronDown className="h-3 w-3 text-gray-400" />
                    </button>
                    {showMcpMenu && (
                      <div className="absolute right-0 top-9.5 z-30 w-56 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-1.5 shadow-lg">
                        <div className="px-2.5 py-1 text-[10.5px] font-medium text-gray-400">
                          外部工具访问权限（MCP）
                        </div>
                        {(['private', 'readonly', 'readwrite'] as KbMcpAccess[]).map((mode) => {
                          const meta = MCP_ACCESS_META[mode];
                          const active = activeKb.mcp_access === mode;
                          return (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => void handleChangeMcpAccess(activeKb.id, mode)}
                              className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                active ? 'bg-[var(--surface-subtle)]' : 'hover:bg-[var(--surface-subtle)]/60'
                              }`}
                            >
                              <div>
                                <div className="flex items-center gap-1.5 text-[12px] font-medium text-gray-900">
                                  <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                                  {meta.label}
                                </div>
                                <div className="text-[10.5px] text-gray-400 mt-0.5">{meta.desc}</div>
                              </div>
                              {active && <Check className="h-3.5 w-3.5 shrink-0 text-gray-900 mt-0.5" />}
                            </button>
                          );
                        })}
                        <div className="my-1 border-t border-[var(--border-hairline)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setShowMcpMenu(false);
                            openMcpDrawer();
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-gray-600 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
                        >
                          <Activity className="h-3.5 w-3.5 text-gray-400" />
                          接入地址与调用记录
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* 更多菜单：编辑知识库设置 / MCP 接入 / 删除知识库 */}
                {activeKb && (
                  <div className="relative" ref={moreMenuRef}>
                    <button
                      type="button"
                      onClick={() => setShowMoreMenu((v) => !v)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
                      title="知识库设置与更多操作"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    {showMoreMenu && (
                      <div className="absolute right-0 top-9.5 z-30 w-44 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-1.5 shadow-lg text-[12px]">
                        <button
                          type="button"
                          onClick={() => openEditKbModal(activeKb)}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5 text-gray-400" />
                          知识库设置
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            openMcpDrawer();
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                        >
                          <Activity className="h-3.5 w-3.5 text-gray-400" />
                          MCP 接入与动态
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setShowCreateModal(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                        >
                          <Plus className="h-3.5 w-3.5 text-gray-400" />
                          新建知识库
                        </button>
                        <div className="my-1 border-t border-[var(--border-hairline)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setDeleteKbTarget(activeKb);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删除知识库
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </header>

        {/* 全局错误或提示 */}
        {bannerError && (
          <div className="mx-5 mt-3 flex items-center justify-between gap-3 rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-[12.5px] text-red-700 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="break-all line-clamp-2">{bannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="text-red-400 hover:text-red-700 shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {toastMsg && (
          <div className="mx-5 mt-3 flex items-center gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50 px-3.5 py-2 text-[12px] text-emerald-700 shrink-0">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {/* 引擎未就绪引导 */}
        {!loadingBases && !engineStatus?.healthy ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="apple-card max-w-lg p-7 text-center space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-700">
                <Cpu className="h-6 w-6" />
              </div>
              <h2 className="text-[16px] font-semibold text-gray-900">
                {engineStatus?.mode === 'external'
                  ? '尚未连接到外部 WeKnora 服务'
                  : engineStatus?.binaryFound
                  ? 'WeKnora Lite 引擎处于休眠状态'
                  : '尚未构建内置 WeKnora Lite 引擎'}
              </h2>
              <p className="text-[12.5px] leading-6 text-gray-500">
                {engineStatus?.mode === 'external'
                  ? '请前往「设置 → 知识库引擎」确认外部服务地址与 API Key，或切回内置 WeKnora Lite 模式。'
                  : engineStatus?.binaryFound
                  ? '点击下方按钮启动本地知识库引擎。'
                  : '开发模式下请在项目根目录运行 npm run kb:build-engine 构建本地引擎，或在设置页连接外部服务。'}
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
                    启动 WeKnora Lite
                  </button>
                )}
                <Link href="/settings#kb-settings" className="apple-btn-secondary px-4 py-2 text-[12.5px]">
                  <Settings className="h-3.5 w-3.5" />
                  前往引擎与模型设置
                </Link>
              </div>
            </div>
          </div>
        ) : activeTab === 'docs' ? (
          /* ================= 视图 1：资料管理 ================= */
          <div className="flex flex-1 min-h-0 overflow-hidden">
            <div
              className="relative flex-1 overflow-y-auto p-5 space-y-4"
              onDragEnter={handleDocsDragEnter}
              onDragOver={handleDocsDragOver}
              onDragLeave={handleDocsDragLeave}
              onDrop={handleDocsDrop}
            >
              {/* 全局拖拽上传覆盖层 */}
              {dragOver && activeKb && (
                <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-gray-900/15 backdrop-blur-[1px]">
                  <div className="rounded-2xl border-2 border-dashed border-gray-900 bg-[var(--surface-elevated)] px-8 py-6 text-center shadow-xl">
                    <FileUp className="mx-auto h-7 w-7 text-gray-900 mb-2" />
                    <div className="text-[14px] font-semibold text-gray-900">
                      松开鼠标即可上传至「{activeKb.name}」
                    </div>
                    <div className="text-[11.5px] text-gray-400 mt-0.5">
                      支持 PDF、Word、Excel、PPT、Markdown、TXT、HTML、CSV、JSON
                    </div>
                  </div>
                </div>
              )}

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

              {!activeKb ? (
                <div className="apple-card p-10 text-center space-y-3">
                  <div className="text-[14px] font-semibold text-gray-800">
                    先创建一个知识库开始沉淀资料
                  </div>
                  <p className="text-[12.5px] text-gray-400">
                    创建后你可以拖拽 PDF/Word/Markdown、抓取网页或一键同步笔记，并按库控制外部 MCP Agent 的读写权限。
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="apple-btn-primary px-4 py-2 text-[12.5px]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建知识库
                  </button>
                </div>
              ) : (
                <>
                  {/* 可折叠入库面板：有文档时默认收起成一行工具栏，同时支持全局拖拽文件 */}
                  {!showFullIntakeCard ? (
                    <div className="apple-card flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={uploading}
                          onClick={() => fileInputRef.current?.click()}
                          className="apple-btn-primary h-8 px-3 text-[12px]"
                        >
                          {uploading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <FileUp className="h-3.5 w-3.5" />
                          )}
                          上传文件
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIntakeMode('url');
                            setIntakeExpanded(true);
                          }}
                          className="apple-btn-secondary h-8 px-2.5 text-[12px]"
                        >
                          <Globe className="h-3.5 w-3.5" />
                          网页 URL
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIntakeMode('text');
                            setIntakeExpanded(true);
                          }}
                          className="apple-btn-secondary h-8 px-2.5 text-[12px]"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          粘贴文本
                        </button>
                        {tags.length > 0 && (
                          <select
                            value={intakeTagId}
                            onChange={(e) => setIntakeTagId(e.target.value)}
                            className="apple-input h-8 w-auto min-w-[116px] text-[11.5px] py-0"
                            title="上传或入库时默认附带的标签"
                          >
                            <option value="">默认标签：无</option>
                            {tags.map((t) => (
                              <option key={t.id} value={t.id}>
                                #{t.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <span className="text-[11px] text-gray-400">
                        支持直接将 PDF / Word / Markdown 拖入页面上传
                      </span>
                    </div>
                  ) : (
                    <div className="apple-card p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[12px]">
                          <button
                            type="button"
                            onClick={() => setIntakeMode('file')}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                              intakeMode === 'file'
                                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                                : 'text-gray-500'
                            }`}
                          >
                            <FileUp className="h-3.5 w-3.5" />
                            上传文件
                          </button>
                          <button
                            type="button"
                            onClick={() => setIntakeMode('url')}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                              intakeMode === 'url'
                                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                                : 'text-gray-500'
                            }`}
                          >
                            <Globe className="h-3.5 w-3.5" />
                            网页 URL
                          </button>
                          <button
                            type="button"
                            onClick={() => setIntakeMode('text')}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                              intakeMode === 'text'
                                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                                : 'text-gray-500'
                            }`}
                          >
                            <FileText className="h-3.5 w-3.5" />
                            粘贴文本 / Markdown
                          </button>
                        </div>

                        <div className="flex items-center gap-2">
                          {tags.length > 0 && (
                            <select
                              value={intakeTagId}
                              onChange={(e) => setIntakeTagId(e.target.value)}
                              className="apple-input h-8 w-auto min-w-[124px] text-[12px] py-0"
                            >
                              <option value="">入库标签：无</option>
                              {tags.map((t) => (
                                <option key={t.id} value={t.id}>
                                  #{t.name}
                                </option>
                              ))}
                            </select>
                          )}
                          {docsTotal > 0 && (
                            <button
                              type="button"
                              onClick={() => setIntakeExpanded(false)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800"
                              title="收起入库面板"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {intakeMode === 'file' ? (
                        <div
                          onClick={() => fileInputRef.current?.click()}
                          className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-control)] px-4 py-6 text-center transition-colors hover:border-gray-400 hover:bg-[var(--surface-subtle)]/50"
                        >
                          {uploading ? (
                            <div className="flex items-center gap-2 text-[12.5px] text-gray-600">
                              <Loader2 className="h-4 w-4 animate-spin" />
                              正在上传并提交 WeKnora 解析...
                            </div>
                          ) : (
                            <>
                              <FileUp className="h-5 w-5 text-gray-400 mb-1.5" />
                              <div className="text-[12.5px] font-medium text-gray-700">
                                拖拽文件到此处，或点击选择文件上传
                              </div>
                              <div className="text-[11px] text-gray-400 mt-0.5">
                                支持 PDF、Word、Excel、PPT、Markdown、TXT、HTML、CSV、JSON
                              </div>
                            </>
                          )}
                        </div>
                      ) : intakeMode === 'url' ? (
                        <form onSubmit={handleIngestUrlOrText} className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="url"
                            required
                            value={intakeUrl}
                            onChange={(e) => setIntakeUrl(e.target.value)}
                            placeholder="输入 https://... 网页链接或文档 URL"
                            className="apple-input h-9 flex-1 text-[12.5px]"
                          />
                          <input
                            type="text"
                            value={intakeTitle}
                            onChange={(e) => setIntakeTitle(e.target.value)}
                            placeholder="自定义标题（可选）"
                            className="apple-input h-9 sm:w-48 text-[12.5px]"
                          />
                          <button
                            type="submit"
                            disabled={uploading || !intakeUrl.trim()}
                            className="apple-btn-primary h-9 px-4 text-[12.5px] shrink-0"
                          >
                            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '抓取入库'}
                          </button>
                        </form>
                      ) : (
                        <form onSubmit={handleIngestUrlOrText} className="space-y-2">
                          <input
                            type="text"
                            value={intakeTitle}
                            onChange={(e) => setIntakeTitle(e.target.value)}
                            placeholder="文档标题（留空自动取首行）"
                            className="apple-input h-9 text-[12.5px]"
                          />
                          <textarea
                            rows={4}
                            required
                            value={intakeText}
                            onChange={(e) => setIntakeText(e.target.value)}
                            placeholder="粘贴 Markdown、会议纪要、接口规范或调研结论..."
                            className="apple-input text-[12.5px] leading-relaxed py-2"
                          />
                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={uploading || !intakeText.trim()}
                              className="apple-btn-primary h-8.5 px-4 text-[12px]"
                            >
                              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '立即入库'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {/* 筛选、批量重试与标签管理栏 */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedTagId('');
                          setDocsPage(1);
                        }}
                        className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                          selectedTagId === ''
                            ? 'bg-gray-900 text-white'
                            : 'bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        全部 ({docsTotal})
                      </button>
                      {tags.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setSelectedTagId(selectedTagId === t.id ? '' : t.id);
                            setDocsPage(1);
                          }}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                            selectedTagId === t.id
                              ? 'bg-gray-900 text-white'
                              : 'bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          <Tag className="h-3 w-3" />
                          {t.name}
                        </button>
                      ))}
                      <form onSubmit={handleCreateTag} className="inline-flex items-center gap-1">
                        <input
                          type="text"
                          value={newTagName}
                          onChange={(e) => setNewTagName(e.target.value)}
                          placeholder="+ 新标签"
                          className="apple-input h-7 w-24 px-2 text-[11.5px]"
                        />
                        {newTagName.trim() && (
                          <button
                            type="submit"
                            disabled={creatingTag}
                            className="apple-btn-secondary h-7 px-2 text-[11px]"
                          >
                            添加
                          </button>
                        )}
                      </form>
                    </div>

                    <div className="flex items-center gap-2">
                      {failedDocsCount > 0 && (
                        <button
                          type="button"
                          disabled={retryingFailed}
                          onClick={() => void handleReparseAllFailed()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 text-[11.5px] font-medium text-red-700 hover:bg-red-100 transition-colors"
                          title="一键重新解析本库所有解析失败的文档"
                        >
                          {retryingFailed ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" />
                          )}
                          重试失败 ({failedDocsCount})
                        </button>
                      )}
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                        <input
                          type="text"
                          value={docKeyword}
                          onChange={(e) => setDocKeyword(e.target.value)}
                          placeholder="搜索文档..."
                          className="apple-input h-8 w-44 pl-8 pr-2.5 text-[12px]"
                        />
                      </div>
                      {docs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setBatchMode((v) => {
                              if (v) setSelectedDocIds([]);
                              return !v;
                            });
                          }}
                          className={`h-8 px-2.5 rounded-lg border text-[12px] inline-flex items-center gap-1 transition-colors ${
                            batchMode
                              ? 'border-gray-900 bg-gray-900 text-white'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)] text-gray-600 hover:text-gray-900'
                          }`}
                          title="开启批量勾选（批量移动、打标签、删除）"
                        >
                          <CheckSquare className="h-3.5 w-3.5" />
                          <span>{batchMode ? '退出多选' : '多选'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          void loadDocumentsAndTags(activeKb.id);
                          void loadBasesAndStatus(false, { silent: true });
                        }}
                        className="apple-btn-secondary h-8 px-2.5 text-[12px]"
                        title="刷新列表"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingDocs ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {/* 批量整理操作条 */}
                  {batchMode && (
                    <div className="apple-card flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]">
                      <div className="flex items-center gap-2.5">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-gray-700 font-medium">
                          <input
                            type="checkbox"
                            checked={docs.length > 0 && docs.every((d) => selectedDocIds.includes(d.id))}
                            onChange={(e) =>
                              setSelectedDocIds(e.target.checked ? docs.map((d) => d.id) : [])
                            }
                            className="h-3.5 w-3.5 accent-gray-900"
                          />
                          全选本页
                        </label>
                        <span className="text-gray-400">
                          已选 <b className="text-gray-900 tabular-nums">{selectedDocIds.length}</b> 篇
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {movableTargetBases.length > 0 && (
                          <button
                            type="button"
                            disabled={batchBusy || selectedDocIds.length === 0}
                            onClick={() => {
                              const picked = docs.filter((d) => selectedDocIds.includes(d.id));
                              openMoveDocModal(picked);
                            }}
                            className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px] disabled:opacity-40"
                          >
                            <FolderInput className="h-3.5 w-3.5" />
                            批量移动
                          </button>
                        )}
                        {tags.length > 0 && (
                          <select
                            disabled={batchBusy || selectedDocIds.length === 0}
                            defaultValue=""
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val !== '') {
                                void handleBatchAssignTag(val === '__clear__' ? '' : val);
                                e.target.value = '';
                              }
                            }}
                            className="apple-input h-7.5 w-auto min-w-[104px] py-0 text-[11.5px] disabled:opacity-40"
                          >
                            <option value="">批量打标签...</option>
                            <option value="__clear__">清除标签</option>
                            {tags.map((t) => (
                              <option key={t.id} value={t.id}>
                                #{t.name}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={batchBusy || selectedDocIds.length === 0}
                          onClick={() => setConfirmBatchDelete(true)}
                          className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-[11.5px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          批量删除
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 文档列表 */}
                  <div className="apple-card">
                    {loadingDocs ? (
                      <div className="flex items-center justify-center py-12 text-[12.5px] text-gray-400 gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        加载文档中...
                      </div>
                    ) : docs.length === 0 ? (
                      <div className="py-12 text-center text-[12.5px] text-gray-400">
                        {debouncedDocKeyword || selectedTagId
                          ? '没有符合当前筛选条件的文档'
                          : '当前知识库还没有文档，可在上方上传文件、抓取网页或通过 MCP 写入'}
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border-hairline)]">
                        {docs.map((doc, docIdx) => {
                          const st = formatParseStatus(doc.parse_status);
                          const isSelected = chunkDoc?.id === doc.id;
                          const isErrorExpanded = expandedErrorDocId === doc.id;
                          const isMenuOpen = openDocMenuId === doc.id;
                          const openUpward = docs.length >= 3 && docIdx >= docs.length - 2;
                          return (
                            <div
                              key={doc.id}
                              className={`first:rounded-t-2xl last:rounded-b-2xl transition-colors ${
                                isSelected ? 'bg-[var(--surface-subtle)]' : 'hover:bg-[var(--surface-subtle)]/50'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                                {batchMode && (
                                  <input
                                    type="checkbox"
                                    checked={selectedDocIds.includes(doc.id)}
                                    onChange={() => toggleSelectDoc(doc.id)}
                                    className="h-4 w-4 accent-gray-900 shrink-0 cursor-pointer"
                                  />
                                )}
                                <div
                                  className="min-w-0 flex-1 cursor-pointer group"
                                  onClick={() => {
                                    if (batchMode) {
                                      toggleSelectDoc(doc.id);
                                    } else {
                                      void openPreviewModal(doc);
                                    }
                                  }}
                                  title={batchMode ? '点击勾选/取消' : '点击预览源文件'}
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-[13px] font-medium text-gray-900 group-hover:text-indigo-700 truncate max-w-[560px] transition-colors">
                                      {doc.title || doc.file_name || doc.id}
                                    </span>
                                    <span className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${st.tone}`}>
                                      {st.label}
                                    </span>
                                    {doc.source_origin === 'mcp' && (
                                      <span className="inline-flex items-center gap-0.5 rounded-md bg-violet-50 px-1.5 py-0.5 text-[10.5px] font-medium text-violet-700">
                                        <Bot className="h-3 w-3" />
                                        来自 MCP
                                      </span>
                                    )}
                                    {doc.source_origin === 'note_sync' && (
                                      <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-700">
                                        笔记同步
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-gray-400">
                                    {formatDocFileType(doc) && <span>{formatDocFileType(doc)}</span>}
                                    {doc.file_size ? <span>{formatBytes(doc.file_size)}</span> : null}
                                    {doc.error_message && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setExpandedErrorDocId(isErrorExpanded ? null : doc.id);
                                        }}
                                        className="inline-flex items-center gap-1 text-left text-red-500 hover:text-red-700 hover:underline max-w-[440px]"
                                      >
                                        <span className="truncate">{doc.error_message}</span>
                                        <span className="shrink-0 text-[10px] font-medium">
                                          {isErrorExpanded ? '收起' : '查看详情'}
                                        </span>
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {tags.length > 0 && (
                                    <select
                                      value={doc.tag_id || ''}
                                      onChange={(e) => void handleAssignDocTag(doc.id, e.target.value)}
                                      className="apple-input h-7 w-24 text-[11px] py-0 px-1.5"
                                    >
                                      <option value="">无标签</option>
                                      {tags.map((t) => (
                                        <option key={t.id} value={t.id}>
                                          {t.name}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  {/* 文档更多操作菜单 */}
                                  <div className="relative" data-doc-action-menu>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOpenDocMenuId(isMenuOpen ? null : doc.id)
                                      }
                                      className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                                        isMenuOpen
                                          ? 'border-gray-300 bg-[var(--surface-subtle)] text-gray-900'
                                          : 'border-transparent text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800'
                                      }`}
                                      title="更多操作"
                                    >
                                      {openingDocId === doc.id ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <MoreHorizontal className="h-4 w-4" />
                                      )}
                                    </button>

                                    {isMenuOpen && (
                                      <div
                                        className={`absolute right-0 z-30 w-44 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-1.5 shadow-lg text-[12px] ${
                                          openUpward ? 'bottom-8.5' : 'top-8.5'
                                        }`}
                                      >
                                        {doc.type === 'file' && (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setOpenDocMenuId(null);
                                                void handleOpenSourceFile(doc, 'open');
                                              }}
                                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                                            >
                                              <ExternalLink className="h-3.5 w-3.5 text-gray-400" />
                                              用本机应用打开
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setOpenDocMenuId(null);
                                                void handleOpenSourceFile(doc, 'reveal');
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
                                              setOpenDocMenuId(null);
                                              void handleOpenSourceFile(doc, 'open');
                                            }}
                                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                                          >
                                            <ExternalLink className="h-3.5 w-3.5 text-gray-400" />
                                            在浏览器打开
                                          </button>
                                        )}
                                        {doc.note_id && (
                                          <Link
                                            href="/notes"
                                            onClick={() => setOpenDocMenuId(null)}
                                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                                          >
                                            <NotebookPen className="h-3.5 w-3.5 text-gray-400" />
                                            去笔记查看
                                          </Link>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenDocMenuId(null);
                                            void openChunksDrawer(doc, 1);
                                          }}
                                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                                        >
                                          <Layers className="h-3.5 w-3.5 text-gray-400" />
                                          查看分块段落
                                        </button>
                                        {doc.source_origin !== 'note_sync' &&
                                          movableTargetBases.length > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setOpenDocMenuId(null);
                                                openMoveDocModal([doc]);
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
                                            setOpenDocMenuId(null);
                                            void handleReparseDoc(doc.id);
                                          }}
                                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                                        >
                                          <RefreshCw className="h-3.5 w-3.5 text-gray-400" />
                                          重新解析与索引
                                        </button>
                                        <div className="my-1 border-t border-[var(--border-hairline)]" />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenDocMenuId(null);
                                            setDeleteDocTarget(doc);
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
                              </div>

                              {/* 展开的完整报错与排障引导 */}
                              {isErrorExpanded && doc.error_message && (
                                <div className="mx-4 mb-3 rounded-xl border border-red-200/80 bg-red-50/80 p-3 text-[11.5px] text-red-700 space-y-2">
                                  <div className="font-mono break-all whitespace-pre-wrap leading-relaxed">
                                    {doc.error_message}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void copyText(doc.error_message || '', '已复制完整错误信息')
                                      }
                                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white/90 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-white"
                                    >
                                      <Copy className="h-3 w-3" />
                                      复制错误
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleReparseDoc(doc.id)}
                                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white/90 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-white"
                                    >
                                      <RefreshCw className="h-3 w-3" />
                                      重新解析
                                    </button>
                                    {isModelConfigError(doc.error_message) && (
                                      <Link
                                        href="/settings#kb-settings"
                                        className="inline-flex items-center gap-1 rounded-md bg-red-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-800"
                                      >
                                        <Settings className="h-3 w-3" />
                                        去检查并测试向量模型配置
                                      </Link>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* 文档分页栏 */}
                    {docsTotal > DOCS_PAGE_SIZE && (
                      <div className="flex items-center justify-between border-t border-[var(--border-hairline)] px-4 py-2.5 text-[11.5px] text-gray-500">
                        <span>
                          共 {docsTotal} 篇文档 · 第 {docsPage} / {totalDocsPages} 页
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={docsPage <= 1}
                            onClick={() => setDocsPage((p) => Math.max(1, p - 1))}
                            className="apple-btn-secondary h-7 px-2.5 text-[11.5px] disabled:opacity-40"
                          >
                            上一页
                          </button>
                          <button
                            type="button"
                            disabled={docsPage >= totalDocsPages}
                            onClick={() => setDocsPage((p) => Math.min(totalDocsPages, p + 1))}
                            className="apple-btn-secondary h-7 px-2.5 text-[11.5px] disabled:opacity-40"
                          >
                            下一页
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* 右侧可拖拽调宽分块预览与编辑抽屉 */}
            {chunkDoc && (
              <aside
                style={{ width: chunkDrawerPane.width }}
                className="relative flex shrink-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-elevated)]"
              >
                <div
                  onPointerDown={chunkDrawerPane.handlePointerDown}
                  onDoubleClick={chunkDrawerPane.resetWidth}
                  title="拖拽调整分块栏宽度，双击恢复默认"
                  className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-indigo-500/20 transition-colors"
                />
                <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-gray-900 truncate">
                      {chunkDoc.title || chunkDoc.file_name}
                    </div>
                    <div className="text-[11px] text-gray-400">
                      共 {chunksTotal} 个文本段落（支持直接编辑微调）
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

                <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
                  {loadingChunks ? (
                    <div className="flex items-center justify-center py-12 text-[12px] text-gray-400 gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      加载分块...
                    </div>
                  ) : chunks.length === 0 ? (
                    <div className="py-10 text-center text-[12px] text-gray-400">
                      暂无分块（文档可能仍在解析中或解析失败）
                    </div>
                  ) : (
                    chunks.map((c) => {
                      const isEditing = editingChunkId === c.id;
                      return (
                        <div
                          key={c.id}
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between text-[11px] text-gray-400">
                            <span className="font-mono font-semibold text-gray-600">
                              #{c.chunk_index}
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
                            <div className="text-[12px] leading-relaxed text-gray-700 whitespace-pre-wrap break-words">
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
                    <span className="text-gray-500 tabular-nums">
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
        ) : activeTab === 'wiki' ? (
          activeKb ? (
            <WikiWorkspacePanel
              kb={activeKb}
              chatConfigured={Boolean(engineStatus?.chatConfigured)}
              onToast={showToast}
              onError={(msg) => setBannerError(msg)}
              onKbUpdated={() => void loadBasesAndStatus(false, { silent: true })}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-[13px] text-gray-400">
              请先在左侧选择或创建一个知识库
            </div>
          )
        ) : (
          /* ================= 视图 3：搜索与 AI 问答 ================= */
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div className="apple-card p-4 space-y-3.5">
              {/* 搜索范围 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11.5px] font-medium text-gray-500 mr-1">搜索范围：</span>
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
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="输入关键词或想问的问题，从知识库中查找内容..."
                    className="apple-input h-10 flex-1 text-[13px]"
                  />
                  <div className="flex items-center gap-2 shrink-0">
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
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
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

            {/* AI 轻量回答卡片 */}
            {askAnswer !== null && (
              <div className="apple-card p-5 space-y-4">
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

                <div className="prose prose-sm max-w-none text-gray-800 dark:prose-invert">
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

            {/* 匹配结果列表 */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[12px] text-gray-500">
                <span>
                  匹配到的资料片段（共 {searchResults.length} 条
                  {searchDurationMs !== null ? ` · 耗时 ${searchDurationMs}ms` : ''}）
                </span>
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
                      className={`apple-card p-4 space-y-2 transition-all ${
                        isHighlighted ? 'ring-2 ring-gray-900' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="rounded-md bg-gray-900 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                            [{refNum}]
                          </span>
                          <span className="text-[13px] font-semibold text-gray-900 truncate">
                            {hit.knowledge_title || hit.knowledge_filename || hit.knowledge_id}
                          </span>
                          {hit.knowledge_base_name && (
                            <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] text-gray-500">
                              {hit.knowledge_base_name}
                            </span>
                          )}
                          <span className="text-[11px] font-mono text-gray-400">
                            第 {hit.chunk_index + 1} 段
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0" title="与搜索词的相关度">
                          <span className="text-[11px] text-gray-400">相关度</span>
                          <div className="h-1.5 w-16 rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                            <div
                              className="h-full bg-emerald-500 rounded-full"
                              style={{ width: `${scorePct}%` }}
                            />
                          </div>
                          <span className="text-[11.5px] font-mono font-semibold text-gray-700 tabular-nums">
                            {scorePct}%
                          </span>
                        </div>
                      </div>
                      <div className="text-[12.5px] leading-relaxed text-gray-700 whitespace-pre-wrap break-words">
                        {hit.content}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </main>

      {/* MCP 调用动态与接入抽屉 */}
      {showMcpDrawer && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setShowMcpDrawer(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-gray-800" />
                <span className="text-[14px] font-semibold text-gray-900">
                  MCP 外部 Agent 接入与动态
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadMcpLogs()}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800"
                  title="刷新调用记录"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingMcpLogs ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setShowMcpDrawer(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)]/70 px-5 py-3.5 space-y-2">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-gray-700">统一 MCP 端点（含 {mcpToolsCount} 个知识库/Wiki 工具）</span>
                <Link
                  href="/settings#mcp-settings"
                  className="text-indigo-600 hover:underline font-medium"
                >
                  完整配置
                </Link>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2.5 py-1.5 font-mono text-[11.5px] text-gray-700">
                  {mcpEndpoint || '/api/mcp'}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(mcpEndpoint || `${window.location.origin}/api/mcp`, '已复制 MCP 接口地址')
                  }
                  className="apple-btn-secondary h-8 px-2.5 text-[11.5px] shrink-0"
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              <div className="text-[11.5px] font-medium text-gray-500 px-1">
                最近外部 Agent 调用记录（最多 30 条）
              </div>
              {loadingMcpLogs ? (
                <div className="flex items-center justify-center py-12 text-[12px] text-gray-400 gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  加载审计日志...
                </div>
              ) : mcpLogs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-control)] p-6 text-center text-[12px] text-gray-400 space-y-1">
                  <div>暂无知识库 MCP 调用记录</div>
                  <div className="text-[11px]">
                    Claude Code / Cursor 通过 /api/mcp 检索、阅读或沉淀资料后会实时记录在这里
                  </div>
                </div>
              ) : (
                mcpLogs.map((item) => {
                  const argsText = summarizeMcpArgs(item.args);
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/60 p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[12px] font-semibold text-gray-900">
                          {item.toolName}
                        </span>
                        <div className="flex items-center gap-1.5 text-[10.5px]">
                          {item.durationMs !== null && (
                            <span className="font-mono text-gray-400">{item.durationMs}ms</span>
                          )}
                          <span
                            className={`rounded px-1.5 py-0.5 font-medium ${
                              item.ok
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-red-50 text-red-600'
                            }`}
                          >
                            {item.ok ? '成功' : '失败'}
                          </span>
                        </div>
                      </div>
                      {argsText && (
                        <div className="text-[11px] font-mono text-gray-500 break-all">
                          {argsText}
                        </div>
                      )}
                      {item.error && (
                        <div className="text-[11px] text-red-600 break-all">{item.error}</div>
                      )}
                      <div className="text-[10.5px] text-gray-400">
                        {new Date(item.createdAt).toLocaleString()}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      )}

      {/* 新建知识库弹窗 */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4">
          <div className="apple-card w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">新建知识库</h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateKb} className="space-y-3.5">
              <div>
                <label className="block text-[12px] font-medium text-gray-600 mb-1">
                  知识库名称
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newKbName}
                  onChange={(e) => setNewKbName(e.target.value)}
                  placeholder="例如：产品架构文档、技术资料、项目复盘"
                  className="apple-input h-9 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-gray-600 mb-1">
                  简介（供自己与外部 Agent 理解该库用途）
                </label>
                <textarea
                  rows={2}
                  value={newKbDesc}
                  onChange={(e) => setNewKbDesc(e.target.value)}
                  placeholder="例如：存放 API 接口规范、设计方案与线上排查记录"
                  className="apple-input text-[12.5px] py-2"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-gray-600 mb-1.5">
                  外部 Agent MCP 访问权限
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['private', 'readonly', 'readwrite'] as KbMcpAccess[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setNewKbAccess(mode)}
                      className={`rounded-xl border px-2.5 py-2 text-center text-[12px] font-medium transition-all ${
                        newKbAccess === mode
                          ? 'border-gray-900 bg-gray-900 text-white'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      {MCP_ACCESS_META[mode].label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5">
                  「MCP 可写」允许外部 Agent 向此库沉淀文本/网页/文件与打标签，但禁止删除。
                </p>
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
      {showEditKbModal && activeKb && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4">
          <div className="apple-card w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">知识库设置</h3>
              <button
                type="button"
                onClick={() => setShowEditKbModal(false)}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEditKb} className="space-y-3.5">
              <div>
                <label className="block text-[12px] font-medium text-gray-600 mb-1">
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
                <label className="block text-[12px] font-medium text-gray-600 mb-1">
                  简介
                </label>
                <textarea
                  rows={2}
                  value={editKbDesc}
                  onChange={(e) => setEditKbDesc(e.target.value)}
                  className="apple-input text-[12.5px] py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-medium text-gray-600 mb-1">
                    分块大小（字符）
                  </label>
                  <input
                    type="number"
                    min={128}
                    max={4096}
                    value={editKbChunkSize}
                    onChange={(e) => setEditKbChunkSize(Number(e.target.value) || 512)}
                    className="apple-input h-9 text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-gray-600 mb-1">
                    分块重叠（字符）
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1024}
                    value={editKbChunkOverlap}
                    onChange={(e) => setEditKbChunkOverlap(Number(e.target.value) || 0)}
                    className="apple-input h-9 text-[12.5px]"
                  />
                </div>
              </div>
              <p className="text-[11px] text-gray-400">
                调整分块参数将作用于新上传或重新解析的文档。
              </p>
              <div>
                <label className="block text-[12px] font-medium text-gray-600 mb-1.5">
                  MCP 访问权限
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['private', 'readonly', 'readwrite'] as KbMcpAccess[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setEditKbAccess(mode)}
                      className={`rounded-xl border px-2.5 py-2 text-center text-[12px] font-medium transition-all ${
                        editKbAccess === mode
                          ? 'border-gray-900 bg-gray-900 text-white'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      {MCP_ACCESS_META[mode].label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowEditKbModal(false)}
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

      {/* 源文件预览弹窗（支持全屏、上一篇/下一篇切换、PDF/图片/Markdown/文本/本机打开） */}
      {previewDoc && (() => {
        const kind = classifyPreviewKind(previewDoc);
        const previewUrl = `/api/kb/documents/${encodeURIComponent(previewDoc.id)}/preview`;
        const currentIdx = docs.findIndex((d) => d.id === previewDoc.id);
        const hasPrev = currentIdx > 0;
        const hasNext = currentIdx >= 0 && currentIdx < docs.length - 1;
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
              {/* 顶部标题与操作栏（双击标题栏可切换全屏） */}
              <div
                onDoubleClick={() => setPreviewFullscreen((v) => !v)}
                className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-hairline)] px-5 py-3 shrink-0 select-none"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {docs.length > 1 && currentIdx >= 0 && (
                    <div className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={!hasPrev}
                        onClick={() => hasPrev && void openPreviewModal(docs[currentIdx - 1], true)}
                        className="flex h-6 w-6 items-center justify-center rounded text-gray-600 hover:bg-[var(--surface-elevated)] hover:text-gray-900 disabled:opacity-30"
                        title="上一篇 (←)"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <span className="px-1.5 text-[11px] font-mono text-gray-500 tabular-nums">
                        {currentIdx + 1}/{docs.length}
                      </span>
                      <button
                        type="button"
                        disabled={!hasNext}
                        onClick={() => hasNext && void openPreviewModal(docs[currentIdx + 1], true)}
                        className="flex h-6 w-6 items-center justify-center rounded text-gray-600 hover:bg-[var(--surface-elevated)] hover:text-gray-900 disabled:opacity-30"
                        title="下一篇 (→)"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <FileText className="h-4 w-4 text-gray-700 shrink-0" />
                  <h3 className="text-[14px] font-semibold text-gray-900 truncate">
                    {previewDoc.title || previewDoc.file_name || previewDoc.id}
                  </h3>
                  {formatDocFileType(previewDoc) && (
                    <span className="shrink-0 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-gray-500">
                      {formatDocFileType(previewDoc)}
                    </span>
                  )}
                  {previewDoc.file_size ? (
                    <span className="shrink-0 text-[11px] text-gray-400">
                      {formatBytes(previewDoc.file_size)}
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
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
                        title="在访达 / 资源管理器中定位该文件"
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
                    <Link
                      href="/notes"
                      className="apple-btn-primary h-7.5 px-3 text-[11.5px]"
                    >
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
                    查看分块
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

              {/* 预览主体 */}
              <div className="flex-1 min-h-0 overflow-hidden bg-[var(--surface-canvas)]">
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
                  <div className="flex h-full flex-col items-center justify-center p-8 text-center space-y-4">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-600">
                      <FileText className="h-7 w-7" />
                    </div>
                    <div className="space-y-1 max-w-md">
                      <div className="text-[14.5px] font-semibold text-gray-900">
                        {previewDoc.file_name || previewDoc.title}
                      </div>
                      <p className="text-[12px] text-gray-500 leading-relaxed">
                        该格式（{(previewDoc.file_type || 'Office').toUpperCase()}）暂不支持在窗口内直接渲染，可直接用系统默认软件打开本地原文件，或查看已提取的文本段落。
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
                        查看解析段落
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full flex-col overflow-hidden">
                    {kind === 'url' && previewDoc.source && (
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)]/70 px-5 py-2 text-[11.5px] text-gray-500 shrink-0">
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
                        <div className="flex items-center justify-center py-16 text-[12.5px] text-gray-400 gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          正在读取原文...
                        </div>
                      ) : kind === 'markdown' && !previewRawMode ? (
                        <div className="prose prose-sm max-w-3xl mx-auto text-gray-800 dark:prose-invert">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {previewText || '（暂无正文内容）'}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <pre className="max-w-4xl mx-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-gray-800">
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

      {/* 移动文档到其他知识库弹窗（支持单篇或批量） */}
      {moveDocTargets.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
          onClick={() => !movingDoc && setMoveDocTargets([])}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="apple-card w-full max-w-md p-6 space-y-4"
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

            <div className="rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[12px] text-gray-600 truncate">
              {moveDocTargets.length > 1 ? (
                <>
                  已选 <span className="font-medium text-gray-900">{moveDocTargets.length}</span> 篇文档（如《
                  {moveDocTargets[0].title || moveDocTargets[0].file_name}》等）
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
              <div className="space-y-1.5">
                <label className="block text-[12px] font-medium text-gray-600">
                  选择目标知识库
                </label>
                <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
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
                          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold truncate">
                            {kb.mcp_access === 'private' && (
                              <Lock className="h-3 w-3 shrink-0 opacity-70" />
                            )}
                            <span className="truncate">{kb.name}</span>
                          </div>
                          {kb.description && (
                            <div
                              className={`text-[11px] truncate mt-0.5 ${
                                selected ? 'text-white/70' : 'text-gray-400'
                              }`}
                            >
                              {kb.description}
                            </div>
                          )}
                        </div>
                        <span
                          className={`shrink-0 ml-2 text-[11px] tabular-nums ${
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

              <label className="flex items-start gap-2 text-[11.5px] text-gray-500 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={moveReparse}
                  onChange={(e) => setMoveReparse(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-gray-900 shrink-0"
                />
                <span>
                  按目标知识库设置重新解析切分（默认直接复用已有向量，不消耗额外模型额度）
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
        title={`确认批量删除 ${selectedDocIds.length} 篇文档`}
        description={`将永久删除已选中的 ${selectedDocIds.length} 篇文档及其索引段落，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleConfirmBatchDelete()}
        onCancel={() => setConfirmBatchDelete(false)}
      />

      {/* 删除知识库确认框 */}
      <ConfirmDialog
        open={Boolean(deleteKbTarget)}
        title="确认删除知识库"
        description={`将永久删除知识库「${deleteKbTarget?.name || ''}」及其全部文档和向量索引，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleDeleteKb()}
        onCancel={() => setDeleteKbTarget(null)}
      />

      {/* 删除文档确认框 */}
      <ConfirmDialog
        open={Boolean(deleteDocTarget)}
        title="确认删除文档"
        description={`将永久删除文档「${deleteDocTarget?.title || deleteDocTarget?.file_name || ''}」及其检索分块，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleDeleteDoc()}
        onCancel={() => setDeleteDocTarget(null)}
      />
    </div>
  );
}
