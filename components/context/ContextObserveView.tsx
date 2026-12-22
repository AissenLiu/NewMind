'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  Activity,
  ArrowUpRight,
  Check,
  Copy,
  Database,
  LayoutList,
  Loader2,
  MessageSquare,
  NotebookText,
  Play,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import {
  AGENT_SOURCE_META,
  type AgentSessionRecord,
  type AgentSourceType,
  type BrainProjectSummary,
} from '@/lib/brain/types';
import type { IngestSourceKey, IngestSourceSummary } from '@/lib/brain/ingest';
import type { McpTraceLayer, McpTraceSummary } from '@/lib/mcp/audit';
import { LAYER_SHORT_LABEL } from '@/components/context/ContextFlowCanvas';

type ObserveTab = 'calls' | 'ingest';
type ObserveRange = 'today' | '7d' | '30d' | 'all';

type ObserveLog = {
  id: string;
  tool_name: string;
  ok: boolean;
  error: string | null;
  duration_ms: number;
  client_origin: string;
  args_json: string | null;
  created_at: string;
  created_at_iso: string;
  is_today: boolean;
  summary: McpTraceSummary;
};

type ObservePayload = {
  range: ObserveRange;
  stats: {
    totalCalls: number;
    knowledgeHits: number;
    avgDurationMs: number;
    p95DurationMs: number;
    errorCount: number;
    successRate: number;
  };
  timeline: Array<{ label: string; calls: number; hits: number; errors: number }>;
  byClient: Array<{
    client: string;
    calls: number;
    hits: number;
    errors: number;
    avgDurationMs: number;
    lastCalledAt: string;
    isLive: boolean;
    layersHit: Partial<Record<McpTraceLayer, number>>;
    topTools: Array<{ name: string; count: number }>;
  }>;
  byLayer: Array<{ layer: McpTraceLayer; count: number; percent: number }>;
  byTool: Array<{
    name: string;
    calls: number;
    hits: number;
    errors: number;
    avgDurationMs: number;
  }>;
  logs: ObserveLog[];
  ingestion: {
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
};

type SessionDetail = {
  session: AgentSessionRecord | null;
  totalTurns: number;
  turns: Array<{ role: string; content: string }>;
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

const RANGE_OPTIONS: Array<{ id: ObserveRange; label: string }> = [
  { id: 'today', label: '今天' },
  { id: '7d', label: '7 天' },
  { id: '30d', label: '30 天' },
  { id: 'all', label: '全部' },
];

function formatLocalTs(iso: string, isToday: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 16);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  if (isToday) return `${hh}:${mm}:${ss}`;
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

function prettyJson(raw: string | null): string {
  if (!raw) return '{}';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export default function ContextObserveView() {
  const searchParams = useSearchParams();
  const initialTab: ObserveTab = searchParams.get('tab') === 'ingest' ? 'ingest' : 'calls';
  const initialClient = searchParams.get('client') || null;

  const [tab, setTab] = useState<ObserveTab>(initialTab);
  const [range, setRange] = useState<ObserveRange>('7d');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [observe, setObserve] = useState<ObservePayload | null>(null);
  const [sessions, setSessions] = useState<AgentSessionRecord[]>([]);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);

  // Call telemetry filters & selection
  const [clientFilter, setClientFilter] = useState<string | null>(initialClient);
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'err'>('all');
  const [callSearch, setCallSearch] = useState('');
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Ingestion filters & selection
  const [ingestSubTab, setIngestSubTab] = useState<'pipeline' | 'sessions'>('pipeline');
  const [ingestLayerFilter, setIngestLayerFilter] = useState<IngestSourceKey | 'all'>('all');
  const [ingestingSource, setIngestingSource] = useState<IngestSourceKey | 'all' | null>(null);
  const [ingestAgentFilter, setIngestAgentFilter] = useState<AgentSourceType | 'all'>('all');
  const [ingestStatusFilter, setIngestStatusFilter] = useState<'all' | 'discovered' | 'distilled' | 'error'>('all');
  const [ingestSearch, setIngestSearch] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<SessionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Ingestion actions & import drawer
  const [scanning, setScanning] = useState(false);
  const [extractingAll, setExtractingAll] = useState(false);
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [importDrawerOpen, setImportDrawerOpen] = useState(false);
  const [webTitle, setWebTitle] = useState('');
  const [webProjectKey, setWebProjectKey] = useState('global');
  const [webRawText, setWebRawText] = useState('');
  const [importingWeb, setImportingWeb] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const [obsRes, sessRes, ovRes] = await Promise.all([
          fetch(`/api/brain/observe?range=${range}`),
          fetch('/api/brain/sessions?limit=400'),
          fetch('/api/brain/overview'),
        ]);
        if (obsRes.ok) {
          setObserve((await obsRes.json()) as ObservePayload);
        }
        if (sessRes.ok) {
          const s = await sessRes.json();
          setSessions(s.sessions || []);
        }
        if (ovRes.ok) {
          const ov = await ovRes.json();
          setProjects(ov.projects || []);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [range]
  );

  useEffect(() => {
    const t = searchParams.get('tab');
    const c = searchParams.get('client');
    if (t === 'ingest') setTab('ingest');
    else if (t === 'calls') setTab('calls');
    if (c) {
      setTab('calls');
      setClientFilter(c);
    }
  }, [searchParams]);

  useEffect(() => {
    void loadAll(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAll(true);
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  // Load selected session detail (transcript + memories)
  useEffect(() => {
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

  const filteredLogs = useMemo(() => {
    const all = observe?.logs ?? [];
    return all.filter((l) => {
      if (clientFilter && l.client_origin.toLowerCase() !== clientFilter.toLowerCase()) {
        return false;
      }
      if (statusFilter === 'ok' && !l.ok) return false;
      if (statusFilter === 'err' && l.ok) return false;
      if (callSearch.trim()) {
        const q = callSearch.trim().toLowerCase();
        const hay = `${l.client_origin} ${l.tool_name} ${l.summary.action_label} ${l.summary.query || ''} ${l.args_json || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [observe, clientFilter, statusFilter, callSearch]);

  const activeLog = useMemo(() => {
    if (filteredLogs.length === 0) return null;
    if (selectedLogId) {
      const found = filteredLogs.find((l) => l.id === selectedLogId);
      if (found) return found;
    }
    return filteredLogs[0];
  }, [filteredLogs, selectedLogId]);

  const sessionCountsByAgent = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of sessions) {
      map[s.agent_type] = (map[s.agent_type] || 0) + 1;
    }
    return map;
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (ingestAgentFilter !== 'all' && s.agent_type !== ingestAgentFilter) return false;
      if (ingestStatusFilter !== 'all' && s.status !== ingestStatusFilter) return false;
      if (ingestSearch.trim()) {
        const q = ingestSearch.trim().toLowerCase();
        const hay = `${s.title} ${s.project_key} ${s.project_name} ${s.project_cwd} ${s.agent_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, ingestAgentFilter, ingestStatusFilter, ingestSearch]);

  const maxTimelineCalls = useMemo(() => {
    const vals = (observe?.timeline ?? []).map((t) => t.calls);
    return Math.max(1, ...vals);
  }, [observe]);

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  };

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
      await loadAll(true);
      const results = (json.results || []) as Array<{ summary?: string; memoriesCreated?: number; candidatesCreated?: number }>;
      if (results.length === 1 && results[0].summary) {
        notify(results[0].summary);
      } else {
        const m = results.reduce((s, r) => s + (r.memoriesCreated || 0), 0);
        const c = results.reduce((s, r) => s + (r.candidatesCreated || 0), 0);
        notify(`全源入库完成：新增 ${m} 条生效记忆、${c} 条待确认`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '入库失败');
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
      await loadAll(true);
      notify(`发现 ${json.discovered} 段对话（新增 ${json.created}，更新 ${json.updated}）`);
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
      await loadAll(true);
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
      await loadAll(true);
      if (selectedSessionId === sessionId) {
        const dRes = await fetch(`/api/brain/sessions?sessionId=${encodeURIComponent(sessionId)}`);
        if (dRes.ok) setSessionDetail((await dRes.json()) as SessionDetail);
      }
      notify(
        json.skippedReason
          ? '无新增有效对话'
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
    await loadAll(true);
    if (selectedSessionId) {
      const dRes = await fetch(
        `/api/brain/sessions?sessionId=${encodeURIComponent(selectedSessionId)}`
      );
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
      await loadAll(true);
      notify(`已导入 ${json.imported} 段对话`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingWeb(false);
    }
  };

  const hookOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:38749';
  const hookSnippet = JSON.stringify(
    {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: `curl -s -X POST ${hookOrigin}/api/brain/hook -H "Content-Type: application/json" -d '{"agent":"claude_code","cwd":"'"$PWD"'"}' >/dev/null 2>&1 || true`,
              },
            ],
          },
        ],
      },
    },
    null,
    2
  );

  if (loading || !observe) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden relative">
      {/* 顶栏：调用观测 | 入库观测 双视角切换 */}
      <header className="h-14 px-6 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setTab('calls')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'calls'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              调用观测
            </button>
            <button
              type="button"
              onClick={() => setTab('ingest')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'ingest'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Database className="h-3.5 w-3.5" />
              入库观测
              {observe.ingestion.sessionsPending > 0 && (
                <span className="font-mono text-[10.5px] text-amber-600 dark:text-amber-400 tabular-nums">
                  {observe.ingestion.sessionsPending}
                </span>
              )}
            </button>
          </div>

          {toast && <span className="text-[11.5px] text-gray-400 truncate">· {toast}</span>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {tab === 'calls' ? (
            <>
              <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[11.5px]">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRange(opt.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      range === opt.id
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => loadAll(false)}
                disabled={refreshing}
                title="刷新观测数据"
                className="apple-btn-secondary h-8 w-8 px-0 justify-center"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleScan}
                disabled={scanning}
                className="apple-btn-secondary h-8 px-3 text-[12px]"
              >
                {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radar className="h-3.5 w-3.5" />}
                扫描对话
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
                全源一键入库
              </button>
              <button
                type="button"
                onClick={() => setImportDrawerOpen(true)}
                className="apple-btn-secondary h-8 px-2.5 text-[12px]"
              >
                <Upload className="h-3.5 w-3.5" />
                导入与 Hook
              </button>
            </>
          )}
        </div>
      </header>

      {/* ==================== 视角一：调用观测（Magpie Usage + Routing Trace） ==================== */}
      {tab === 'calls' ? (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* 上半区：指标 + 趋势图 + 来源占比 + 客户端分布 */}
          <div className="px-6 py-4 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 space-y-4 shrink-0">
            {/* 4 项核心 KPI */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="text-[11px] text-gray-400">MCP 调用次数</div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-[22px] font-semibold tracking-[-0.03em] text-gray-900 tabular-nums leading-none">
                    {observe.stats.totalCalls}
                  </span>
                  <span className="font-mono text-[11px] text-gray-400">
                    {observe.byClient.length} 接入方
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="text-[11px] text-gray-400">返回知识条目</div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-[22px] font-semibold tracking-[-0.03em] text-gray-900 tabular-nums leading-none">
                    {observe.stats.knowledgeHits}
                  </span>
                  <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                    {observe.stats.totalCalls > 0
                      ? `均 ${(observe.stats.knowledgeHits / observe.stats.totalCalls).toFixed(1)} 条/次`
                      : '—'}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="text-[11px] text-gray-400">平均响应耗时</div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-[22px] font-semibold tracking-[-0.03em] text-gray-900 tabular-nums leading-none">
                    {observe.stats.avgDurationMs}
                    <span className="ml-0.5 text-[12px] font-normal text-gray-400">ms</span>
                  </span>
                  <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                    P95 {observe.stats.p95DurationMs}ms
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="text-[11px] text-gray-400">调用成功率</div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-[22px] font-semibold tracking-[-0.03em] text-gray-900 tabular-nums leading-none">
                    {observe.stats.successRate}%
                  </span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      observe.stats.errorCount > 0 ? 'text-red-500' : 'text-gray-400'
                    }`}
                  >
                    {observe.stats.errorCount > 0 ? `${observe.stats.errorCount} 次异常` : '0 异常'}
                  </span>
                </div>
              </div>
            </div>

            {/* 3 列观测图表：调用趋势 + 知识命中分布 + 接入方/工具排行 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              {/* 调用活动柱状图 */}
              <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="flex items-center justify-between text-[11.5px] mb-2.5">
                  <span className="font-medium text-gray-700">调用活动趋势</span>
                  <span className="font-mono text-[10.5px] text-gray-400">
                    {range === 'today' ? '按小时' : '按日'}
                  </span>
                </div>
                <div className="h-[68px] flex items-end gap-[3px]">
                  {observe.timeline.map((bucket) => {
                    const pct = bucket.calls > 0 ? Math.max(12, Math.round((bucket.calls / maxTimelineCalls) * 100)) : 4;
                    return (
                      <div
                        key={bucket.label}
                        title={`${bucket.label} · ${bucket.calls} 次调用 · 命中 ${bucket.hits} 条知识${bucket.errors > 0 ? ` · ${bucket.errors} 异常` : ''}`}
                        className="group relative flex-1 h-full flex items-end"
                      >
                        <div
                          style={{ height: `${pct}%` }}
                          className={`w-full rounded-t-[3px] transition-all ${
                            bucket.errors > 0
                              ? 'bg-red-400/80'
                              : bucket.calls > 0
                              ? 'bg-gray-900/80 dark:bg-white/80 group-hover:bg-emerald-500'
                              : 'bg-gray-200/70 dark:bg-gray-800'
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="mt-1.5 flex justify-between font-mono text-[10px] text-gray-400">
                  <span>{observe.timeline[0]?.label}</span>
                  <span>{observe.timeline[Math.floor(observe.timeline.length / 2)]?.label}</span>
                  <span>{observe.timeline[observe.timeline.length - 1]?.label}</span>
                </div>
              </div>

              {/* 知识来源命中分布 */}
              <div className="lg:col-span-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="flex items-center justify-between text-[11.5px] mb-2.5">
                  <span className="font-medium text-gray-700">知识来源命中占比</span>
                  <span className="font-mono text-[10.5px] text-gray-400">按条目</span>
                </div>
                <div className="space-y-2">
                  {observe.byLayer.slice(0, 4).map((item) => (
                    <div key={item.layer} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-gray-600">{LAYER_SHORT_LABEL[item.layer]}</span>
                        <span className="font-mono text-gray-400 tabular-nums">
                          {item.count} · {item.percent}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                        <div
                          style={{ width: `${item.count > 0 ? Math.max(4, item.percent) : 0}%` }}
                          className="h-full rounded-full bg-emerald-500/80 transition-all"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 工具调用排行 */}
              <div className="lg:col-span-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="flex items-center justify-between text-[11.5px] mb-2">
                  <span className="font-medium text-gray-700">高频工具</span>
                  <span className="font-mono text-[10.5px] text-gray-400">次 / 耗时</span>
                </div>
                {observe.byTool.length === 0 ? (
                  <div className="h-[76px] flex items-center justify-center text-[11.5px] text-gray-400">
                    暂无数据
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {observe.byTool.slice(0, 4).map((t) => (
                      <div
                        key={t.name}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <code className="font-mono text-gray-700 truncate">{t.name}</code>
                        <span className="font-mono text-gray-400 tabular-nums shrink-0">
                          {t.calls} · {t.avgDurationMs}ms
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 下半区：左调用流水表 + 右调用链路详情检查器 */}
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
            {/* 左：可筛选调用流水 */}
            <div className="lg:col-span-7 flex flex-col min-h-0 overflow-hidden">
              <div className="px-5 py-2.5 border-b border-[var(--border-hairline)] flex flex-wrap items-center gap-2 shrink-0">
                <div className="flex items-center gap-1 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setClientFilter(null)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      !clientFilter
                        ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    全部
                  </button>
                  {observe.byClient.map((c) => {
                    const active = clientFilter?.toLowerCase() === c.client.toLowerCase();
                    return (
                      <button
                        key={c.client}
                        type="button"
                        onClick={() => setClientFilter(active ? null : c.client)}
                        className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                          active
                            ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                            : 'text-gray-500 hover:text-gray-900'
                        }`}
                      >
                        {c.isLive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
                        {c.client}
                        <span className="font-mono text-[10px] opacity-70">{c.calls}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5 ml-auto">
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as 'all' | 'ok' | 'err')}
                    className="apple-input h-7 text-[11.5px] w-20"
                  >
                    <option value="all">全部状态</option>
                    <option value="ok">成功</option>
                    <option value="err">异常</option>
                  </select>
                  <div className="relative w-40">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
                    <input
                      value={callSearch}
                      onChange={(e) => setCallSearch(e.target.value)}
                      placeholder="筛选工具或查询..."
                      className="apple-input h-7 pl-7 pr-2 text-[11.5px]"
                    />
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {filteredLogs.length === 0 ? (
                  <div className="flex h-48 items-center justify-center text-[12.5px] text-gray-400">
                    当前时间范围内暂无匹配的 MCP 调用记录
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {filteredLogs.map((log) => {
                      const isSelected = activeLog?.id === log.id;
                      return (
                        <button
                          key={log.id}
                          type="button"
                          onClick={() => setSelectedLogId(log.id)}
                          className={`w-full text-left px-5 py-2.5 flex items-center justify-between gap-3 text-[12px] transition-colors ${
                            isSelected
                              ? 'bg-[var(--surface-sidebar-active)]'
                              : 'hover:bg-[var(--surface-inspector)]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                log.ok ? 'bg-emerald-500' : 'bg-red-500'
                              }`}
                            />
                            <span className="font-medium text-gray-900 shrink-0">
                              {log.client_origin}
                            </span>
                            <code className="font-mono text-[11px] text-gray-600 shrink-0">
                              {log.tool_name}
                            </code>
                            <span className="text-gray-400 truncate">
                              {log.summary.query ? `· ${log.summary.query}` : `· ${log.summary.action_label}`}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {log.summary.layers_hit.slice(0, 2).map((l) => (
                              <span
                                key={l}
                                className="hidden sm:inline-flex rounded bg-[var(--surface-elevated)] border border-[var(--border-hairline)] px-1.5 py-0.5 text-[10px] text-gray-500"
                              >
                                {LAYER_SHORT_LABEL[l]}
                              </span>
                            ))}
                            {log.summary.hit_count > 0 && (
                              <span className="font-mono text-[10.5px] text-emerald-600 dark:text-emerald-400 tabular-nums">
                                {log.summary.hit_count}条
                              </span>
                            )}
                            <span className="font-mono text-[10.5px] text-gray-400 tabular-nums w-10 text-right">
                              {log.duration_ms}ms
                            </span>
                            <span className="font-mono text-[10.5px] text-gray-400 tabular-nums w-16 text-right">
                              {formatLocalTs(log.created_at_iso, log.is_today)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* 右：单次调用深度检查器（路由步骤 + 返回知识 + 原始参数） */}
            <div className="lg:col-span-5 flex flex-col min-h-0 overflow-y-auto bg-[var(--surface-inspector)]/40 p-5 space-y-4">
              {!activeLog ? (
                <div className="flex h-full items-center justify-center text-[12px] text-gray-400">
                  点击左侧任意调用记录查看路由与知识明细
                </div>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Terminal className="h-3.5 w-3.5 text-gray-400 shrink-0" />
                        <span className="text-[13.5px] font-semibold text-gray-900">
                          {activeLog.client_origin}
                        </span>
                        <span className="text-gray-300">→</span>
                        <code className="font-mono text-[12px] px-1.5 py-0.5 rounded bg-[var(--surface-elevated)] border border-[var(--border-hairline)] text-gray-800">
                          {activeLog.tool_name}
                        </code>
                      </div>
                      <div className="text-[11px] font-mono text-gray-400 flex items-center gap-2">
                        <span className={activeLog.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}>
                          {activeLog.ok ? '200 OK' : 'ERROR'}
                        </span>
                        <span>·</span>
                        <span>{activeLog.duration_ms}ms</span>
                        <span>·</span>
                        <span>{new Date(activeLog.created_at_iso).toLocaleString('zh-CN')}</span>
                      </div>
                    </div>
                  </div>

                  {/* 路由意图与命中层 */}
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px] text-gray-400">
                      <span>{activeLog.summary.action_label}</span>
                      <span className="font-mono">
                        {activeLog.summary.route_mode === 'explicit'
                          ? '定向检索'
                          : activeLog.summary.route_mode === 'auto'
                          ? '自动路由'
                          : '直连工具'}
                        {activeLog.summary.matched_project ? ` · ${activeLog.summary.matched_project}` : ''}
                      </span>
                    </div>
                    {activeLog.summary.query && (
                      <div className="text-[13px] font-medium text-gray-900">
                        「{activeLog.summary.query}」
                      </div>
                    )}
                    {activeLog.summary.layers_hit.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {activeLog.summary.layers_hit.map((l) => (
                          <span
                            key={l}
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400"
                          >
                            {LAYER_SHORT_LABEL[l]}
                            {activeLog.summary.layer_counts?.[l] ? (
                              <span className="font-mono">×{activeLog.summary.layer_counts[l]}</span>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 返回给 Agent 的知识明细 */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                      <span>返回给 Agent 的知识</span>
                      <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                        {activeLog.summary.hit_count} 条
                      </span>
                    </div>
                    {activeLog.summary.items.length > 0 ? (
                      <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                        {activeLog.summary.items.map((item, idx) => (
                          <div
                            key={`${item.layer}-${item.id || idx}`}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-[12px]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-gray-500 shrink-0">
                                {LAYER_SHORT_LABEL[item.layer]}
                              </span>
                              <span className="text-gray-800 truncate">{item.title}</span>
                            </div>
                            {typeof item.score === 'number' && (
                              <span className="font-mono text-[10.5px] text-gray-400 tabular-nums shrink-0">
                                {Math.round(item.score * 100)}%
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3.5 py-3 text-[12px] text-gray-400">
                        {activeLog.ok
                          ? '本次调用未返回具体知识条目'
                          : `错误信息：${activeLog.error || '未知错误'}`}
                      </div>
                    )}
                  </div>

                  {/* 原始请求参数（仿 Magpie call-body） */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                      <span>请求参数 Payload</span>
                      <button
                        type="button"
                        onClick={() => copyText('args', prettyJson(activeLog.args_json))}
                        className="inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-gray-900"
                      >
                        {copiedKey === 'args' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        {copiedKey === 'args' ? '已复制' : '复制'}
                      </button>
                    </div>
                    <pre className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 text-[11px] font-mono text-gray-600 overflow-x-auto leading-relaxed max-h-48">
                      {prettyJson(activeLog.args_json)}
                    </pre>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ==================== 视角二：四源统一入库观测（待办 / 笔记 / 知识库 / AI 会话） ==================== */
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* 顶部四源统一入库管道卡片 */}
          <div className="px-6 py-4 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
            {(observe.ingestion.sources ?? []).map((src) => {
              const meta = INGEST_SOURCE_META[src.source];
              const Icon = meta.icon;
              const pct =
                src.totalItems > 0
                  ? Math.min(100, Math.round((src.ingestedItems / src.totalItems) * 100))
                  : 0;
              const busy = ingestingSource === src.source || ingestingSource === 'all';

              const isCardSelected =
                (src.source === 'sessions' && ingestSubTab === 'sessions') ||
                (ingestSubTab === 'pipeline' && ingestLayerFilter === src.source);

              return (
                <div
                  key={src.source}
                  onClick={() => {
                    if (src.source === 'sessions') {
                      setIngestSubTab('sessions');
                    } else {
                      setIngestSubTab('pipeline');
                      setIngestLayerFilter((prev) => (prev === src.source ? 'all' : src.source));
                    }
                  }}
                  className={`cursor-pointer rounded-xl border bg-[var(--surface-elevated)] px-4 py-3 space-y-2.5 transition-all ${
                    isCardSelected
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
                      {busy ? '入库中...' : '立即入库'}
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
                      产记忆 {src.memoriesProduced}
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
                      <span>{src.pendingItems > 0 ? `待入库 ${src.pendingItems}` : '已全部同步'}</span>
                      <span className="font-mono tabular-nums">{pct}%</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 下半区：左（四源入库流水 / AI 会话明细）+ 右（检查器 / 最近全源入库记忆） */}
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
            <div className="lg:col-span-7 flex flex-col min-h-0 overflow-hidden">
              <div className="px-5 py-2.5 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      setIngestSubTab('pipeline');
                      setSelectedSessionId(null);
                    }}
                    className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                      ingestSubTab === 'pipeline'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    四源入库流水
                  </button>
                  <button
                    type="button"
                    onClick={() => setIngestSubTab('sessions')}
                    className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                      ingestSubTab === 'sessions'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    AI 会话队列 ({sessions.length})
                  </button>
                </div>

                {ingestSubTab === 'pipeline' ? (
                  <div className="flex items-center gap-1 flex-wrap">
                    {(['all', 'tasks', 'notes', 'kb', 'sessions'] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setIngestLayerFilter(k)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          ingestLayerFilter === k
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
                      value={ingestStatusFilter}
                      onChange={(e) =>
                        setIngestStatusFilter(
                          e.target.value as 'all' | 'discovered' | 'distilled' | 'error'
                        )
                      }
                      className="apple-input h-7 text-[11.5px] w-22"
                    >
                      <option value="all">全部状态</option>
                      <option value="discovered">待提炼</option>
                      <option value="distilled">已入库</option>
                      <option value="error">异常</option>
                    </select>
                    <div className="relative w-36">
                      <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
                      <input
                        value={ingestSearch}
                        onChange={(e) => setIngestSearch(e.target.value)}
                        placeholder="搜索会话..."
                        className="apple-input h-7 pl-7 pr-2 text-[11.5px]"
                      />
                    </div>
                  </div>
                )}
              </div>

              {ingestSubTab === 'pipeline' ? (
                <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
                  {/* 最近入库批次日志 */}
                  {(observe.ingestion.recentLogs ?? [])
                    .filter((l) => ingestLayerFilter === 'all' || l.source_layer === ingestLayerFilter)
                    .map((log) => (
                      <div
                        key={log.id}
                        className="px-5 py-3 flex items-center justify-between gap-3 text-[12px]"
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
                          <span>{new Date(log.created_at_iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                      </div>
                    ))}

                  {/* 已同步的单条资料记录（笔记/待办/知识库文档） */}
                  {(observe.ingestion.recentItems ?? [])
                    .filter((it) => ingestLayerFilter === 'all' || it.source_layer === ingestLayerFilter)
                    .map((it) => (
                      <div
                        key={it.id}
                        className="px-5 py-2.5 flex items-center justify-between gap-3 text-[12px] bg-[var(--surface-inspector)]/30"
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
                          <span>已入湖</span>
                        </div>
                      </div>
                    ))}

                  {(observe.ingestion.recentLogs ?? []).filter(
                    (l) => ingestLayerFilter === 'all' || l.source_layer === ingestLayerFilter
                  ).length === 0 &&
                    (observe.ingestion.recentItems ?? []).filter(
                      (it) => ingestLayerFilter === 'all' || it.source_layer === ingestLayerFilter
                    ).length === 0 && (
                      <div className="flex h-52 flex-col items-center justify-center gap-2.5 text-center px-6">
                        <p className="text-[12.5px] text-gray-400">
                          还没有四源入库流水记录（已发现 {observe.ingestion.sessionsTotal} 段本机会话与工作台资料待入湖）
                        </p>
                        <button
                          type="button"
                          disabled={ingestingSource !== null}
                          onClick={() => handleRunIngest('all')}
                          className="apple-btn-primary h-8 px-3.5 text-[12px]"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          执行全源一键入库
                        </button>
                      </div>
                    )}
                </div>
              ) : (
                /* AI 会话明细子视图 */
                <>
                  <div className="px-5 py-2 border-b border-[var(--border-hairline)] flex items-center gap-1 flex-wrap shrink-0 bg-[var(--surface-inspector)]/30">
                    <button
                      type="button"
                      onClick={() => setIngestAgentFilter('all')}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        ingestAgentFilter === 'all'
                          ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                          : 'text-gray-500 hover:text-gray-900'
                      }`}
                    >
                      全部 {sessions.length}
                    </button>
                    {Object.entries(sessionCountsByAgent)
                      .sort((a, b) => b[1] - a[1])
                      .map(([agent, cnt]) => {
                        const active = ingestAgentFilter === agent;
                        return (
                          <button
                            key={agent}
                            type="button"
                            onClick={() =>
                              setIngestAgentFilter(active ? 'all' : (agent as AgentSourceType))
                            }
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
                    <button
                      type="button"
                      onClick={handleExtractBatch}
                      disabled={extractingAll}
                      className="ml-auto text-[11px] font-medium text-gray-700 hover:text-gray-900"
                    >
                      {extractingAll ? '批量提炼中...' : '批量提炼前 5 段 →'}
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto">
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
                      <div className="divide-y divide-[var(--border-hairline)]">
                        {filteredSessions.map((s) => {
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
                                    {s.project_key === 'global'
                                      ? '通用'
                                      : s.project_name || s.project_key.replace(/^project:(?:dir:)?/, '')}
                                  </span>
                                  <span>·</span>
                                  <span className="tabular-nums">
                                    {s.cursor_offset}/{s.message_count} msgs
                                  </span>
                                  <span>·</span>
                                  <span>
                                    {new Date(s.session_updated_at).toLocaleDateString('zh-CN')}
                                  </span>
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
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* 右：会话入库检查器（选中会话时展示该会话提炼的记忆+原文；未选中时展示最近入库记忆流水） */}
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
                          {sessionDetail?.session?.project_cwd || sessionDetail?.session?.project_name || sessionDetail?.session?.project_key}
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

                    {/* 该会话入库的记忆 */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                        <span>本会话提炼入库的记忆</span>
                        <span className="font-mono text-[11px] text-gray-400">
                          {sessionDetail?.memories.length ?? 0} 条
                        </span>
                      </div>
                      {!sessionDetail || sessionDetail.memories.length === 0 ? (
                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3.5 py-3 text-[12px] text-gray-400">
                          尚未从此会话提炼记忆，可点击左侧「提炼」立即入库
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

                    {/* 会话原文片段预览 */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                        <span className="flex items-center gap-1.5">
                          <MessageSquare className="h-3.5 w-3.5 text-gray-400" />
                          对话原文预览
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
                          {sessionDetail.turns.slice(-10).map((turn, idx) => (
                            <div
                              key={idx}
                              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3.5 py-2.5 space-y-1"
                            >
                              <div className="font-mono text-[10px] uppercase tracking-wide text-gray-400">
                                {turn.role === 'user' ? 'USER' : 'ASSISTANT'}
                              </div>
                              <p className="text-[12px] text-gray-700 whitespace-pre-wrap line-clamp-5 leading-relaxed">
                                {turn.content}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )
              ) : (
                /* 默认：最近全源入库记忆流水 */
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-gray-900">最近入湖记忆与技能</span>
                    <Link
                      href="/context/memory?view=graph"
                      className="inline-flex items-center gap-1 text-[11.5px] text-gray-500 hover:text-gray-900"
                    >
                      查看知识图谱
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  </div>
                  {observe.ingestion.recentMemories.length === 0 ? (
                    <div className="py-12 text-center text-[12px] text-gray-400">
                      暂无入湖记忆，点击上方「全源一键入库」即可将待办、笔记、知识库与会话统一入湖
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                      {observe.ingestion.recentMemories.slice(0, 15).map((m) => (
                        <div key={m.id} className="p-3.5 flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[10.5px] text-gray-400">
                              <span className="font-mono text-gray-600">
                                {KIND_SHORT[m.kind] || m.kind}
                              </span>
                              <span>·</span>
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500">
                                {SOURCE_BADGE_MAP[m.source_layer || 'manual'] || '手动'}
                              </span>
                              <span>·</span>
                              <span className="truncate">
                                {m.project_key === 'global'
                                  ? '通用'
                                  : m.project_name || m.project_key.replace(/^project:(?:dir:)?/, '')}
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
                                title="确认入库"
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
        </div>
      )}

      {/* 右侧抽屉：网页 AI 对话导入 + Claude Code Hook */}
      {importDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setImportDrawerOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[430px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <span className="text-[13.5px] font-semibold text-gray-900">导入与自动触发</span>
              <button
                type="button"
                onClick={() => setImportDrawerOpen(false)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              <form onSubmit={handleImportWeb} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-gray-500">导入网页 AI 对话</span>
                  <label className="text-[11.5px] text-gray-700 hover:underline cursor-pointer">
                    选择 JSON / MD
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
                    className="apple-input h-8 text-[12px]"
                  />
                  <select
                    value={webProjectKey}
                    onChange={(e) => setWebProjectKey(e.target.value)}
                    className="apple-input h-8 text-[12px]"
                  >
                    <option value="global">通用（无特定项目）</option>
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
                  rows={5}
                  placeholder="粘贴 ChatGPT / Claude 导出 JSON 或对话文本..."
                  className="apple-input w-full py-2 text-[11.5px] font-mono"
                />
                <button
                  type="submit"
                  disabled={importingWeb || !webRawText.trim()}
                  className="apple-btn-primary w-full h-8 text-[12px]"
                >
                  {importingWeb ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  导入到入库队列
                </button>
              </form>

              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-gray-500">
                    Claude Code 对话结束自动入库 Hook
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('hook', hookSnippet)}
                    className="inline-flex items-center gap-1 text-[11.5px] text-gray-600 hover:text-gray-900"
                  >
                    {copiedKey === 'hook' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'hook' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="rounded-lg bg-[var(--surface-subtle)] border border-[var(--border-hairline)] p-2.5 text-[10.5px] font-mono text-gray-500 overflow-x-auto leading-relaxed">
                  {hookSnippet}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
