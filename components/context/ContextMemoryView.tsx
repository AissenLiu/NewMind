'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Archive,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCheck,
  Download,
  FolderGit2,
  Globe,
  Layers,
  Loader2,
  Network,
  NotebookPen,
  Pin,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  AGENT_SOURCE_META,
  type AgentSourceType,
  type BrainMemoryRecord,
  type BrainProjectSummary,
  type BrainPromotionSuggestion,
  type BrainSettingsRecord,
  type MemoryKind,
  type MemorySourceLayer,
} from '@/lib/brain/types';
import type { ContextGraphResponse } from '@/lib/brain/graph';
import ContextGraphCanvas from '@/components/context/ContextGraphCanvas';
import ContextWikiView from '@/components/context/ContextWikiView';

const SOURCE_LAYER_LABEL: Record<MemorySourceLayer, string> = {
  tasks: '待办',
  notes: '笔记',
  kb: '知识库',
  sessions: 'AI 会话',
  manual: '手动',
  agent: 'Agent',
  imported: '导入',
};

const LOCAL_AGENTS: Array<Exclude<AgentSourceType, 'web_import'>> = [
  'antigravity',
  'workbuddy',
  'claude_code',
  'codex',
  'cursor',
  'codebuddy',
  'opencode',
  'cline',
];

const LOOKBACK_OPTIONS = [
  { value: -1, label: '全部历史' },
  { value: 90, label: '最近 90 天' },
  { value: 30, label: '最近 30 天' },
  { value: 7, label: '最近 7 天' },
];

const KIND_OPTIONS: MemoryKind[] = [
  'rule',
  'preference',
  'profile',
  'procedure',
  'fact',
  'episode',
  'reference',
];

const KIND_LABEL: Record<MemoryKind, string> = {
  profile: '画像',
  rule: '规则',
  preference: '习惯',
  procedure: '流程',
  fact: '项目',
  reference: '索引',
  episode: '决策',
};

type StatusTab = 'active' | 'candidate' | 'archived';
type MainViewMode = 'list' | 'graph' | 'wiki';

