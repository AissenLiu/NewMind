'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  BookOpenText,
  Check,
  Columns2,
  Edit3,
  FileText,
  Focus,
  GitBranch,
  History,
  Link2,
  Loader2,
  MoreHorizontal,
  Network,
  NotebookPen,
  PanelLeft,
  Plus,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import ConfirmDialog from '@/components/ConfirmDialog';
import { openSettingsModal } from '@/components/settings/SettingsModal';
import { getWikiTypeMeta } from '@/components/knowledge/WikiGraphCanvas';
import { registerOverlayEscape } from '@/lib/overlay-stack';

const WikiGraphCanvas = dynamic(() => import('@/components/knowledge/WikiGraphCanvas'), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center text-[12px] text-gray-400">
      <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
      加载知识图谱中...
    </div>
  ),
});
import type {
  EnrichedKnowledgeBase,
  WeKnoraWikiGraphData,
  WeKnoraWikiPage,
  WeKnoraWikiPageRevision,
  WeKnoraWikiStats,
} from '@/lib/weknora/types';

type WikiWorkspacePanelProps = {
  kb: EnrichedKnowledgeBase;
  chatConfigured: boolean;
  preferredView?: 'wiki' | 'graph';
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
  onKbUpdated: () => void;
};

const EMPTY_GRAPH: WeKnoraWikiGraphData = {
  nodes: [],
  edges: [],
  meta: { mode: 'overview', total: 0, returned: 0, truncated: false },
};

const WIKI_LINK_PREFIX = '#newmind-wiki:';

function formatRevisionSource(source?: string): string {
  const s = (source || '').toLowerCase();
  if (s === 'user' || s === 'manual') return '手动编辑';
  if (s === 'revert' || s === 'rollback') return '历史版本恢复';
  return 'AI 自动整理';
}

/**
 * 将 Markdown 正文中的 [[词条]] / [[slug|标题]] 转为可拦截的站内链接（跳过代码块）
 */
function preprocessWikiLinks(markdown: string): string {
  if (!markdown || !markdown.includes('[[')) return markdown;
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg; // 保持代码块原样
      return seg.replace(/\[\[([^\]\n]+)\]\]/g, (_match, inner: string) => {
        const trimmed = inner.trim();
        if (!trimmed) return _match;
        const pipeIdx = trimmed.indexOf('|');
        const target = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
        const label = (pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1) : trimmed).trim();
        return `[${label}](${WIKI_LINK_PREFIX}${encodeURIComponent(target)})`;
      });
    })
    .join('');
}

