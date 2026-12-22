'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Check,
  Database,
  Download,
  LayoutList,
  Loader2,
  MessageSquare,
  NotebookText,
  Play,
  Radar,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  AGENT_SOURCE_META,
  type AgentSessionRecord,
  type AgentSourceType,
  type BrainProjectSummary,
  type BrainSettingsRecord,
} from '@/lib/brain/types';
import type { IngestSourceKey, IngestSourceSummary } from '@/lib/brain/ingest';

type SourcesObserveIngestion = {
  sessionsTotal: number;
  sessionsDistilled: number;
  sessionsPending: number;
  sessionsError: number;
  totalMessages: number;
  processedMessages: number;
  memoriesActive: number;
  memoriesCandidate: number;
  memoriesArchived: number;
  memoriesDistilled: number;
  sources?: IngestSourceSummary[];
  recentLogs?: Array<{
    id: string;
    source_layer: IngestSourceKey;
    items_scanned: number;
    items_ingested: number;
    memories_created: number;
    candidates_created: number;
    ok: boolean;
    summary: string;
    duration_ms: number;
    created_at_iso: string;
  }>;
  recentItems?: Array<{
    id: string;
    source_layer: IngestSourceKey;
    source_ref_id: string;
    title: string;
    project_key: string;
    status: string;
    memories_created: number;
    last_ingested_at_iso: string;
  }>;
  recentMemories: Array<{
    id: string;
    project_key: string;
    project_name?: string;
    kind: string;
    status: string;
    origin: string;
    source_layer?: string;
    source_title?: string | null;
    text: string;
    why: string;
    source_session_id: string | null;
    source_excerpt: string;
    created_at_iso: string;
  }>;
};

type SessionDetail = {
  session: AgentSessionRecord | null;
  totalTurns: number;
  turns: Array<{
    index?: number;
    role: string;
    text?: string;
    content?: string;
    timestamp?: string;
  }>;
  memories: Array<{
    id: string;
    project_key: string;
    project_name?: string;
    kind: string;
    status: string;
    text: string;
    why: string;
    source_excerpt: string;
    created_at: string;
  }>;
};

const KIND_SHORT: Record<string, string> = {
  profile: '画像',
  rule: '规则',
  preference: '习惯',
  procedure: '流程',
  fact: '项目',
  reference: '索引',
  episode: '决策',
};

const INGEST_SOURCE_META: Record<
  IngestSourceKey,
  { label: string; icon: typeof LayoutList }
> = {
  tasks: { label: '待办', icon: LayoutList },
  notes: { label: '笔记', icon: NotebookText },
  kb: { label: '知识库', icon: Database },
  sessions: { label: 'AI 会话', icon: MessageSquare },
};

const SOURCE_BADGE_MAP: Record<string, string> = {
  tasks: '待办',
  notes: '笔记',
  kb: '知识库',
  sessions: 'AI 会话',
  manual: '手动',
  agent: 'Agent',
  imported: '导入',
};