export default function ContextMemoryView() {
  const searchParams = useSearchParams();
  const initialTab = searchParams.get('tab') === 'inbox' ? 'candidate' : 'active';
  const viewParamInit = searchParams.get('view');
  const initialView: MainViewMode =
    viewParamInit === 'graph' ? 'graph' : viewParamInit === 'wiki' ? 'wiki' : 'list';
  const inspectorTextRef = useRef<HTMLTextAreaElement | null>(null);

  const [viewMode, setViewMode] = useState<MainViewMode>(initialView);
  const [statusTab, setStatusTab] = useState<StatusTab>(initialTab);
  const [selectedProject, setSelectedProject] = useState<string>('all');
  const [kindFilter, setKindFilter] = useState<MemoryKind | 'all'>('all');
  const [sourceFilter, setSourceFilter] = useState<MemorySourceLayer | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [graphData, setGraphData] = useState<ContextGraphResponse | null>(null);
  const [loadingGraph, setLoadingGraph] = useState(false);

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);
  const [memories, setMemories] = useState<BrainMemoryRecord[]>([]);
  const [candidateCount, setCandidateCount] = useState(0);
  const [promotions, setPromotions] = useState<BrainPromotionSuggestion[]>([]);
  const [latestDream, setLatestDream] = useState<{
    id: string;
    summary: string;
    undone: boolean;
    change_count: number;
  } | null>(null);

  // Selected memory for right inspector
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftWhy, setDraftWhy] = useState('');
  const [draftKind, setDraftKind] = useState<MemoryKind>('fact');
  const [draftProject, setDraftProject] = useState('global');
  const [savingDraft, setSavingDraft] = useState(false);

  // New memory modal
  const [showCreate, setShowCreate] = useState(false);
  const [newText, setNewText] = useState('');
  const [newWhy, setNewWhy] = useState('');
  const [newKind, setNewKind] = useState<MemoryKind>('rule');
  const [newProject, setNewProject] = useState('global');
  const [newPinned, setNewPinned] = useState(false);
  const [creating, setCreating] = useState(false);

  const [tidying, setTidying] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lakeSettings, setLakeSettings] = useState<BrainSettingsRecord | null>(null);
  const [importingExt, setImportingExt] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [ovRes, memRes, setRes] = await Promise.all([
        fetch('/api/brain/overview'),
        fetch(`/api/brain/memories?status=${statusTab}&limit=400`),
        fetch('/api/brain/settings'),
      ]);
      if (ovRes.ok) {
        const ov = await ovRes.json();
        setProjects(ov.projects || []);
        setCandidateCount(Number(ov.counts?.candidateMemories || 0));
        setPromotions(ov.promotions || []);
        setLatestDream(ov.latestDream || null);
      }
      if (memRes.ok) {
        const m = await memRes.json();
        setMemories(m.memories || []);
      }
      if (setRes.ok) {
        setLakeSettings((await setRes.json()) as BrainSettingsRecord);
      }
    } finally {
      setLoading(false);
    }
  }, [statusTab]);

  const loadGraph = useCallback(async () => {
    setLoadingGraph(true);
    try {
      const res = await fetch('/api/brain/graph');
      if (res.ok) {
        setGraphData((await res.json()) as ContextGraphResponse);
      }
    } finally {
      setLoadingGraph(false);
    }
  }, []);

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    const viewParam = searchParams.get('view');
    if (tabParam === 'inbox') {
      setStatusTab('candidate');
      setViewMode('list');
    } else if (viewParam === 'graph') {
      setViewMode('graph');
    } else if (viewParam === 'wiki') {
      setViewMode('wiki');
    }
  }, [searchParams]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (viewMode === 'graph') {
      void loadGraph();
    }
  }, [viewMode, loadGraph]);

  const projectNameMap = useMemo(() => {
    const map = new Map<string, string>();
    map.set('global', '通用');
    for (const p of projects) {
      map.set(p.project_key, p.project_key === 'global' ? '通用' : p.name);
    }
    return map;
  }, [projects]);

  const filtered = useMemo(() => {
    return memories.filter((m) => {
      if (selectedProject !== 'all' && m.project_key !== selectedProject) return false;
      if (kindFilter !== 'all' && m.kind !== kindFilter) return false;
      if (sourceFilter !== 'all' && m.source_layer !== sourceFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hay = `${m.text} ${m.why} ${m.tags.join(' ')} ${m.project_key} ${m.project_name} ${m.source_title}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [memories, selectedProject, kindFilter, sourceFilter, searchQuery]);

  const selectedMemory = useMemo(
    () => memories.find((m) => m.id === selectedId) ?? null,
    [memories, selectedId]
  );

  const selectMemory = useCallback((mem: BrainMemoryRecord) => {
    setSelectedId(mem.id);
    setDraftText(mem.text);
    setDraftWhy(mem.why);
    setDraftKind(mem.kind);
    setDraftProject(mem.project_key);
  }, []);

  // 键盘流高速分诊（↑/↓ 切换，待确认模式支持 Enter 批准 / P 批准并置顶 / E 聚焦编辑 / X 忽略进黑名单）
  useEffect(() => {
    if (viewMode !== 'list' || showCreate || settingsOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (filtered.length === 0) return;

      const curIdx = filtered.findIndex((m) => m.id === selectedId);

      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        const next = filtered[curIdx < 0 ? 0 : Math.min(filtered.length - 1, curIdx + 1)];
        if (next) selectMemory(next);
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        const prev = filtered[curIdx <= 0 ? 0 : curIdx - 1];
        if (prev) selectMemory(prev);
        return;
      }

      const current = curIdx >= 0 ? filtered[curIdx] : null;
      if (!current) return;

      if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        inspectorTextRef.current?.focus();
        return;
      }

      if (statusTab !== 'candidate') return;

      const nextAfterRemove = filtered[curIdx + 1] ?? filtered[curIdx - 1] ?? null;

      if (e.key === 'Enter') {
        e.preventDefault();
        void fetch(`/api/brain/memories/${current.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'active' }),
        }).then(async (res) => {
          if (res.ok) {
            if (nextAfterRemove) selectMemory(nextAfterRemove);
            else setSelectedId(null);
            await refresh();
            notify('已批准保留');
          }
        });
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        void fetch(`/api/brain/memories/${current.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'active', is_pinned: true }),
        }).then(async (res) => {
          if (res.ok) {
            if (nextAfterRemove) selectMemory(nextAfterRemove);
            else setSelectedId(null);
            await refresh();
            notify('已批准并置顶');
          }
        });
      } else if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        void fetch(`/api/brain/memories/${current.id}?dismiss=1`, { method: 'DELETE' }).then(
          async (res) => {
            if (res.ok) {
              if (nextAfterRemove) selectMemory(nextAfterRemove);
              else setSelectedId(null);
              await refresh();
              notify('已忽略并加入防重复黑名单');
            }
          }
        );
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, showCreate, settingsOpen, filtered, selectedId, statusTab, selectMemory, refresh, notify]);

  const handleApproveAllCandidates = async () => {
    if (statusTab !== 'candidate' || filtered.length === 0) return;
    if (!window.confirm(`确定批量批准当前显示的 ${filtered.length} 条待确认记忆吗？`)) return;
    for (const mem of filtered) {
      await fetch(`/api/brain/memories/${mem.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      });
    }
    setSelectedId(null);
    await refresh();
    notify(`已批量批准 ${filtered.length} 条记忆`);
  };

  const handleSaveInspector = async () => {
    if (!selectedMemory || !draftText.trim()) return;
    try {
      setSavingDraft(true);
      const res = await fetch(`/api/brain/memories/${selectedMemory.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: draftText.trim(),
          why: draftWhy.trim(),
          kind: draftKind,
          project_key: draftProject,
          project_name: draftProject === 'global' ? '' : projectNameMap.get(draftProject) || '',
        }),
      });
      if (!res.ok) throw new Error('保存失败');
      await refresh();
      notify('已保存');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingDraft(false);
    }
  };

  const handlePatch = async (id: string, patch: Record<string, unknown>, msg: string) => {
    const res = await fetch(`/api/brain/memories/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      await refresh();
      notify(msg);
    }
  };

  const handleDelete = async (id: string, dismiss = false) => {
    const res = await fetch(`/api/brain/memories/${id}${dismiss ? '?dismiss=1' : ''}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      if (selectedId === id) setSelectedId(null);
      await refresh();
      notify(dismiss ? '已忽略' : '已删除');
    }
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newText.trim()) return;
    try {
      setCreating(true);
      const res = await fetch('/api/brain/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: newText.trim(),
          why: newWhy.trim(),
          kind: newKind,
          project_key: newProject,
          project_name: newProject === 'global' ? '' : projectNameMap.get(newProject) || '',
          scope: newProject === 'global' ? 'global' : 'project',
          is_pinned: newPinned,
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.error || '创建失败');
      }
      setNewText('');
      setNewWhy('');
      setNewPinned(false);
      setShowCreate(false);
      setStatusTab('active');
      await refresh();
      notify('已添加到记忆库');
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建失败');
    } finally {
      setCreating(false);
    }
  };

  const handleArchiveProject = async (projectKey: string, name: string) => {
    if (projectKey === 'global') return;
    if (!window.confirm(`确定归档项目「${name}」下的全部活跃记忆吗？归档后可在「已归档」随时恢复。`)) {
      return;
    }
    const res = await fetch('/api/brain/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'archive_project', projectKey }),
    });
    if (res.ok) {
      const json = await res.json();
      if (selectedProject === projectKey) setSelectedProject('all');
      await refresh();
      notify(`已归档「${name}」下 ${json.archivedCount ?? 0} 条记忆`);
    }
  };

  const handleTidy = async () => {
    try {
      setTidying(true);
      const res = await fetch('/api/brain/dream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run' }),
      });
      const json = await res.json();
      await refresh();
      notify(json.summary || '整理完成');
    } finally {
      setTidying(false);
    }
  };

  const handleUndoTidy = async () => {
    const res = await fetch('/api/brain/dream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'undo' }),
    });
    const json = await res.json();
    await refresh();
    notify(json.summary || '已撤销整理');
  };

  const handlePromoteGlobal = async (memoryIds: string[]) => {
    await fetch('/api/brain/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'promote_global', memoryIds }),
    });
    await refresh();
    notify('已设为全局通用');
  };

  const patchLakeSettings = async (patch: Record<string, unknown>, msg?: string) => {
    const res = await fetch('/api/brain/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setLakeSettings((await res.json()) as BrainSettingsRecord);
      if (msg) notify(msg);
    }
  };

  const handleImportExt = async (action: 'import_magpie' | 'import_claudemem') => {
    try {
      setImportingExt(action);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '导入失败');
      await refresh();
      notify(
        !json.foundDir && !json.foundDb
          ? '本机未检测到对应目录'
          : `已导入 ${json.imported} 条记忆（跳过 ${json.skipped}）`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingExt(null);
    }
  };

  const handlePromoteNote = async (id: string) => {
    const res = await fetch(`/api/brain/memories/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'promote_note' }),
    });
    if (res.ok) {
      const json = await res.json();
      await refresh();
      notify(`已转为笔记「${json.noteTitle}」`);
    }
  };

  return (
    <div className="flex h-full w-full min-w-0 bg-[var(--surface-canvas)] overflow-hidden">
      {/* 左栏：One Brain 轻量项目筛选（无需手动建空间，项目由会话与代码库自动识别） */}
      {viewMode === 'list' && (
      <aside className="w-[205px] shrink-0 border-r border-[var(--border-hairline)] bg-[var(--surface-inspector)] flex flex-col overflow-hidden">
        <div className="h-14 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
          <span className="text-[12px] font-medium text-gray-500">项目筛选</span>
          <span className="font-mono text-[10.5px] text-gray-400">One Brain</span>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          <button
            type="button"
            onClick={() => setSelectedProject('all')}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[12.5px] transition-colors ${
              selectedProject === 'all'
                ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-medium'
                : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <Layers className="h-3.5 w-3.5 text-gray-400" />
              全部
            </span>
            <span className="font-mono text-[11px] text-gray-400 tabular-nums">{memories.length}</span>
          </button>

          {projects.map((proj) => {
            const active = selectedProject === proj.project_key;
            const isGlobal = proj.project_key === 'global';
            return (
              <div
                key={proj.project_key}
                className={`group flex items-center rounded-lg transition-colors ${
                  active
                    ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-medium'
                    : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedProject(proj.project_key)}
                  className="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-1.5 text-[12.5px]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {isGlobal ? (
                      <Globe className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                    ) : (
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                    )}
                    <span className="truncate">{isGlobal ? '通用' : proj.name}</span>
                  </span>
                  <span className="font-mono text-[11px] text-gray-400 tabular-nums shrink-0">
                    {statusTab === 'candidate' ? proj.candidate_count ?? 0 : proj.memory_count ?? 0}
                  </span>
                </button>
                {!isGlobal && proj.memory_count > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleArchiveProject(proj.project_key, proj.name)}
                    title={`一键归档「${proj.name}」的旧记忆`}
                    className="hidden group-hover:flex h-6 w-6 mr-1 items-center justify-center rounded text-gray-400 hover:text-gray-900 shrink-0"
                  >
                    <Archive className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </aside>
      )}

      {/* 中栏：记忆与技能列表 / 全局知识图谱 */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {/* 湖区双视角切换：记忆与技能 | 知识图谱 */}
            <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[12px] shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'list'
                    ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                记忆列表
              </button>
              <button
                type="button"
                onClick={() => setViewMode('graph')}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'graph'
                    ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                <Network className="h-3.5 w-3.5" />
                知识图谱
              </button>
              <button
                type="button"
                onClick={() => setViewMode('wiki')}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'wiki'
                    ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                个人百科
              </button>
            </div>

            {toast && <span className="text-[11.5px] text-gray-400 truncate">· {toast}</span>}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {viewMode === 'list' && latestDream && !latestDream.undone && latestDream.change_count > 0 && (
              <button
                type="button"
                onClick={handleUndoTidy}
                title="撤销上次整理"
                className="apple-btn-secondary h-7.5 px-2.5 text-[12px]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
            {viewMode === 'list' && (
              <button
                type="button"
                onClick={handleTidy}
                disabled={tidying}
                title="去重整理"
                className="apple-btn-secondary h-7.5 px-2.5 text-[12px]"
              >
                {tidying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                整理
              </button>
            )}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="Context Lake 核心设置"
              className="apple-btn-secondary h-7.5 px-2.5 text-[12px]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              湖区设置
            </button>
            <button
              type="button"
              onClick={() => {
                setNewProject(selectedProject === 'all' ? 'global' : selectedProject);
                setShowCreate(true);
              }}
              className="apple-btn-primary h-7.5 px-2.5 text-[12px]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建
            </button>
          </div>
        </header>

        {/* 二级筛选条（仅列表模式，所有筛选控件在任意桌面宽度均可见、不拥挤） */}
        {viewMode === 'list' && (
          <div className="px-5 py-2 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[11.5px]">
              {[
                { id: 'active' as StatusTab, label: '生效中' },
                { id: 'candidate' as StatusTab, label: '待确认', count: candidateCount },
                { id: 'archived' as StatusTab, label: '已归档' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setStatusTab(t.id);
                    setSelectedId(null);
                  }}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                    statusTab === t.id
                      ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                      : 'text-gray-500 hover:text-gray-900'
                  }`}
                >
                  <span>{t.label}</span>
                  {typeof t.count === 'number' && t.count > 0 && (
                    <span className="inline-flex h-1.5 w-1.5 rounded-full bg-amber-500" />
                  )}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="relative w-40">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="筛选内容..."
                  className="apple-input h-7 pl-8 pr-2 text-[11.5px]"
                />
              </div>

              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value as MemorySourceLayer | 'all')}
                className="apple-input h-7 w-24 text-[11.5px]"
              >
                <option value="all">全部来源</option>
                <option value="notes">来自笔记</option>
                <option value="kb">来自知识库</option>
                <option value="tasks">来自待办</option>
                <option value="sessions">来自会话</option>
                <option value="manual">手动创建</option>
              </select>

              <select
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as MemoryKind | 'all')}
                className="apple-input h-7 w-22 text-[11.5px]"
              >
                <option value="all">全部类型</option>
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* 主内容区：图谱画布 OR 个人百科 OR 精简记忆列表 */}
        {viewMode === 'graph' ? (
          <ContextGraphCanvas
            graph={graphData}
            loading={loadingGraph}
            onRefresh={() => void loadGraph()}
          />
        ) : viewMode === 'wiki' ? (
          <ContextWikiView onNotify={notify} />
        ) : (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {statusTab === 'candidate' && filtered.length > 0 && (
            <div className="px-5 py-2 border-b border-[var(--border-hairline)] bg-amber-500/5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] shrink-0">
              <span className="text-gray-600 font-mono">
                键盘流分诊：↑/↓ 切换 · Enter 批准 · P 批准并置顶 · E 编辑 · X 忽略
              </span>
              <button
                type="button"
                onClick={() => void handleApproveAllCandidates()}
                className="inline-flex items-center gap-1 font-medium text-gray-800 hover:text-gray-900"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                批量批准 ({filtered.length})
              </button>
            </div>
          )}
        <div className="flex-1 overflow-y-auto">
          {/* 晋升建议条（仅在待确认 tab 且存在建议时出现） */}
          {statusTab === 'candidate' && promotions.length > 0 && (
            <div className="border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-5 py-3 space-y-2">
              <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-gray-400">
                整理建议
              </div>
              {promotions.slice(0, 3).map((sug) => (
                <div key={sug.id} className="flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="truncate text-gray-700">{sug.preview_text}</span>
                  <button
                    type="button"
                    onClick={() =>
                      sug.type === 'to_global'
                        ? handlePromoteGlobal(sug.memory_ids)
                        : handlePromoteNote(sug.memory_ids[0])
                    }
                    className="inline-flex items-center gap-1 shrink-0 text-[11.5px] font-medium text-gray-900 hover:underline"
                  >
                    {sug.type === 'to_global' ? '设为全局' : '转为笔记'}
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {loading ? (
            <div className="flex h-48 items-center justify-center text-gray-400">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center text-center px-6">
              <p className="text-[13px] text-gray-400">
                {statusTab === 'candidate' ? '暂无待确认记忆' : '暂无匹配记忆'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)]">
              {filtered.map((mem) => {
                const isSelected = selectedId === mem.id;
                return (
                  <div
                    key={mem.id}
                    onClick={() => selectMemory(mem)}
                    className={`group px-5 py-3.5 cursor-pointer transition-colors flex items-start justify-between gap-4 ${
                      isSelected
                        ? 'bg-[var(--surface-sidebar-active)]'
                        : 'hover:bg-[var(--surface-inspector)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 text-[11px] text-gray-400">
                        {mem.is_pinned && <Pin className="h-3 w-3 text-gray-700 shrink-0" />}
                        <span className="font-mono text-gray-600 dark:text-gray-300">
                          {KIND_LABEL[mem.kind]}
                        </span>
                        <span>·</span>
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500">
                          {SOURCE_LAYER_LABEL[mem.source_layer] || '手动'}
                        </span>
                        <span>·</span>
                        <span className="truncate">
                          {mem.project_key === 'global'
                            ? '通用'
                            : mem.project_name || projectNameMap.get(mem.project_key) || mem.project_key}
                        </span>
                        {mem.source_title && (
                          <>
                            <span>·</span>
                            <span className="truncate max-w-[180px]">{mem.source_title}</span>
                          </>
                        )}
                      </div>
                      <p className="text-[13px] text-gray-900 leading-relaxed line-clamp-2">
                        {mem.text}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 pt-0.5">
                      {statusTab === 'candidate' ? (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handlePatch(mem.id, { status: 'active' }, '已确认保留');
                            }}
                            title="保留"
                            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] text-gray-700 hover:bg-gray-900 hover:text-white dark:hover:bg-white dark:hover:text-gray-900 transition-colors"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDelete(mem.id, true);
                            }}
                            title="忽略"
                            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] text-gray-400 hover:text-red-600 transition-colors"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                          {mem.use_count > 0 ? `${mem.use_count}×` : new Date(mem.updated_at).toLocaleDateString('zh-CN').slice(5)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </div>
        )}
      </div>

      {/* 右栏：极简详情检查器（仅在列表模式选中记忆时展示） */}
      {viewMode === 'list' && selectedMemory && (
        <aside className="w-[320px] shrink-0 border-l border-[var(--border-hairline)] bg-[var(--surface-inspector)] flex flex-col overflow-hidden">
          <div className="h-14 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
            <span className="text-[12px] font-medium text-gray-500">详情</span>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-gray-400 hover:text-gray-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={draftKind}
                onChange={(e) => setDraftKind(e.target.value as MemoryKind)}
                className="apple-input h-8 text-[12px]"
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
              <select
                value={draftProject}
                onChange={(e) => setDraftProject(e.target.value)}
                className="apple-input h-8 text-[12px]"
              >
                <option value="global">通用</option>
                {projects
                  .filter((p) => p.project_key !== 'global')
                  .map((p) => (
                    <option key={p.project_key} value={p.project_key}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-gray-400">内容</label>
              <textarea
                ref={inspectorTextRef}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                rows={5}
                className="apple-input w-full py-2 text-[13px] leading-relaxed"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-gray-400">背景说明</label>
              <input
                value={draftWhy}
                onChange={(e) => setDraftWhy(e.target.value)}
                placeholder="可选"
                className="apple-input h-8.5 text-[12px]"
              />
            </div>

            {selectedMemory.source_excerpt && (
              <div className="space-y-1">
                <div className="text-[11px] text-gray-400">
                  来源摘录 · {SOURCE_LAYER_LABEL[selectedMemory.source_layer] || '原始资料'}
                  {selectedMemory.source_title ? `（${selectedMemory.source_title}）` : ''}
                </div>
                <p className="rounded-lg bg-[var(--surface-subtle)] p-2.5 text-[11.5px] text-gray-500 leading-relaxed">
                  “{selectedMemory.source_excerpt}”
                </p>
              </div>
            )}

            <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1 text-[11px] font-mono text-gray-400 tabular-nums">
              <div className="flex justify-between">
                <span>AI 使用次数</span>
                <span>{selectedMemory.use_count}</span>
              </div>
              <div className="flex justify-between">
                <span>更新时间</span>
                <span>{new Date(selectedMemory.updated_at).toLocaleString('zh-CN')}</span>
              </div>
            </div>
          </div>

          <div className="p-3.5 border-t border-[var(--border-hairline)] space-y-2 shrink-0">
            <button
              type="button"
              onClick={handleSaveInspector}
              disabled={savingDraft}
              className="apple-btn-primary w-full h-8 text-[12px]"
            >
              {savingDraft ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存更改'}
            </button>
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                onClick={() =>
                  handlePatch(
                    selectedMemory.id,
                    { is_pinned: !selectedMemory.is_pinned },
                    selectedMemory.is_pinned ? '已取消置顶' : '已置顶'
                  )
                }
                className="apple-btn-secondary flex-1 h-7.5 text-[11.5px]"
              >
                <Pin className="h-3 w-3" />
                {selectedMemory.is_pinned ? '取消置顶' : '置顶'}
              </button>
              {!selectedMemory.promoted_note_id && (
                <button
                  type="button"
                  onClick={() => handlePromoteNote(selectedMemory.id)}
                  className="apple-btn-secondary flex-1 h-7.5 text-[11.5px]"
                >
                  <NotebookPen className="h-3 w-3" />
                  转笔记
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  handlePatch(
                    selectedMemory.id,
                    { status: selectedMemory.status === 'archived' ? 'active' : 'archived' },
                    selectedMemory.status === 'archived' ? '已恢复' : '已归档'
                  )
                }
                title={selectedMemory.status === 'archived' ? '恢复' : '归档'}
                className="apple-btn-secondary h-7.5 px-2 text-[11.5px]"
              >
                <Archive className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => handleDelete(selectedMemory.id, false)}
                title="删除"
                className="apple-btn-secondary h-7.5 px-2 text-[11.5px] text-red-600"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* 极简新建记忆弹窗 */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
          onClick={() => setShowCreate(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateMemory}
            className="w-full max-w-lg rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-5 shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-gray-900">新建记忆</h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as MemoryKind)}
                className="apple-input h-8.5 text-[12.5px]"
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
              <select
                value={newProject}
                onChange={(e) => setNewProject(e.target.value)}
                className="apple-input h-8.5 text-[12.5px]"
              >
                <option value="global">通用</option>
                {projects
                  .filter((p) => p.project_key !== 'global')
                  .map((p) => (
                    <option key={p.project_key} value={p.project_key}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>
            <textarea
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              rows={4}
              placeholder="输入想让所有 AI 长期记住的规则、习惯或项目事实..."
              className="apple-input w-full py-2 text-[13px]"
              autoFocus
            />
            <input
              value={newWhy}
              onChange={(e) => setNewWhy(e.target.value)}
              placeholder="背景说明（可选）"
              className="apple-input h-8.5 text-[12.5px]"
            />
            <div className="flex items-center justify-between pt-1">
              <label className="flex items-center gap-1.5 text-[12px] text-gray-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newPinned}
                  onChange={(e) => setNewPinned(e.target.checked)}
                  className="rounded accent-gray-900"
                />
                置顶优先同步
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="apple-btn-secondary h-8 px-3 text-[12px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creating || !newText.trim()}
                  className="apple-btn-primary h-8 px-4 text-[12px]"
                >
                  {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* 右侧滑出：Context Lake 核心设置抽屉 */}
      {settingsOpen && lakeSettings && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[430px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <span className="text-[13.5px] font-semibold text-gray-900">Context Lake 核心设置</span>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* 1. 自动化策略 */}
              <div className="space-y-3.5">
                <div className="text-[11.5px] font-medium text-gray-400">自动化策略</div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[13px] font-medium text-gray-900">后台定时全源入库</div>
                    <div className="text-[11.5px] text-gray-400">每 30 分钟增量同步待办、笔记、知识库与 AI 会话</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patchLakeSettings(
                        { auto_distill_enabled: !lakeSettings.auto_distill_enabled },
                        lakeSettings.auto_distill_enabled ? '已关闭后台提炼' : '已开启后台提炼'
                      )
                    }
                    className={`h-7 px-3 rounded-lg text-[11.5px] font-medium border transition-colors shrink-0 ${
                      lakeSettings.auto_distill_enabled
                        ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                        : 'border-[var(--border-hairline)] text-gray-500'
                    }`}
                  >
                    {lakeSettings.auto_distill_enabled ? '已开启' : '未开启'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[13px] font-medium text-gray-900">定期自动去重整理</div>
                    <div className="text-[11.5px] text-gray-400">合并重复条目、归档过时记忆（可随时撤销）</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patchLakeSettings(
                        { dream_enabled: !lakeSettings.dream_enabled },
                        lakeSettings.dream_enabled ? '已关闭自动整理' : '已开启自动整理'
                      )
                    }
                    className={`h-7 px-3 rounded-lg text-[11.5px] font-medium border transition-colors shrink-0 ${
                      lakeSettings.dream_enabled
                        ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                        : 'border-[var(--border-hairline)] text-gray-500'
                    }`}
                  >
                    {lakeSettings.dream_enabled ? '已开启' : '未开启'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[13px] font-medium text-gray-900">会话扫描回溯范围</div>
                    <div className="text-[11.5px] text-gray-400">读取本机历史 AI 对话的时间窗口</div>
                  </div>
                  <select
                    value={lakeSettings.distill_lookback_days}
                    onChange={(e) =>
                      patchLakeSettings(
                        { distill_lookback_days: Number(e.target.value) },
                        '已更新扫描范围'
                      )
                    }
                    className="apple-input h-8 w-28 text-[12px]"
                  >
                    {LOOKBACK_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 2. 本机 AI 采集源 */}
              <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
                <div className="text-[11.5px] font-medium text-gray-400">本机只读对话采集源</div>
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                  {LOCAL_AGENTS.map((agent) => {
                    const enabled = Boolean(lakeSettings.enabled_agents[agent]);
                    return (
                      <div key={agent} className="flex items-center justify-between px-3 py-2.5">
                        <div className="min-w-0 pr-3">
                          <div className="text-[12.5px] font-medium text-gray-900">
                            {AGENT_SOURCE_META[agent].label}
                          </div>
                          <div className="text-[10.5px] font-mono text-gray-400 truncate">
                            {AGENT_SOURCE_META[agent].defaultPathsHint}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            patchLakeSettings({ enabled_agents: { [agent]: !enabled } })
                          }
                          className={`shrink-0 h-6 px-2.5 rounded-md text-[11px] font-medium border ${
                            enabled
                              ? 'border-gray-900/20 bg-gray-900/5 text-gray-900 dark:border-white/20 dark:bg-white/10 dark:text-white'
                              : 'border-[var(--border-hairline)] text-gray-400'
                          }`}
                        >
                          {enabled ? '启用' : '关闭'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 3. 迁移已有记忆库 */}
              <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
                <div className="text-[11.5px] font-medium text-gray-400">迁移外部记忆库</div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={importingExt !== null}
                    onClick={() => handleImportExt('import_magpie')}
                    className="apple-btn-secondary h-8.5 text-[12px]"
                  >
                    {importingExt === 'import_magpie' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    导入 Magpie
                  </button>
                  <button
                    type="button"
                    disabled={importingExt !== null}
                    onClick={() => handleImportExt('import_claudemem')}
                    className="apple-btn-secondary h-8.5 text-[12px]"
                  >
                    {importingExt === 'import_claudemem' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    导入 claude-mem
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