export default function WikiWorkspacePanel({
  kb,
  chatConfigured,
  preferredView,
  onToast,
  onError,
  onKbUpdated,
}: WikiWorkspacePanelProps) {
  const [loading, setLoading] = useState(true);
  const [wikiEnabled, setWikiEnabled] = useState(Boolean(kb.indexing_strategy?.wiki_enabled));
  const [stats, setStats] = useState<WeKnoraWikiStats | null>(null);
  const [pages, setPages] = useState<WeKnoraWikiPage[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');

  // Layout: split (graph + reader), reader (directory + reader), graph (full canvas)
  const [viewMode, setViewMode] = useState<'split' | 'reader' | 'graph'>(
    preferredView === 'graph' ? 'graph' : 'reader'
  );
  const [showDirectory, setShowDirectory] = useState(preferredView !== 'graph');

  useEffect(() => {
    if (!preferredView) return;
    if (preferredView === 'graph') {
      setViewMode('graph');
      setShowDirectory(false);
    } else {
      setViewMode('reader');
      setShowDirectory(true);
    }
  }, [preferredView]);

  // Graph state
  const [graph, setGraph] = useState<WeKnoraWikiGraphData>(EMPTY_GRAPH);
  const [egoCenter, setEgoCenter] = useState<string | null>(null);

  // Selected page detail & editing
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [pageDetail, setPageDetail] = useState<WeKnoraWikiPage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editContent, setEditContent] = useState('');
  const [savingPage, setSavingPage] = useState(false);
  const [savingToNote, setSavingToNote] = useState(false);

  // Revisions overlay drawer
  const [showRevisions, setShowRevisions] = useState(false);
  const [revisions, setRevisions] = useState<WeKnoraWikiPageRevision[]>([]);
  const [currentVersion, setCurrentVersion] = useState(1);
  const [previewRevision, setPreviewRevision] = useState<WeKnoraWikiPageRevision | null>(null);
  const [revertingVersion, setRevertingVersion] = useState<number | null>(null);

  // Actions busy & menus
  const [enabling, setEnabling] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [rebuildingLinks, setRebuildingLinks] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [updatingConfig, setUpdatingConfig] = useState(false);
  const [confirmDisableWiki, setConfirmDisableWiki] = useState(false);
  const [deletePageTarget, setDeletePageTarget] = useState<WeKnoraWikiPage | null>(null);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);

  // New page modal
  const [showCreatePage, setShowCreatePage] = useState(false);
  const [newPageTitle, setNewPageTitle] = useState('');
  const [newPageType, setNewPageType] = useState('concept');
  const [newPageSummary, setNewPageSummary] = useState('');
  const [newPageContent, setNewPageContent] = useState('');
  const [creatingPage, setCreatingPage] = useState(false);
  const [createPageError, setCreatePageError] = useState<string | null>(null);

  // 搜索输入 300ms 防抖
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // 点击外部关闭设置下拉菜单
  useEffect(() => {
    if (!showSettingsMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(e.target as Node)) {
        setShowSettingsMenu(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [showSettingsMenu]);

  // 切换纯阅读模式时自动打开目录；切回分屏时自动收起以保证图谱与正文宽裕
  const switchViewMode = (next: 'split' | 'reader' | 'graph') => {
    setViewMode(next);
    if (next === 'reader') setShowDirectory(true);
    if (next === 'split') setShowDirectory(false);
  };

  const loadGraph = useCallback(
    async (centerSlug: string | null) => {
      try {
        const qs = new URLSearchParams({
          mode: centerSlug ? 'ego' : 'overview',
          limit: '300',
        });
        if (centerSlug) {
          qs.set('center', centerSlug);
          qs.set('depth', '2');
        }
        const res = await fetch(
          `/api/kb/bases/${encodeURIComponent(kb.id)}/wiki/graph?${qs.toString()}`
        );
        if (res.ok) {
          const data = (await res.json()) as { graph?: WeKnoraWikiGraphData };
          if (data.graph) setGraph(data.graph);
        }
      } catch {}
    },
    [kb.id]
  );

  const loadWikiPagesAndStats = useCallback(
    async (opts?: { silent?: boolean; includeGraph?: boolean; centerOverride?: string | null }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const qs = new URLSearchParams({ page: '1', pageSize: '150' });
        if (debouncedQuery) qs.set('query', debouncedQuery);
        if (typeFilter) qs.set('pageType', typeFilter);

        const res = await fetch(
          `/api/kb/bases/${encodeURIComponent(kb.id)}/wiki?${qs.toString()}`
        );
        const data = (await res.json()) as {
          wikiEnabled?: boolean;
          stats?: WeKnoraWikiStats | null;
          pages?: WeKnoraWikiPage[];
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || '加载 Wiki 失败');

        const enabled = Boolean(data.wikiEnabled);
        setWikiEnabled(enabled);
        setStats(data.stats ?? null);
        const list = data.pages || [];
        setPages(list);

        if (enabled) {
          setSelectedSlug((prev) => {
            if (prev && list.some((p) => p.slug === prev)) return prev;
            return list[0]?.slug ?? null;
          });
          if (opts?.includeGraph) {
            void loadGraph(opts.centerOverride !== undefined ? opts.centerOverride : egoCenter);
          }
        } else {
          setGraph(EMPTY_GRAPH);
          setSelectedSlug(null);
          setPageDetail(null);
        }
      } catch (err) {
        if (!opts?.silent) {
          onError(err instanceof Error ? err.message : '加载 Wiki 失败');
        }
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [kb.id, debouncedQuery, typeFilter, egoCenter, loadGraph, onError]
  );

  // 切换知识库时重置状态并同时拉取词条与图谱
  useEffect(() => {
    setSelectedSlug(null);
    setPageDetail(null);
    setEgoCenter(null);
    setShowRevisions(false);
    setPreviewRevision(null);
    setIsEditing(false);
    setSearchQuery('');
    setDebouncedQuery('');
    setTypeFilter('');
    void loadWikiPagesAndStats({ includeGraph: true, centerOverride: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kb.id]);

  // 搜索词或类型筛选变更时仅刷新词条列表，不重复拉取图谱
  useEffect(() => {
    if (!wikiEnabled) return;
    void loadWikiPagesAndStats({ silent: true, includeGraph: false });
  }, [debouncedQuery, typeFilter, wikiEnabled, loadWikiPagesAndStats]);

  // 后台编译 Wiki 时自动轮询刷新进度、词条与图谱（隐藏页签或编辑词条时暂停）
  const isCompilingActive = Boolean(stats?.is_active || (stats?.pending_tasks ?? 0) > 0);
  useEffect(() => {
    if (!wikiEnabled || !isCompilingActive) return;
    const timer = setInterval(() => {
      if (document.hidden || isEditing) return;
      void loadWikiPagesAndStats({ silent: true, includeGraph: true });
    }, 4500);
    return () => clearInterval(timer);
  }, [wikiEnabled, isCompilingActive, isEditing, loadWikiPagesAndStats]);

  useEffect(() => {
    if (!showCreatePage) return;
    return registerOverlayEscape(() => {
      if (!creatingPage) {
        setShowCreatePage(false);
        setCreatePageError(null);
      }
    });
  }, [showCreatePage, creatingPage]);

  const loadPageDetail = useCallback(
    async (slug: string) => {
      setLoadingPage(true);
      setIsEditing(false);
      setPreviewRevision(null);
      try {
        const res = await fetch(
          `/api/kb/bases/${encodeURIComponent(kb.id)}/wiki/page?slug=${encodeURIComponent(slug)}`
        );
        const data = (await res.json()) as {
          page?: WeKnoraWikiPage;
          revisions?: WeKnoraWikiPageRevision[];
          currentVersion?: number;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || '读取词条详情失败');
        if (data.page) {
          setPageDetail(data.page);
          setEditTitle(data.page.title);
          setEditSummary(data.page.summary || '');
          setEditContent(data.page.content || '');
        }
        setRevisions(data.revisions || []);
        setCurrentVersion(data.currentVersion || data.page?.version || 1);
      } catch (err) {
        onError(err instanceof Error ? err.message : '读取词条失败');
      } finally {
        setLoadingPage(false);
      }
    },
    [kb.id, onError]
  );

  useEffect(() => {
    if (wikiEnabled && selectedSlug) {
      void loadPageDetail(selectedSlug);
    } else {
      setPageDetail(null);
    }
  }, [wikiEnabled, selectedSlug, loadPageDetail]);

  // 在正文 Markdown 中点击 [[双链]] 跳转对应词条
  const handleWikiLinkClick = useCallback(
    (rawTarget: string) => {
      const normalized = rawTarget.trim().toLowerCase();
      if (!normalized) return;

      const matched =
        pages.find((p) => p.slug.toLowerCase() === normalized) ||
        pages.find((p) => p.title.toLowerCase() === normalized) ||
        pages.find((p) =>
          (p.aliases || []).some((a) => a.trim().toLowerCase() === normalized)
        ) ||
        graph.nodes.find(
          (n) => n.slug.toLowerCase() === normalized || n.title.toLowerCase() === normalized
        );

      if (matched) {
        setSelectedSlug(matched.slug);
        if (viewMode === 'graph') setViewMode('split');
        return;
      }

      // 兜底按 slug 直接尝试打开（可能不在当前过滤列表内）
      if (rawTarget.includes('/')) {
        setSelectedSlug(rawTarget.trim());
        return;
      }
      onToast(`未找到对应词条「${rawTarget}」`);
    },
    [pages, graph.nodes, viewMode, onToast]
  );

  const renderedMarkdown = useMemo(
    () => preprocessWikiLinks(pageDetail?.content || '（暂无正文内容）'),
    [pageDetail?.content]
  );

  const markdownComponents = useMemo(
    () => ({
      a: ({
        href,
        children,
        ...props
      }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
        if (href && href.startsWith(WIKI_LINK_PREFIX)) {
          const rawTarget = href.slice(WIKI_LINK_PREFIX.length);
          let target = rawTarget;
          try {
            target = decodeURIComponent(rawTarget);
          } catch {
            // Keep raw target if AI generated an unescaped '%' sequence
          }
          return (
            <button
              type="button"
              onClick={() => handleWikiLinkClick(target)}
              className="inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.2 font-medium text-indigo-700 hover:bg-indigo-100 hover:underline dark:bg-indigo-950/60 dark:text-indigo-300"
            >
              {children}
            </button>
          );
        }
        return (
          <a href={href} target="_blank" rel="noreferrer" {...props}>
            {children}
          </a>
        );
      },
    }),
    [handleWikiLinkClick]
  );

  const handleEnableWiki = async (rebuildExisting: boolean) => {
    setEnabling(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enable', rebuildExisting }),
      });
      const data = (await res.json()) as {
        rebuildTriggered?: boolean;
        rebuildWarning?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '启用自动 Wiki 失败');
      onToast(
        data.rebuildTriggered
          ? '已开启自动 Wiki，正在后台整理文档并生成词条与图谱'
          : '已开启自动 Wiki，后续新增文档将自动生成词条与图谱'
      );
      if (data.rebuildWarning) onError(data.rebuildWarning);
      onKbUpdated();
      await loadWikiPagesAndStats({ includeGraph: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : '启用自动 Wiki 失败');
    } finally {
      setEnabling(false);
    }
  };

  const handleDisableWiki = async () => {
    setConfirmDisableWiki(false);
    setUpdatingConfig(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable' }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || '关闭自动 Wiki 失败');
      }
      setWikiEnabled(false);
      onToast('已关闭该知识库的自动 Wiki（已有词条数据保留，随时可重新开启）');
      onKbUpdated();
    } catch (err) {
      onError(err instanceof Error ? err.message : '关闭自动 Wiki 失败');
    } finally {
      setUpdatingConfig(false);
    }
  };

  const handleChangeGranularity = async (granularity: string) => {
    setShowSettingsMenu(false);
    setUpdatingConfig(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_config',
          extractionGranularity: granularity,
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || '更新词条细致程度失败');
      }
      const label =
        granularity === 'coarse' ? '精简' : granularity === 'fine' ? '详细' : '均衡';
      onToast(`已将词条细致程度设为「${label}」（下次整理生效）`);
      onKbUpdated();
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新词条细致程度失败');
    } finally {
      setUpdatingConfig(false);
    }
  };

  const handleCompileWiki = async () => {
    setCompiling(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'compile' }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || '触发 AI 整理失败');
      onToast('已开始在后台整理 Wiki 与知识图谱，完成后将自动刷新');
      await loadWikiPagesAndStats({ silent: true, includeGraph: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : '触发 AI 整理失败');
    } finally {
      setCompiling(false);
    }
  };

  const handleRebuildLinks = async () => {
    setRebuildingLinks(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rebuild_links' }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || '重新整理词条关联失败');
      }
      onToast('词条关联与知识图谱已更新');
      await loadWikiPagesAndStats({ silent: true, includeGraph: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : '重新整理词条关联失败');
    } finally {
      setRebuildingLinks(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!pageDetail) return;
    setSavingPage(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki/page`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: pageDetail.slug,
          title: editTitle.trim() || pageDetail.title,
          summary: editSummary.trim(),
          content: editContent,
        }),
      });
      const data = (await res.json()) as { page?: WeKnoraWikiPage; error?: string };
      if (!res.ok) throw new Error(data.error || '保存词条失败');
      if (data.page) setPageDetail(data.page);
      setIsEditing(false);
      onToast('词条已保存');
      void loadPageDetail(pageDetail.slug);
      void loadWikiPagesAndStats({ silent: true, includeGraph: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPage(false);
    }
  };

  const handleSaveWikiPageToNote = async () => {
    if (!pageDetail) return;
    setSavingToNote(true);
    try {
      const summaryBlock = pageDetail.summary ? `> ${pageDetail.summary}\n\n` : '';
      const content = `${summaryBlock}${pageDetail.content || ''}\n\n---\n来源：知识库「${kb.name}」Wiki 词条《${pageDetail.title}》`;
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Wiki：${pageDetail.title}`,
          content,
        }),
      });
      if (!res.ok) throw new Error('存入笔记失败');
      onToast('已将当前 Wiki 词条保存至「笔记」');
    } catch (err) {
      onError(err instanceof Error ? err.message : '存入笔记失败');
    } finally {
      setSavingToNote(false);
    }
  };

  const handleCreatePage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPageTitle.trim()) return;
    setCreatingPage(true);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_page',
          title: newPageTitle.trim(),
          page_type: newPageType,
          summary: newPageSummary.trim(),
          content: newPageContent.trim() || `# ${newPageTitle.trim()}\n`,
        }),
      });
      const data = (await res.json()) as { page?: WeKnoraWikiPage; error?: string };
      if (!res.ok) throw new Error(data.error || '创建词条失败');
      setShowCreatePage(false);
      setCreatePageError(null);
      setNewPageTitle('');
      setNewPageSummary('');
      setNewPageContent('');
      onToast('已创建 Wiki 词条');
      await loadWikiPagesAndStats({ silent: true, includeGraph: true });
      if (data.page?.slug) setSelectedSlug(data.page.slug);
    } catch (err) {
      setCreatePageError(err instanceof Error ? err.message : '创建词条失败');
    } finally {
      setCreatingPage(false);
    }
  };

  const handleDeletePage = async () => {
    if (!deletePageTarget) return;
    const slug = deletePageTarget.slug;
    setDeletePageTarget(null);
    try {
      const res = await fetch(
        `/api/kb/bases/${encodeURIComponent(kb.id)}/wiki/page?slug=${encodeURIComponent(slug)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) throw new Error('删除词条失败');
      onToast('词条已删除');
      setSelectedSlug(null);
      setPageDetail(null);
      await loadWikiPagesAndStats({ silent: true, includeGraph: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除词条失败');
    }
  };

  const handlePreviewRevision = async (version: number) => {
    if (!pageDetail) return;
    try {
      const res = await fetch(
        `/api/kb/bases/${encodeURIComponent(kb.id)}/wiki/revert?slug=${encodeURIComponent(pageDetail.slug)}&version=${version}`
      );
      const data = (await res.json()) as { revision?: WeKnoraWikiPageRevision; error?: string };
      if (!res.ok) throw new Error(data.error || '加载版本内容失败');
      if (data.revision) setPreviewRevision(data.revision);
    } catch (err) {
      onError(err instanceof Error ? err.message : '读取版本失败');
    }
  };

  const handleRevertVersion = async (version: number) => {
    if (!pageDetail) return;
    setRevertingVersion(version);
    try {
      const res = await fetch(`/api/kb/bases/${encodeURIComponent(kb.id)}/wiki/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: pageDetail.slug, version }),
      });
      const data = (await res.json()) as { page?: WeKnoraWikiPage; error?: string };
      if (!res.ok) throw new Error(data.error || '恢复历史版本失败');
      onToast(`已恢复至历史版本 v${version}`);
      setPreviewRevision(null);
      await loadPageDetail(pageDetail.slug);
      await loadWikiPagesAndStats({ silent: true, includeGraph: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : '恢复历史版本失败');
    } finally {
      setRevertingVersion(null);
    }
  };

  const pageTypes = useMemo(() => {
    if (!stats?.pages_by_type) return [];
    return Object.entries(stats.pages_by_type)
      .filter(([, cnt]) => cnt > 0)
      .sort((a, b) => b[1] - a[1]);
  }, [stats]);

  const currentGranularity = kb.wiki_config?.extraction_granularity || 'balanced';

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-[12.5px] text-gray-400 gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        加载自动 Wiki 与知识图谱...
      </div>
    );
  }

  if (!wikiEnabled) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 overflow-y-auto">
        <div className="apple-card max-w-xl p-7 space-y-5 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
            <Network className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[16px] font-semibold text-gray-900">
              为「{kb.name}」开启自动 Wiki 与知识图谱
            </h2>
            <p className="text-[12.5px] leading-6 text-gray-500">
              AI 会自动将知识库中的文档整理为结构化 Wiki 词条与知识图谱，方便系统回顾、随时编辑，也可供已连接的 AI 助手查阅。
            </p>
          </div>

          {!chatConfigured && (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50 px-3.5 py-2.5 text-left text-[12px] text-amber-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>开启自动 Wiki 需要先在「设置 → AI 模型」中配置对话模型。</span>
              </div>
              <button
                type="button"
                onClick={() => openSettingsModal('models')}
                className="shrink-0 font-semibold underline hover:text-amber-950 cursor-pointer"
              >
                去配置
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={enabling || !chatConfigured}
              onClick={() => void handleEnableWiki(true)}
              className="apple-btn-primary h-9.5 px-5 text-[12.5px]"
            >
              {enabling ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              开启并整理现有文档
            </button>
            <button
              type="button"
              disabled={enabling || !chatConfigured}
              onClick={() => void handleEnableWiki(false)}
              className="apple-btn-secondary h-9.5 px-4 text-[12.5px]"
            >
              仅开启（仅整理后续新增文档）
            </button>
          </div>
        </div>
      </div>
    );
  }

  const directoryVisible = viewMode !== 'graph' && showDirectory;

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      {/* 顶部 Wiki 状态与控制栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)]/70 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {viewMode !== 'graph' && (
            <button
              type="button"
              onClick={() => setShowDirectory((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors ${
                showDirectory
                  ? 'border-gray-900 bg-gray-900 text-white'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900'
              }`}
              title={showDirectory ? '收起词条目录' : '展开词条目录'}
            >
              <PanelLeft className="h-3.5 w-3.5" />
              目录
            </button>
          )}
          <span className="rounded-lg bg-[var(--surface-subtle)] px-2 py-1 font-medium text-gray-600">
            词条 <b className="tabular-nums text-gray-900">{stats?.total_pages ?? pages.length}</b>
          </span>
          <span className="rounded-lg bg-[var(--surface-subtle)] px-2 py-1 font-medium text-gray-600">
            关联 <b className="tabular-nums text-gray-900">{stats?.total_links ?? graph.edges.length}</b>
          </span>
          {(stats?.orphan_count ?? 0) > 0 && (
            <span className="rounded-lg bg-[var(--surface-subtle)] px-2 py-1 text-gray-500">
              未关联 {stats?.orphan_count}
            </span>
          )}
          {isCompilingActive && (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1 font-medium text-indigo-700">
              <Loader2 className="h-3 w-3 animate-spin" />
              整理生成中{(stats?.pending_tasks ?? 0) > 0 ? `（剩余 ${stats?.pending_tasks}）` : '...'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* 视图切换 */}
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => switchViewMode('split')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
                viewMode === 'split'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              图谱+词条
            </button>
            <button
              type="button"
              onClick={() => switchViewMode('reader')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
                viewMode === 'reader'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500'
              }`}
            >
              <BookOpenText className="h-3.5 w-3.5" />
              纯 Wiki
            </button>
            <button
              type="button"
              onClick={() => switchViewMode('graph')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
                viewMode === 'graph'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              全屏图谱
            </button>
          </div>

          <button
            type="button"
            disabled={compiling}
            onClick={() => void handleCompileWiki()}
            className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
            title={`让 AI 重新整理当前知识库（${kb.knowledge_count ?? 0} 篇文档）并更新词条与图谱`}
          >
            {compiling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            AI 整理更新
          </button>

          <button
            type="button"
            onClick={() => setShowCreatePage(true)}
            className="apple-btn-primary h-7.5 px-2.5 text-[11.5px]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建
          </button>

          {/* 更多设置菜单（重建双链、提取粒度、关闭自动 Wiki） */}
          <div className="relative" ref={settingsMenuRef}>
            <button
              type="button"
              disabled={updatingConfig}
              onClick={() => setShowSettingsMenu((v) => !v)}
              className="apple-btn-secondary h-7.5 px-2 text-[11.5px]"
              title="更多 Wiki 操作与设置"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
            {showSettingsMenu && (
              <div className="absolute right-0 top-9 z-30 w-52 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-1.5 shadow-lg text-[12px]">
                <button
                  type="button"
                  disabled={rebuildingLinks}
                  onClick={() => {
                    setShowSettingsMenu(false);
                    void handleRebuildLinks();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                >
                  <Link2 className="h-3.5 w-3.5 text-gray-400" />
                  重新整理词条关联
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowSettingsMenu(false);
                    void loadWikiPagesAndStats({ silent: true, includeGraph: true });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-gray-400" />
                  刷新 Wiki 与图谱
                </button>
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <div className="px-2.5 py-1 text-[10.5px] font-medium text-gray-400">
                  词条细致程度
                </div>
                {[
                  { value: 'coarse', label: '精简（聚焦核心主题）' },
                  { value: 'balanced', label: '均衡（默认推荐）' },
                  { value: 'fine', label: '详细（拆解更多细节）' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void handleChangeGranularity(opt.value)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-subtle)]"
                  >
                    <span>{opt.label}</span>
                    {currentGranularity === opt.value && (
                      <Check className="h-3.5 w-3.5 text-indigo-600" />
                    )}
                  </button>
                ))}
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <button
                  type="button"
                  onClick={() => {
                    setShowSettingsMenu(false);
                    setConfirmDisableWiki(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-600 hover:bg-red-50"
                >
                  <PowerOff className="h-3.5 w-3.5" />
                  关闭自动 Wiki
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 主体区域 */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* 可折叠词条目录 */}
        {directoryVisible && (
          <aside className="flex w-[228px] shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--surface-shell)]/40">
            <div className="p-2.5 space-y-2 border-b border-[var(--border-hairline)]">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索 Wiki 词条..."
                  className="apple-input h-8 pl-8 pr-2.5 text-[12px]"
                />
              </div>
              {pageTypes.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setTypeFilter('')}
                    className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                      typeFilter === ''
                        ? 'bg-gray-900 text-white'
                        : 'bg-[var(--surface-subtle)] text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    全部
                  </button>
                  {pageTypes.map(([t, cnt]) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTypeFilter(typeFilter === t ? '' : t)}
                      className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                        typeFilter === t
                          ? 'bg-gray-900 text-white'
                          : 'bg-[var(--surface-subtle)] text-gray-500 hover:text-gray-900'
                      }`}
                    >
                      {getWikiTypeMeta(t).label} {cnt}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {pages.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-control)] p-4 text-center text-[12px] text-gray-400 space-y-2">
                  <div>
                    {isCompilingActive
                      ? '正在整理首批 Wiki 词条，请稍候...'
                      : '暂无匹配 Wiki 词条'}
                  </div>
                  {!isCompilingActive && !debouncedQuery && !typeFilter && (
                    <button
                      type="button"
                      onClick={() => void handleCompileWiki()}
                      className="apple-btn-secondary h-7 px-2.5 text-[11px]"
                    >
                      立即整理现有文档
                    </button>
                  )}
                </div>
              ) : (
                pages.map((p) => {
                  const active = p.slug === selectedSlug;
                  const meta = getWikiTypeMeta(p.page_type);
                  return (
                    <button
                      key={p.slug}
                      type="button"
                      onClick={() => setSelectedSlug(p.slug)}
                      className={`w-full rounded-xl px-2.5 py-2 text-left transition-colors ${
                        active
                          ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                          : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[12.5px] font-medium truncate">{p.title}</span>
                        <span
                          className={`shrink-0 rounded border px-1 py-0.2 text-[9.5px] font-medium ${meta.pill}`}
                        >
                          {meta.label}
                        </span>
                      </div>
                      {p.summary && (
                        <p className="mt-0.5 text-[11px] text-gray-400 line-clamp-2 leading-snug">
                          {p.summary}
                        </p>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* 图谱画布区 */}
        {(viewMode === 'graph' || viewMode === 'split') && (
          <div
            className={`${
              viewMode === 'graph' ? 'flex-1' : 'w-[45%] min-w-[280px]'
            } p-3 min-h-0 flex flex-col`}
          >
            <WikiGraphCanvas
              graph={graph}
              selectedSlug={selectedSlug}
              egoCenter={egoCenter}
              onSelectNode={(slug) => {
                setSelectedSlug(slug);
                if (viewMode === 'graph') setViewMode('split');
              }}
              onFocusEgo={(center) => {
                setEgoCenter(center);
                void loadGraph(center);
              }}
            />
          </div>
        )}

        {/* Wiki 词条阅读/编辑区 + 覆盖式版本抽屉 */}
        {viewMode !== 'graph' && (
          <div className="relative flex-1 min-w-0 flex flex-col overflow-hidden border-l border-[var(--border-hairline)]">
            {loadingPage ? (
              <div className="flex flex-1 items-center justify-center text-[12.5px] text-gray-400 gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                读取词条...
              </div>
            ) : !pageDetail ? (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[12.5px] text-gray-400 space-y-2">
                <BookOpenText className="h-7 w-7 opacity-40" />
                <div>
                  {pages.length > 0
                    ? '点击知识图谱中的词条或展开左上角「目录」查看内容'
                    : '点击上方「AI 整理更新」从知识库文档自动生成 Wiki，或手动「新建」'}
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {/* 词条头 */}
                <div className="flex flex-wrap items-start justify-between gap-2.5 border-b border-[var(--border-hairline)] pb-3.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[17px] font-bold tracking-[-0.02em] text-gray-900">
                        {pageDetail.title}
                      </h2>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${
                          getWikiTypeMeta(pageDetail.page_type).pill
                        }`}
                      >
                        {getWikiTypeMeta(pageDetail.page_type).label}
                      </span>
                      <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-mono text-gray-500">
                        v{pageDetail.version || currentVersion}
                      </span>
                    </div>
                    {pageDetail.aliases && pageDetail.aliases.length > 0 && (
                      <div className="text-[11px] text-gray-400 truncate">
                        别名：{pageDetail.aliases.join(' / ')}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEgoCenter(pageDetail.slug);
                        void loadGraph(pageDetail.slug);
                        if (viewMode === 'reader') switchViewMode('split');
                      }}
                      className="apple-btn-secondary h-7.5 px-2 text-[11.5px]"
                      title="在知识图谱中只看相关词条"
                    >
                      <Focus className="h-3.5 w-3.5" />
                      只看相关
                    </button>
                    <button
                      type="button"
                      disabled={savingToNote}
                      onClick={() => void handleSaveWikiPageToNote()}
                      className="apple-btn-secondary h-7.5 px-2 text-[11.5px]"
                      title="将当前 Wiki 词条另存为笔记"
                    >
                      {savingToNote ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <NotebookPen className="h-3.5 w-3.5" />
                      )}
                      存笔记
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditing((prev) => {
                          if (prev && pageDetail) {
                            setEditTitle(pageDetail.title);
                            setEditSummary(pageDetail.summary || '');
                            setEditContent(pageDetail.content || '');
                          }
                          return !prev;
                        });
                      }}
                      className="apple-btn-secondary h-7.5 px-2 text-[11.5px]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      {isEditing ? '取消' : '编辑'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowRevisions((v) => !v);
                        setPreviewRevision(null);
                      }}
                      className={`apple-btn-secondary h-7.5 px-2 text-[11.5px] ${
                        showRevisions ? 'bg-gray-900 text-white border-gray-900' : ''
                      }`}
                    >
                      <History className="h-3.5 w-3.5" />
                      版本({revisions.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletePageTarget(pageDetail)}
                      className="flex h-7.5 w-7.5 items-center justify-center rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-600"
                      title="删除词条"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* 正文 / 编辑器 / 历史版本预览 */}
                {previewRevision ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-[12px] text-amber-800">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <GitBranch className="h-3.5 w-3.5" />
                        正在预览历史版本 v{previewRevision.version}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={revertingVersion !== null}
                          onClick={() => void handleRevertVersion(previewRevision.version)}
                          className="apple-btn-primary h-7 px-2.5 text-[11.5px]"
                        >
                          {revertingVersion === previewRevision.version ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3 w-3" />
                          )}
                          恢复此版本
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewRevision(null)}
                          className="apple-btn-secondary h-7 px-2.5 text-[11.5px]"
                        >
                          返回当前版
                        </button>
                      </div>
                    </div>
                    <div className="prose prose-sm max-w-none text-gray-800">
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                        {preprocessWikiLinks(previewRevision.content || '（该版本无正文）')}
                      </ReactMarkdown>
                    </div>
                  </div>
                ) : isEditing ? (
                  <div className="space-y-3">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="词条标题"
                      className="apple-input h-9 text-[13px] font-semibold"
                    />
                    <input
                      type="text"
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      placeholder="一句话摘要"
                      className="apple-input h-8.5 text-[12px]"
                    />
                    <textarea
                      rows={14}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="apple-input font-mono text-[12.5px] leading-relaxed py-2.5"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setIsEditing(false)}
                        className="apple-btn-secondary h-8.5 px-3.5 text-[12px]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingPage}
                        onClick={() => void handleSaveEdit()}
                        className="apple-btn-primary h-8.5 px-4 text-[12px]"
                      >
                        {savingPage ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        保存修改
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {pageDetail.summary && (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-[12.5px] text-gray-600 leading-relaxed">
                        {pageDetail.summary}
                      </div>
                    )}

                    <div className="prose prose-sm max-w-none text-gray-800">
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                        {renderedMarkdown}
                      </ReactMarkdown>
                    </div>

                    {/* 关联词条（出链 & 反向链接）与来源文档 */}
                    <div className="border-t border-[var(--border-hairline)] pt-4 space-y-3 text-[12px]">
                      {pageDetail.out_links && pageDetail.out_links.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11.5px] font-medium text-gray-500">
                            文中提到的词条（{pageDetail.out_links.length}）
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {pageDetail.out_links.map((slug) => {
                              const target = pages.find((p) => p.slug === slug);
                              return (
                                <button
                                  key={slug}
                                  type="button"
                                  onClick={() => setSelectedSlug(slug)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 text-[11.5px] text-gray-700 hover:border-gray-400 hover:text-gray-900"
                                >
                                  <Link2 className="h-3 w-3 text-gray-400" />
                                  {target?.title || slug}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {pageDetail.in_links && pageDetail.in_links.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11.5px] font-medium text-gray-500">
                            提到本词条的其他词条（{pageDetail.in_links.length}）
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {pageDetail.in_links.map((slug) => (
                              <button
                                key={slug}
                                type="button"
                                onClick={() => setSelectedSlug(slug)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 text-[11.5px] text-gray-700 hover:border-gray-400 hover:text-gray-900"
                              >
                                <Link2 className="h-3 w-3 text-indigo-400" />
                                {pageDetail.in_link_titles?.[slug] ||
                                  pages.find((p) => p.slug === slug)?.title ||
                                  slug}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {pageDetail.source_refs && pageDetail.source_refs.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11.5px] font-medium text-gray-500">
                            归纳来源文档（{pageDetail.source_refs.length}）
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {pageDetail.source_refs.map((ref, idx) => {
                              const parts = ref.split('|');
                              const label = parts.length > 1 ? parts.slice(1).join('|') : ref;
                              return (
                                <span
                                  key={`${ref}-${idx}`}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-gray-500"
                                >
                                  <FileText className="h-3 w-3" />
                                  {label}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 覆盖式版本历史抽屉，不挤压正文阅读宽度 */}
            {showRevisions && pageDetail && (
              <aside className="absolute inset-y-0 right-0 z-20 flex w-[min(264px,100%)] flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-xl">
                <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3.5 py-2.5">
                  <span className="text-[12px] font-semibold text-gray-800">版本历史</span>
                  <button
                    type="button"
                    onClick={() => setShowRevisions(false)}
                    className="text-gray-400 hover:text-gray-800"
                    aria-label="关闭版本历史"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 text-[11.5px]">
                    <div className="font-semibold text-emerald-800">
                      v{currentVersion}（当前版本）
                    </div>
                    <div className="text-[10.5px] text-emerald-700/80 mt-0.5">
                      来源：{formatRevisionSource(pageDetail.last_edit_source)}
                    </div>
                  </div>
                  {revisions.length === 0 ? (
                    <div className="py-6 text-center text-[11.5px] text-gray-400">
                      暂无更早的历史版本
                    </div>
                  ) : (
                    revisions.map((rev) => (
                      <div
                        key={rev.id || rev.version}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5 space-y-1.5 text-[11.5px]"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-gray-800">
                            v{rev.version}
                          </span>
                          <span className="text-[10px] text-gray-400">
                            {formatRevisionSource(rev.edit_source)}
                          </span>
                        </div>
                        {rev.edited_at && (
                          <div className="text-[10.5px] text-gray-400">
                            {new Date(rev.edited_at).toLocaleString()}
                          </div>
                        )}
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() => void handlePreviewRevision(rev.version)}
                            className="apple-btn-secondary h-6 px-2 text-[10.5px]"
                          >
                            预览
                          </button>
                          <button
                            type="button"
                            disabled={revertingVersion !== null}
                            onClick={() => void handleRevertVersion(rev.version)}
                            className="apple-btn-secondary h-6 px-2 text-[10.5px]"
                          >
                            恢复
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </aside>
            )}
          </div>
        )}
      </div>

      {/* 手动新建词条弹窗 */}
      {showCreatePage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
          onClick={() => {
            if (!creatingPage) {
              setShowCreatePage(false);
              setCreatePageError(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="新建 Wiki 词条"
            className="apple-sheet animate-apple-sheet w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-gray-900">新建 Wiki 词条</h3>
              <button
                type="button"
                onClick={() => {
                  setShowCreatePage(false);
                  setCreatePageError(null);
                }}
                className="text-gray-400 hover:text-gray-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {createPageError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:text-red-400">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="flex-1">{createPageError}</span>
              </div>
            )}
            <form onSubmit={handleCreatePage} className="space-y-3">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-2">
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    词条标题
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={newPageTitle}
                    onChange={(e) => setNewPageTitle(e.target.value)}
                    placeholder="例如：产品发布流程"
                    className="apple-input h-9 text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    类型
                  </label>
                  <select
                    value={newPageType}
                    onChange={(e) => setNewPageType(e.target.value)}
                    className="apple-input h-9 text-[12.5px]"
                  >
                    <option value="concept">概念</option>
                    <option value="entity">实体</option>
                    <option value="summary">摘要</option>
                    <option value="synthesis">综述</option>
                    <option value="comparison">对比</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                  一句话摘要（可选）
                </label>
                <input
                  type="text"
                  value={newPageSummary}
                  onChange={(e) => setNewPageSummary(e.target.value)}
                  placeholder="简要描述该词条涵盖的核心知识"
                  className="apple-input h-8.5 text-[12px]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                  Markdown 正文
                </label>
                <textarea
                  rows={7}
                  value={newPageContent}
                  onChange={(e) => setNewPageContent(e.target.value)}
                  placeholder="支持标准 Markdown 及 [[词条名]] 关联..."
                  className="apple-input font-mono text-[12px] py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreatePage(false)}
                  className="apple-btn-secondary h-8.5 px-3.5 text-[12px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creatingPage || !newPageTitle.trim()}
                  className="apple-btn-primary h-8.5 px-4 text-[12px]"
                >
                  {creatingPage && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  创建词条
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 删除词条二次确认 */}
      <ConfirmDialog
        open={Boolean(deletePageTarget)}
        title="确认删除 Wiki 词条"
        description={`将删除词条「${deletePageTarget?.title || ''}」及其词条连线，此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void handleDeletePage()}
        onCancel={() => setDeletePageTarget(null)}
      />

      {/* 关闭自动 Wiki 二次确认 */}
      <ConfirmDialog
        open={confirmDisableWiki}
        title="关闭自动 Wiki"
        description={`关闭后「${kb.name}」新上传的文档将不再自动整理生成 Wiki 词条（已有词条会保留，随时可重新开启）。`}
        confirmLabel="确认关闭"
        onConfirm={() => void handleDisableWiki()}
        onCancel={() => setConfirmDisableWiki(false)}
      />
    </div>
  );
}