const LOCAL_AGENTS: Array<Exclude<AgentSourceType, 'web_import'>> = [
  'claude_code',
  'cursor',
  'antigravity',
  'codex',
  'workbuddy',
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

export default function ContextSourcesView() {
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [ingestion, setIngestion] = useState<SourcesObserveIngestion | null>(null);
  const [sessions, setSessions] = useState<AgentSessionRecord[]>([]);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);
  const [settings, setSettings] = useState<BrainSettingsRecord | null>(null);

  const [subTab, setSubTab] = useState<'pipeline' | 'sessions'>('pipeline');
  const [layerFilter, setLayerFilter] = useState<IngestSourceKey | 'all'>('all');
  const [ingestingSource, setIngestingSource] = useState<IngestSourceKey | 'all' | null>(null);
  const [agentFilter, setAgentFilter] = useState<AgentSourceType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'discovered' | 'distilled' | 'error'>('all');
  const [searchText, setSearchText] = useState('');

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<SessionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [expandedTurns, setExpandedTurns] = useState<Record<number, boolean>>({});

  const [scanning, setScanning] = useState(false);
  const [extractingAll, setExtractingAll] = useState(false);
  const [extractingId, setExtractingId] = useState<string | null>(null);

  // Import web & external memory drawer
  const [importDrawerOpen, setImportDrawerOpen] = useState(false);
  const [webTitle, setWebTitle] = useState('');
  const [webProjectKey, setWebProjectKey] = useState('global');
  const [webRawText, setWebRawText] = useState('');
  const [importingWeb, setImportingWeb] = useState(false);
  const [importingExt, setImportingExt] = useState<string | null>(null);

  // Unified automation, privacy & scanner settings drawer
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [blockedPathsText, setBlockedPathsText] = useState('');
  const [blockedTagsText, setBlockedTagsText] = useState('');
  const [customTermsText, setCustomTermsText] = useState('');
  const [redactPii, setRedactPii] = useState(true);
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  }, []);

  useEffect(() => {
    const src = searchParams.get('source');
    const sessId = searchParams.get('sessionId')?.trim();
    if (sessId) {
      setSubTab('sessions');
      setSelectedSessionId(sessId);
    } else if (src === 'sessions') {
      setSubTab('sessions');
    } else if (src === 'tasks' || src === 'notes' || src === 'kb') {
      setSubTab('pipeline');
      setLayerFilter(src);
    }
  }, [searchParams]);

  const loadAll = useCallback(async () => {
    try {
      const [obsRes, sessRes, ovRes, setRes] = await Promise.all([
        fetch('/api/brain/observe?range=30d'),
        fetch('/api/brain/sessions?limit=400'),
        fetch('/api/brain/overview'),
        fetch('/api/brain/settings'),
      ]);
      if (obsRes.ok) {
        const d = await obsRes.json();
        setIngestion(d.ingestion || null);
      }
      if (sessRes.ok) {
        const s = await sessRes.json();
        setSessions(s.sessions || []);
      }
      if (ovRes.ok) {
        const ov = await ovRes.json();
        setProjects(ov.projects || []);
      }
      if (setRes.ok) {
        const st = (await setRes.json()) as BrainSettingsRecord;
        setSettings(st);
        setRedactPii(st.privacy_rules?.redactPii !== false);
        setBlockedPathsText((st.privacy_rules?.blockedPaths ?? []).join('\n'));
        setBlockedTagsText((st.privacy_rules?.blockedTags ?? ['private', '机密', 'no-ai']).join(', '));
        setCustomTermsText((st.privacy_rules?.customTerms ?? []).join(', '));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    setExpandedTurns({});
    if (!selectedSessionId) {
      setSessionDetail(null);
      return;
    }
    let active = true;
    setLoadingDetail(true);
    fetch(`/api/brain/sessions?sessionId=${encodeURIComponent(selectedSessionId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d) setSessionDetail(d as SessionDetail);
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [selectedSessionId]);

  const sessionCountsByAgent = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of sessions) {
      map[s.agent_type] = (map[s.agent_type] || 0) + 1;
    }
    return map;
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (agentFilter !== 'all' && s.agent_type !== agentFilter) return false;
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        const hay = `${s.title} ${s.project_key} ${s.project_name} ${s.project_cwd} ${s.agent_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, agentFilter, statusFilter, searchText]);

  const handleRunIngest = async (source: IngestSourceKey | 'all') => {
    try {
      setIngestingSource(source);
      const res = await fetch('/api/brain/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '入库失败');
      await loadAll();
      const results = (json.results || []) as Array<{
        summary?: string;
        memoriesCreated?: number;
        candidatesCreated?: number;
      }>;
      if (results.length === 1 && results[0].summary) {
        notify(results[0].summary);
      } else {
        const m = results.reduce((s, r) => s + (r.memoriesCreated || 0), 0);
        const c = results.reduce((s, r) => s + (r.candidatesCreated || 0), 0);
        notify(`同步完成：新增 ${m} 条生效记忆、${c} 条待确认`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步失败');
    } finally {
      setIngestingSource(null);
    }
  };

  const handleScan = async () => {
    try {
      setScanning(true);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'scan' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '扫描失败');
      await loadAll();
      notify(
        `发现 ${json.discovered} 段对话（新增 ${json.created}，更新 ${json.updated}${
          json.blocked ? `，隐私屏蔽 ${json.blocked}` : ''
        }）`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '扫描失败');
    } finally {
      setScanning(false);
    }
  };

  const handleExtractBatch = async () => {
    try {
      setExtractingAll(true);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'distill', maxSessions: 5, scanFirst: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '提炼失败');
      await loadAll();
      const processed = (json.processed || []) as Array<{
        createdActive: number;
        createdCandidate: number;
      }>;
      const a = processed.reduce((s, r) => s + r.createdActive, 0);
      const c = processed.reduce((s, r) => s + r.createdCandidate, 0);
      notify(`已处理 ${processed.length} 段对话：入库 ${a} 条，待确认 ${c} 条`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '提炼失败');
    } finally {
      setExtractingAll(false);
    }
  };

  const handleExtractOne = async (sessionId: string) => {
    try {
      setExtractingId(sessionId);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'distill_one', sessionId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '提炼失败');
      await loadAll();
      if (selectedSessionId === sessionId) {
        const dRes = await fetch(`/api/brain/sessions?sessionId=${encodeURIComponent(sessionId)}`);
        if (dRes.ok) setSessionDetail((await dRes.json()) as SessionDetail);
      }
      notify(
        json.skippedReason
          ? json.skippedReason
          : `已提炼：入库 ${json.createdActive} 条，待确认 ${json.createdCandidate} 条`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '提炼失败');
    } finally {
      setExtractingId(null);
    }
  };

  const handleReviewMemory = async (id: string, approve: boolean) => {
    if (approve) {
      await fetch(`/api/brain/memories/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      });
    } else {
      await fetch(`/api/brain/memories/${id}?dismiss=1`, { method: 'DELETE' });
    }
    await loadAll();
    if (selectedSessionId) {
      const dRes = await fetch(`/api/brain/sessions?sessionId=${encodeURIComponent(selectedSessionId)}`);
      if (dRes.ok) setSessionDetail((await dRes.json()) as SessionDetail);
    }
    notify(approve ? '已确认入库' : '已忽略');
  };

  const handleImportWeb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webRawText.trim()) return;
    try {
      setImportingWeb(true);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_web',
          rawText: webRawText,
          title: webTitle.trim() || undefined,
          projectKey: webProjectKey,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '导入失败');
      setWebRawText('');
      setWebTitle('');
      setImportDrawerOpen(false);
      await loadAll();
      notify(`已导入 ${json.imported} 段对话`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingWeb(false);
    }
  };

  const handleSavePrivacy = async () => {
    try {
      setSavingPrivacy(true);
      const blockedPaths = blockedPathsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const blockedTags = blockedTagsText
        .split(/[,，\s]+/)
        .map((s) => s.replace(/^#/, '').trim())
        .filter(Boolean);
      const customTerms = customTermsText
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch('/api/brain/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          privacy_redact_enabled: true,
          privacy_rules: {
            redactPii,
            blockedPaths,
            blockedTags,
            customTerms,
          },
        }),
      });
      if (!res.ok) throw new Error('保存隐私规则失败');
      setSettings((await res.json()) as BrainSettingsRecord);
      setPrivacyOpen(false);
      notify('隐私黑名单与脱敏规则已保存');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPrivacy(false);
    }
  };

  const patchSettingsInstant = async (patch: Record<string, unknown>, msg?: string) => {
    const res = await fetch('/api/brain/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setSettings((await res.json()) as BrainSettingsRecord);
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
      await loadAll();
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

  const toggleAgentEnabled = async (agent: Exclude<AgentSourceType, 'web_import'>) => {
    if (!settings) return;
    const nextVal = !settings.enabled_agents[agent];
    await patchSettingsInstant({ enabled_agents: { [agent]: nextVal } });
  };

  if (loading || !ingestion) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden relative">
      <header className="h-14 px-6 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900">
            来源与采集
          </h1>
          <span className="h-3.5 w-[1px] bg-[var(--border-hairline)]" />
          <span className="text-[12px] text-gray-400 truncate">
            管理待办、笔记、知识库与本机 AI 对话的同步和隐私规则
          </span>
          {toast && <span className="text-[11.5px] text-gray-500 truncate">· {toast}</span>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setPrivacyOpen(true)}
            className="apple-btn-secondary h-8 px-2.5 text-[12px]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            采集与隐私设置
          </button>
          <button
            type="button"
            onClick={() => setImportDrawerOpen(true)}
            className="apple-btn-secondary h-8 px-2.5 text-[12px]"
          >
            <Upload className="h-3.5 w-3.5" />
            导入对话
          </button>
          <button
            type="button"
            onClick={() => handleRunIngest('all')}
            disabled={ingestingSource !== null || extractingAll}
            className="apple-btn-primary h-8 px-3 text-[12px]"
          >
            {ingestingSource === 'all' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            同步上下文
          </button>
        </div>
      </header>

      {/* 顶部四源状态卡片 */}
      <div className="px-6 py-4 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        {(ingestion.sources ?? []).map((src) => {
          const meta = INGEST_SOURCE_META[src.source];
          const Icon = meta.icon;
          const pct =
            src.totalItems > 0
              ? Math.min(100, Math.round((src.ingestedItems / src.totalItems) * 100))
              : 0;
          const busy = ingestingSource === src.source || ingestingSource === 'all';
          const isSelected =
            (src.source === 'sessions' && subTab === 'sessions') ||
            (subTab === 'pipeline' && layerFilter === src.source);

          return (
            <div
              key={src.source}
              onClick={() => {
                if (src.source === 'sessions') {
                  if (subTab === 'sessions') {
                    setSubTab('pipeline');
                    setLayerFilter('all');
                  } else {
                    setSubTab('sessions');
                  }
                } else {
                  setSubTab('pipeline');
                  setLayerFilter((prev) => (prev === src.source ? 'all' : src.source));
                }
              }}
              className={`cursor-pointer rounded-xl border bg-[var(--surface-elevated)] px-4 py-3 space-y-2.5 transition-all ${
                isSelected
                  ? 'border-gray-900/40 dark:border-white/40 shadow-xs'
                  : 'border-[var(--border-hairline)] hover:border-gray-900/20 dark:hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] font-semibold text-gray-900">
                  <Icon className="h-3.5 w-3.5 text-gray-400" />
                  {src.label}
                </span>
                <button
                  type="button"
                  disabled={ingestingSource !== null}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRunIngest(src.source);
                  }}
                  className="rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[10.5px] font-medium text-gray-600 hover:bg-gray-900 hover:text-white dark:hover:bg-white dark:hover:text-gray-900 transition-colors disabled:opacity-50"
                >
                  {busy ? '同步中...' : '立即同步'}
                </button>
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-1">
                  <span className="text-[20px] font-semibold tracking-[-0.03em] text-gray-900 tabular-nums leading-none">
                    {src.ingestedItems}
                  </span>
                  <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                    / {src.totalItems}
                  </span>
                </div>
                <span className="font-mono text-[10.5px] text-emerald-600 dark:text-emerald-400 tabular-nums">
                  已产记忆 {src.memoriesProduced}
                </span>
              </div>

              <div className="space-y-1">
                <div className="h-1 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                  <div
                    style={{ width: `${pct}%` }}
                    className="h-full rounded-full bg-gray-900 dark:bg-white transition-all"
                  />
                </div>
                <div className="flex items-center justify-between text-[10.5px] text-gray-400">
                  <span>
                    {src.totalItems === 0
                      ? '暂无内容'
                      : src.pendingItems > 0
                      ? `可更新 ${src.pendingItems} 项`
                      : '已是最新'}
                  </span>
                  <span className="font-mono tabular-nums">{pct}%</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 下半双栏：左（四源入湖流水 / AI 会话列表）+ 右（会话详情 / 最近入湖记忆） */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
        <div className="lg:col-span-7 flex flex-col min-h-0 overflow-hidden">
          <div className="px-5 py-2.5 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => {
                  setSubTab('pipeline');
                  setSelectedSessionId(null);
                }}
                className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                  subTab === 'pipeline'
                    ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                同步记录
              </button>
              <button
                type="button"
                onClick={() => setSubTab('sessions')}
                className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                  subTab === 'sessions'
                    ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                本机 AI 会话 ({sessions.length})
              </button>
            </div>

            {subTab === 'pipeline' ? (
              <div className="flex items-center gap-1 flex-wrap">
                {(['all', 'tasks', 'notes', 'kb', 'sessions'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setLayerFilter(k)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                      layerFilter === k
                        ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    {k === 'all' ? '全部来源' : INGEST_SOURCE_META[k].label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <select
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as 'all' | 'discovered' | 'distilled' | 'error')
                  }
                  className="apple-input h-7 text-[11.5px] w-22"
                >
                  <option value="all">全部状态</option>
                  <option value="discovered">待提炼</option>
                  <option value="distilled">已同步</option>
                  <option value="error">异常</option>
                </select>
                <div className="relative w-36">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
                  <input
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="搜索会话..."
                    className="apple-input h-7 pl-7 pr-2 text-[11.5px]"
                  />
                </div>
              </div>
            )}
          </div>

          {subTab === 'pipeline' ? (
            <div className="flex-1 overflow-y-auto">
              {(() => {
                const logs = (ingestion.recentLogs ?? []).filter(
                  (l) => layerFilter === 'all' || l.source_layer === layerFilter
                );
                const items = (ingestion.recentItems ?? []).filter(
                  (it) => layerFilter === 'all' || it.source_layer === layerFilter
                );
                if (logs.length === 0 && items.length === 0) {
                  return (
                    <div className="flex h-52 flex-col items-center justify-center gap-2.5 text-center px-6">
                      <p className="text-[12.5px] text-gray-400">
                        还没有同步记录（已发现 {ingestion.sessionsTotal} 段本机 AI 对话）
                      </p>
                      <button
                        type="button"
                        disabled={ingestingSource !== null}
                        onClick={() => handleRunIngest('all')}
                        className="apple-btn-primary h-8 px-3.5 text-[12px]"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        立即同步上下文
                      </button>
                    </div>
                  );
                }
                return (
                  <>
                    {logs.length > 0 && (
                      <div>
                        <div className="sticky top-0 z-10 px-5 py-1.5 bg-[var(--surface-inspector)]/90 backdrop-blur-xs border-b border-[var(--border-hairline)] text-[10.5px] font-medium text-gray-400">
                          最近同步任务 ({logs.length})
                        </div>
                        <div className="divide-y divide-[var(--border-hairline)]">
                          {logs.map((log) => (
                            <div
                              key={log.id}
                              className="px-5 py-2.5 flex items-center justify-between gap-3 text-[12px]"
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <span
                                  className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                    log.ok ? 'bg-emerald-500' : 'bg-red-500'
                                  }`}
                                />
                                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-gray-600 shrink-0">
                                  {SOURCE_BADGE_MAP[log.source_layer] || log.source_layer}
                                </span>
                                <span className="text-gray-800 truncate">{log.summary}</span>
                              </div>
                              <div className="flex items-center gap-2.5 shrink-0 font-mono text-[10.5px] text-gray-400 tabular-nums">
                                <span>{log.duration_ms}ms</span>
                                <span>
                                  {new Date(log.created_at_iso).toLocaleTimeString('zh-CN', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {items.length > 0 && (
                      <div>
                        <div className="sticky top-0 z-10 px-5 py-1.5 bg-[var(--surface-inspector)]/90 backdrop-blur-xs border-y border-[var(--border-hairline)] text-[10.5px] font-medium text-gray-400">
                          已同步条目 ({items.length})
                        </div>
                        <div className="divide-y divide-[var(--border-hairline)]">
                          {items.map((it) => (
                            <div
                              key={it.id}
                              className="px-5 py-2.5 flex items-center justify-between gap-3 text-[12px]"
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[10px] text-gray-500 shrink-0">
                                  {SOURCE_BADGE_MAP[it.source_layer] || it.source_layer}
                                </span>
                                <span className="text-gray-900 truncate">{it.title}</span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0 font-mono text-[10.5px] text-gray-400 tabular-nums">
                                {it.memories_created > 0 && (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    +{it.memories_created} 记忆
                                  </span>
                                )}
                                <span>已同步</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          ) : (
            <>
              <div className="px-5 py-2 border-b border-[var(--border-hairline)] flex items-center gap-1 flex-wrap shrink-0 bg-[var(--surface-inspector)]/30">
                <button
                  type="button"
                  onClick={() => setAgentFilter('all')}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    agentFilter === 'all'
                      ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                      : 'text-gray-500 hover:text-gray-900'
                  }`}
                >
                  全部 {sessions.length}
                </button>
                {Object.entries(sessionCountsByAgent)
                  .sort((a, b) => b[1] - a[1])
                  .map(([agent, cnt]) => {
                    const active = agentFilter === agent;
                    return (
                      <button
                        key={agent}
                        type="button"
                        onClick={() => setAgentFilter(active ? 'all' : (agent as AgentSourceType))}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          active
                            ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                            : 'text-gray-500 hover:text-gray-900'
                        }`}
                      >
                        {AGENT_SOURCE_META[agent as AgentSourceType]?.label || agent}{' '}
                        <span className="font-mono text-[10px] opacity-70">{cnt}</span>
                      </button>
                    );
                  })}
                <div className="ml-auto flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleScan}
                    disabled={scanning}
                    className="inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-gray-900"
                  >
                    {scanning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Radar className="h-3 w-3" />}
                    扫描新对话
                  </button>
                  <button
                    type="button"
                    onClick={handleExtractBatch}
                    disabled={extractingAll}
                    className="text-[11px] font-medium text-gray-800 hover:text-gray-900"
                  >
                    {extractingAll ? '批量提炼中...' : '批量提炼前 5 段 →'}
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
                {filteredSessions.length === 0 ? (
                  <div className="flex h-48 flex-col items-center justify-center gap-2 text-[12.5px] text-gray-400">
                    <span>暂无会话记录</span>
                    <button
                      type="button"
                      onClick={handleScan}
                      className="apple-btn-secondary h-7.5 px-3 text-[11.5px]"
                    >
                      立即扫描本机对话
                    </button>
                  </div>
                ) : (
                  filteredSessions.map((s) => {
                    const isSelected = selectedSessionId === s.id;
                    return (
                      <div
                        key={s.id}
                        onClick={() => setSelectedSessionId(isSelected ? null : s.id)}
                        className={`group px-5 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[var(--surface-sidebar-active)]'
                            : 'hover:bg-[var(--surface-inspector)]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                s.status === 'distilled'
                                  ? 'bg-emerald-500'
                                  : s.status === 'error'
                                  ? 'bg-red-500'
                                  : 'bg-amber-500'
                              }`}
                            />
                            <span className="text-[12.5px] font-medium text-gray-900 truncate">
                              {s.title || s.external_id}
                            </span>
                          </div>
                          <div className="mt-0.5 pl-3.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-gray-400">
                            <span className="text-gray-500">
                              {AGENT_SOURCE_META[s.agent_type]?.label || s.agent_type}
                            </span>
                            <span>·</span>
                            <span className="truncate max-w-[180px]">
                              {s.project_key === 'global' || !s.project_key
                                ? '通用'
                                : s.project_name || s.project_key}
                            </span>
                            <span>·</span>
                            <span className="tabular-nums">
                              {s.cursor_offset}/{s.message_count} msgs
                            </span>
                            <span>·</span>
                            <span>{new Date(s.session_updated_at).toLocaleDateString('zh-CN')}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleExtractOne(s.id);
                          }}
                          disabled={extractingId === s.id}
                          className="apple-btn-secondary h-7 px-2.5 text-[11px] shrink-0"
                        >
                          {extractingId === s.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Play className="h-3 w-3" />
                          )}
                          提炼
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>

        {/* 右栏：会话检查器 或 最近全源产出的记忆 */}
        <div className="lg:col-span-5 flex flex-col min-h-0 overflow-y-auto bg-[var(--surface-inspector)]/40 p-5 space-y-4">
          {selectedSessionId ? (
            loadingDetail ? (
              <div className="flex h-48 items-center justify-center text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold text-gray-900">
                      {sessionDetail?.session?.title || '会话详情'}
                    </div>
                    <div className="mt-0.5 text-[11px] font-mono text-gray-400">
                      {sessionDetail?.session?.project_cwd ||
                        sessionDetail?.session?.project_name ||
                        '通用'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedSessionId(null)}
                    className="text-gray-400 hover:text-gray-900 shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                    <span>本会话提炼入湖的记忆</span>
                    <span className="font-mono text-[11px] text-gray-400">
                      {sessionDetail?.memories.length ?? 0} 条
                    </span>
                  </div>
                  {!sessionDetail || sessionDetail.memories.length === 0 ? (
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3.5 py-3 text-[12px] text-gray-400">
                      尚未从此会话提炼记忆，可点击左侧「提炼」立即入湖
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                      {sessionDetail.memories.map((m) => (
                        <div key={m.id} className="p-3 flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[10.5px] text-gray-400">
                              <span className="font-mono text-gray-600">
                                {KIND_SHORT[m.kind] || m.kind}
                              </span>
                              <span>·</span>
                              <span
                                className={
                                  m.status === 'candidate'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }
                              >
                                {m.status === 'candidate' ? '待确认' : '已生效'}
                              </span>
                            </div>
                            <p className="mt-1 text-[12.5px] text-gray-900 leading-relaxed">
                              {m.text}
                            </p>
                          </div>
                          {m.status === 'candidate' && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleReviewMemory(m.id, true)}
                                className="flex h-6 w-6 items-center justify-center rounded border border-[var(--border-hairline)] text-gray-700 hover:bg-gray-900 hover:text-white"
                              >
                                <Check className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReviewMemory(m.id, false)}
                                className="flex h-6 w-6 items-center justify-center rounded border border-[var(--border-hairline)] text-gray-400 hover:text-red-500"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                    <span className="flex items-center gap-1.5">
                      <MessageSquare className="h-3.5 w-3.5 text-gray-400" />
                      对话原文预览（已自动脱敏）
                    </span>
                    <span className="font-mono text-[10.5px] text-gray-400">
                      共 {sessionDetail?.totalTurns ?? 0} 轮
                    </span>
                  </div>
                  {!sessionDetail || sessionDetail.turns.length === 0 ? (
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3.5 py-3 text-[12px] text-gray-400">
                      无法读取原文片段（源文件可能已移动）
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {sessionDetail.turns.map((turn, idx) => {
                        const body = (turn.text ?? turn.content ?? '').trim();
                        const isLong = body.length > 260 || body.split('\n').length > 6;
                        const expanded = Boolean(expandedTurns[idx]);
                        const isUser = turn.role === 'user';
                        return (
                          <div
                            key={`${turn.index ?? idx}-${idx}`}
                            className={`rounded-xl border px-3.5 py-2.5 space-y-1 ${
                              isUser
                                ? 'border-gray-900/15 dark:border-white/15 bg-[var(--surface-canvas)]'
                                : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-gray-400">
                              <span className={isUser ? 'font-semibold text-gray-700 dark:text-gray-200' : ''}>
                                {isUser ? '用户' : 'AI'} · #{(turn.index ?? idx) + 1}
                              </span>
                              {turn.timestamp && (
                                <span>
                                  {new Date(turn.timestamp).toLocaleTimeString('zh-CN', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              )}
                            </div>
                            <p
                              className={`text-[12px] text-gray-700 dark:text-gray-200 whitespace-pre-wrap break-words leading-relaxed ${
                                !expanded && isLong ? 'line-clamp-6' : ''
                              }`}
                            >
                              {body || '（空消息）'}
                            </p>
                            {isLong && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedTurns((prev) => ({ ...prev, [idx]: !prev[idx] }))
                                }
                                className="text-[11px] font-medium text-gray-500 hover:text-gray-900 pt-0.5"
                              >
                                {expanded ? '收起' : '展开全部'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )
          ) : (
            <>
              <div className="flex items-center justify-between text-[12px] font-medium text-gray-600">
                <span>最近同步产出的记忆</span>
                <span className="font-mono text-[11px] text-gray-400">
                  {ingestion.recentMemories.length} 条
                </span>
              </div>
              {ingestion.recentMemories.length === 0 ? (
                <div className="flex h-48 items-center justify-center text-[12px] text-gray-400">
                  点击右上角「同步上下文」即可从待办、笔记、知识库与本机对话沉淀长期记忆
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                  {ingestion.recentMemories.slice(0, 15).map((m) => (
                    <div key={m.id} className="p-3.5 flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[10.5px] text-gray-400 flex-wrap">
                          <span className="font-mono text-gray-600">
                            {KIND_SHORT[m.kind] || m.kind}
                          </span>
                          <span>·</span>
                          <span>{SOURCE_BADGE_MAP[m.source_layer || 'manual'] || '手动'}</span>
                          <span>·</span>
                          <span className="truncate">
                            {!m.project_key || m.project_key === 'global'
                              ? '通用'
                              : m.project_name || m.project_key}
                          </span>
                          <span>·</span>
                          <span
                            className={
                              m.status === 'candidate'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }
                          >
                            {m.status === 'candidate' ? '待确认' : '已入湖'}
                          </span>
                        </div>
                        <p className="mt-1 text-[12.5px] text-gray-900 leading-relaxed line-clamp-2">
                          {m.text}
                        </p>
                      </div>
                      {m.status === 'candidate' && (
                        <div className="flex items-center gap-1 shrink-0 pt-0.5">
                          <button
                            type="button"
                            onClick={() => handleReviewMemory(m.id, true)}
                            title="确认入湖"
                            className="flex h-6.5 w-6.5 items-center justify-center rounded-md border border-[var(--border-hairline)] text-gray-700 hover:bg-gray-900 hover:text-white"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReviewMemory(m.id, false)}
                            title="忽略"
                            className="flex h-6.5 w-6.5 items-center justify-center rounded-md border border-[var(--border-hairline)] text-gray-400 hover:text-red-500"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 右侧抽屉 1：导入网页对话与外部记忆 */}
      {importDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setImportDrawerOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <span className="text-[13.5px] font-semibold text-gray-900">导入对话与外部记忆</span>
              <button
                type="button"
                onClick={() => setImportDrawerOpen(false)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              <form onSubmit={handleImportWeb} className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-gray-500">支持 ChatGPT / Claude 导出 JSON、Markdown 或纯文本</span>
                  <label className="text-[11.5px] font-medium text-gray-800 hover:underline cursor-pointer shrink-0">
                    选择文件
                    <input
                      type="file"
                      accept=".json,.md,.txt"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        setWebRawText(await file.text());
                        if (!webTitle) setWebTitle(file.name.replace(/\.[^.]+$/, ''));
                      }}
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={webTitle}
                    onChange={(e) => setWebTitle(e.target.value)}
                    placeholder="标题（可选）"
                    className="apple-input h-8.5 text-[12px]"
                  />
                  <select
                    value={webProjectKey}
                    onChange={(e) => setWebProjectKey(e.target.value)}
                    className="apple-input h-8.5 text-[12px]"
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
                  value={webRawText}
                  onChange={(e) => setWebRawText(e.target.value)}
                  rows={9}
                  placeholder="粘贴导出 JSON 或对话内容..."
                  className="apple-input w-full py-2 text-[11.5px] font-mono"
                />
                <button
                  type="submit"
                  disabled={importingWeb || !webRawText.trim()}
                  className="apple-btn-primary w-full h-9 text-[12.5px]"
                >
                  {importingWeb ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  导入到会话列表
                </button>
              </form>

              <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
                <div className="text-[11.5px] font-medium text-gray-400">从其他本地记忆工具迁移</div>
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

      {/* 右侧抽屉 2：统一采集策略、隐私黑名单与本机采集源 */}
      {privacyOpen && settings && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setPrivacyOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <span className="text-[13.5px] font-semibold text-gray-900">采集与隐私设置</span>
              <button
                type="button"
                onClick={() => setPrivacyOpen(false)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* 1. 自动后台策略（实时生效） */}
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-gray-400">自动同步策略</span>
                  <span className="text-[10.5px] text-gray-400">切换立即生效</span>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[12.5px] font-medium text-gray-900">后台定时同步上下文</div>
                    <div className="text-[11px] text-gray-400">每 30 分钟自动扫描更新待办、笔记、知识库与 AI 会话</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patchSettingsInstant(
                        { auto_distill_enabled: !settings.auto_distill_enabled },
                        settings.auto_distill_enabled ? '已关闭定时同步' : '已开启定时同步'
                      )
                    }
                    className={`h-7 px-3 rounded-lg text-[11.5px] font-medium border transition-colors shrink-0 ${
                      settings.auto_distill_enabled
                        ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                        : 'border-[var(--border-hairline)] text-gray-500'
                    }`}
                  >
                    {settings.auto_distill_enabled ? '已开启' : '未开启'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[12.5px] font-medium text-gray-900">定期自动去重整理</div>
                    <div className="text-[11px] text-gray-400">自动合并重复记忆、归档过时条目（支持一键撤销）</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patchSettingsInstant(
                        { dream_enabled: !settings.dream_enabled },
                        settings.dream_enabled ? '已关闭自动整理' : '已开启自动整理'
                      )
                    }
                    className={`h-7 px-3 rounded-lg text-[11.5px] font-medium border transition-colors shrink-0 ${
                      settings.dream_enabled
                        ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                        : 'border-[var(--border-hairline)] text-gray-500'
                    }`}
                  >
                    {settings.dream_enabled ? '已开启' : '未开启'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[12.5px] font-medium text-gray-900">历史对话扫描范围</div>
                    <div className="text-[11px] text-gray-400">扫描本机 AI 历史对话的时间窗口</div>
                  </div>
                  <select
                    value={settings.distill_lookback_days}
                    onChange={(e) =>
                      patchSettingsInstant(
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

              {/* 2. 隐私保护与屏蔽规则 */}
              <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
                <div className="text-[11.5px] font-medium text-gray-400">隐私防线与屏蔽规则</div>

                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3 text-[11.5px] text-gray-600 leading-relaxed">
                  <strong className="text-gray-900">密钥硬拦截永久开启</strong>：API Key、私钥、数据库连接串、JWT 等凭证绝不会入库或发送给任何模型。
                </div>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-[12.5px] font-medium text-gray-900">个人敏感信息自动脱敏</div>
                    <div className="text-[11px] text-gray-400">调用云端模型前自动隐藏手机号、身份证与银行卡号（本地 Ollama 不受限）</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={redactPii}
                    onChange={(e) => setRedactPii(e.target.checked)}
                    className="rounded accent-gray-900"
                  />
                </label>

                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    屏蔽目录或项目（每行一条路径或关键词，永不扫描）
                  </label>
                  <textarea
                    value={blockedPathsText}
                    onChange={(e) => setBlockedPathsText(e.target.value)}
                    rows={3}
                    placeholder={'~/company-secret-repo\nclient-confidential'}
                    className="apple-input w-full py-2 text-[11.5px] font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    隐私笔记标签（带这些标签的笔记仅留本地，绝不发往云端模型）
                  </label>
                  <input
                    value={blockedTagsText}
                    onChange={(e) => setBlockedTagsText(e.target.value)}
                    placeholder="private, 机密, no-ai"
                    className="apple-input h-8.5 text-[12px]"
                  />
                </div>

                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    自定义敏感词（逗号分隔，外发前自动替换脱敏）
                  </label>
                  <input
                    value={customTermsText}
                    onChange={(e) => setCustomTermsText(e.target.value)}
                    placeholder="内部项目代号, 客户全称"
                    className="apple-input h-8.5 text-[12px]"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleSavePrivacy}
                  disabled={savingPrivacy}
                  className="apple-btn-primary w-full h-8.5 text-[12px]"
                >
                  {savingPrivacy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存隐私规则'}
                </button>
              </div>

              {/* 3. 本机 AI 对话采集源（实时生效） */}
              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-gray-400">本机只读 AI 对话采集源</span>
                  <span className="text-[10.5px] text-gray-400">切换立即生效</span>
                </div>
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                  {LOCAL_AGENTS.map((agent) => {
                    const enabled = Boolean(settings.enabled_agents[agent]);
                    return (
                      <div key={agent} className="flex items-center justify-between px-3 py-2">
                        <div className="min-w-0 pr-2">
                          <div className="text-[12px] font-medium text-gray-900">
                            {AGENT_SOURCE_META[agent].label}
                          </div>
                          <div className="text-[10.5px] font-mono text-gray-400 truncate">
                            {AGENT_SOURCE_META[agent].defaultPathsHint}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void toggleAgentEnabled(agent)}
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
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
