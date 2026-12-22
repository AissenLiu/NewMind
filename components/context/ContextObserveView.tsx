'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  Activity,
  ArrowUpRight,
  Check,
  Copy,
  Cpu,
  Loader2,
  Play,
  Plug,
  RefreshCw,
  Search,
  Terminal,
} from 'lucide-react';
import type { McpTraceLayer, McpTraceSummary } from '@/lib/mcp/audit';
import type { TokenLedgerOverview } from '@/lib/brain/ledger';
import type { DaemonJobKey, SchedulerJobState } from '@/lib/brain/scheduler';
import { LAYER_SHORT_LABEL } from '@/components/context/ContextFlowCanvas';

type ObserveTab = 'calls' | 'engine';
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
};

type DaemonPayload = {
  daemonRunning: boolean;
  runningJobs: DaemonJobKey[];
  jobs: SchedulerJobState[];
  syncQueue: {
    pending: number;
    running: number;
    retryWait: number;
    pausedNoEngine: number;
    failed: number;
    syncedMemories: number;
    syncedNotes: number;
    syncedSessions: number;
    softDeleted: number;
  };
  ledger: TokenLedgerOverview;
};

const RANGE_OPTIONS: Array<{ id: ObserveRange; label: string }> = [
  { id: 'today', label: '今天' },
  { id: '7d', label: '7 天' },
  { id: '30d', label: '30 天' },
  { id: 'all', label: '全部' },
];

const JOB_LABELS: Record<DaemonJobKey, { title: string; desc: string }> = {
  sync_worker: { title: '语义索引更新', desc: '将最新记忆、笔记与会话同步到语义搜索引擎' },
  four_source_ingest: { title: '定时上下文同步', desc: '按设定频率扫描待办、笔记、知识库与本机 AI 对话' },
  dream_and_wiki: { title: '定期整理与百科更新', desc: '合并重复记忆、归档过时条目，并按需刷新个人百科' },
};

const JOB_STATUS_LABEL: Record<string, string> = {
  idle: '空闲',
  ok: '正常',
  running: '运行中',
  error: '异常',
  skipped: '已跳过',
};

const CATEGORY_LABELS: Record<string, string> = {
  distill_sessions: '对话记忆提炼',
  ingest_notes: '笔记与待办同步',
  ingest_kb: '知识库摘要提炼',
  dream: '自动去重整理',
  wiki: '个人百科更新',
  embed_sync: '语义索引构建',
  chat: 'AI 对话问答',
};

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
  const initialClient = searchParams.get('client') || null;
  const initialTab: ObserveTab = searchParams.get('tab') === 'engine' ? 'engine' : 'calls';

  const [tab, setTab] = useState<ObserveTab>(initialTab);
  const [range, setRange] = useState<ObserveRange>('7d');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [observe, setObserve] = useState<ObservePayload | null>(null);
  const [daemon, setDaemon] = useState<DaemonPayload | null>(null);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [llmBudget, setLlmBudget] = useState<number>(200000);
  const [embedBudget, setEmbedBudget] = useState<number>(500000);
  const [savingBudget, setSavingBudget] = useState(false);
  const budgetInitedRef = useRef(false);

  const [clientFilter, setClientFilter] = useState<string | null>(initialClient);
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'err'>('all');
  const [callSearch, setCallSearch] = useState('');
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const [obsRes, dmRes] = await Promise.all([
          fetch(`/api/brain/observe?range=${range}`),
          fetch('/api/brain/daemon'),
        ]);
        if (obsRes.ok) setObserve((await obsRes.json()) as ObservePayload);
        if (dmRes.ok) {
          const dm = (await dmRes.json()) as DaemonPayload;
          setDaemon(dm);
          if (!budgetInitedRef.current && dm.ledger?.today) {
            setLlmBudget(dm.ledger.today.llmBudget);
            setEmbedBudget(dm.ledger.today.embedBudget);
            budgetInitedRef.current = true;
          }
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [range]
  );

  useEffect(() => {
    const c = searchParams.get('client');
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

  const maxTimelineCalls = useMemo(() => {
    const vals = (observe?.timeline ?? []).map((t) => t.calls);
    return Math.max(1, ...vals);
  }, [observe]);

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  };

  const triggerDaemon = async (action: string, jobKey?: DaemonJobKey) => {
    try {
      setRunningAction(jobKey || action);
      const res = await fetch('/api/brain/daemon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, jobKey }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '执行失败');
      await loadAll(true);
      notify(json.summary || '执行完成');
    } catch (err) {
      notify(err instanceof Error ? err.message : '执行失败');
    } finally {
      setRunningAction(null);
    }
  };

  const handleSaveBudget = async () => {
    try {
      setSavingBudget(true);
      const res = await fetch('/api/brain/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          daily_llm_token_budget: llmBudget,
          daily_embed_char_budget: embedBudget,
        }),
      });
      if (!res.ok) throw new Error('保存限额失败');
      await loadAll(true);
      notify('后台每日用量上限已保存');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingBudget(false);
    }
  };

  if (loading || !observe) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const jobMap = new Map((daemon?.jobs ?? []).map((j) => [j.job_key, j]));

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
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
              MCP 调用记录
            </button>
            <button
              type="button"
              onClick={() => setTab('engine')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'engine'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Cpu className="h-3.5 w-3.5" />
              后台任务与用量
            </button>
          </div>
          {toast && <span className="text-[11.5px] text-gray-400 truncate">· {toast}</span>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {tab === 'calls' && (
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
          )}
          <button
            type="button"
            onClick={() => loadAll(false)}
            disabled={refreshing}
            title="刷新观测数据"
            className="apple-btn-secondary h-8 w-8 px-0 justify-center"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {tab === 'calls' ? (
        observe.stats.totalCalls === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center px-6 text-center max-w-md mx-auto space-y-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-500">
              <Plug className="h-5 w-5" />
            </div>
            <h3 className="text-[14.5px] font-semibold text-gray-900">
              当前时间范围内暂无外部 AI 调用记录
            </h3>
            <p className="text-[12px] text-gray-400 leading-relaxed">
              将 Claude Code、Cursor、Antigravity 或 Codex 接入 NewMind 后，每次检索与命中明细都会实时记录在这里。
            </p>
            <Link href="/context/connect" className="apple-btn-primary h-8.5 px-4 text-[12px]">
              前往接入外部 AI
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        ) : (
        <div className="flex-1 overflow-y-auto flex flex-col">
          <div className="px-6 py-4 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 space-y-3.5 shrink-0">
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

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-4 py-3">
                <div className="flex items-center justify-between text-[11.5px] mb-2.5">
                  <span className="font-medium text-gray-700">调用活动趋势</span>
                  <span className="font-mono text-[10.5px] text-gray-400">
                    {range === 'today' ? '按小时' : '按日'}
                  </span>
                </div>
                <div className="h-[68px] flex items-end gap-[3px]">
                  {observe.timeline.map((bucket) => {
                    const pct =
                      bucket.calls > 0
                        ? Math.max(12, Math.round((bucket.calls / maxTimelineCalls) * 100))
                        : 4;
                    return (
                      <div
                        key={bucket.label}
                        title={`${bucket.label} · ${bucket.calls} 次调用 · 命中 ${bucket.hits} 条知识`}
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
                      <div key={t.name} className="flex items-center justify-between gap-2 text-[11px]">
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

          <div className="grid grid-cols-1 lg:grid-cols-12 h-[540px] lg:h-[600px] shrink-0 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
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
                  <div className="flex h-48 flex-col items-center justify-center gap-2 text-[12.5px] text-gray-400">
                    <span>没有符合当前筛选条件的调用记录</span>
                    {(clientFilter || statusFilter !== 'all' || callSearch.trim()) && (
                      <button
                        type="button"
                        onClick={() => {
                          setClientFilter(null);
                          setStatusFilter('all');
                          setCallSearch('');
                        }}
                        className="apple-btn-secondary h-7 px-2.5 text-[11.5px]"
                      >
                        重置筛选
                      </button>
                    )}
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

            <div className="lg:col-span-5 flex flex-col min-h-0 overflow-y-auto bg-[var(--surface-inspector)]/40 p-5 space-y-4">
              {!activeLog ? (
                <div className="flex h-full items-center justify-center text-[12px] text-gray-400">
                  点击左侧任意调用记录查看路由与知识明细
                </div>
              ) : (
                <>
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
        )
      ) : (
        /* ==================== 视角二：后台同步任务与 7 日模型用量 ==================== */
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-5xl space-y-6">
            {/* 1. 后台同步与语义索引状态 */}
            <section className="apple-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      daemon?.daemonRunning ? 'bg-emerald-500 animate-pulse' : 'bg-gray-400'
                    }`}
                  />
                  <div>
                    <div className="text-[14px] font-semibold text-gray-900">
                      后台同步与语义索引
                    </div>
                    <div className="text-[11.5px] text-gray-400">
                      最小化到托盘后仍在后台安静运行，自动保持上下文与语义搜索最新
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={runningAction !== null}
                  onClick={() => void triggerDaemon('backfill_sync')}
                  className="apple-btn-primary h-8 px-3 text-[12px]"
                >
                  {runningAction === 'backfill_sync' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  刷新语义索引
                </button>
              </div>

              {daemon && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  {[
                    { label: '待建立索引', value: daemon.syncQueue.pending + daemon.syncQueue.retryWait },
                    { label: '已索引记忆', value: daemon.syncQueue.syncedMemories },
                    { label: '已索引笔记', value: daemon.syncQueue.syncedNotes },
                    { label: '已索引会话', value: daemon.syncQueue.syncedSessions },
                    { label: '待清理回收', value: daemon.syncQueue.softDeleted },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 px-3.5 py-2.5"
                    >
                      <div className="text-[11px] text-gray-400">{item.label}</div>
                      <div className="mt-1 text-[19px] font-semibold font-mono text-gray-900 tabular-nums">
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                {(['sync_worker', 'four_source_ingest', 'dream_and_wiki'] as DaemonJobKey[]).map(
                  (key) => {
                    const st = jobMap.get(key);
                    const meta = JOB_LABELS[key];
                    const busy = runningAction === key || daemon?.runningJobs.includes(key);
                    const rawStatus = st?.last_status || 'idle';
                    return (
                      <div
                        key={key}
                        className="px-4 py-3 flex items-center justify-between gap-3 text-[12px]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-gray-900">{meta.title}</span>
                            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] text-gray-500">
                              {JOB_STATUS_LABEL[rawStatus] || rawStatus}
                            </span>
                          </div>
                          <div className="text-[11px] text-gray-400 truncate mt-0.5">
                            {st?.last_summary || meta.desc}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          {st?.last_run_at && (
                            <span className="hidden sm:inline font-mono text-[10.5px] text-gray-400">
                              {new Date(st.last_run_at).toLocaleTimeString('zh-CN', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void triggerDaemon('run_job', key)}
                            className="apple-btn-secondary h-7 px-2.5 text-[11px]"
                          >
                            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                            立即运行
                          </button>
                        </div>
                      </div>
                    );
                  }
                )}
              </div>
            </section>

            {/* 2. 近 7 天模型用量统计 */}
            {daemon?.ledger && (
              <section className="apple-card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[14px] font-semibold text-gray-900">近 7 天模型用量统计</div>
                    <div className="text-[11.5px] text-gray-400">
                      区分云端 API 消耗与本机 Ollama 免费用量，方便掌控成本
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-gray-400">
                    今日限额已用 {daemon.ledger.today.llmPercent}%
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-[var(--border-hairline)] p-4 space-y-2">
                    <div className="text-[11.5px] font-medium text-gray-600">近 7 天每日 Token 消耗</div>
                    <div className="divide-y divide-[var(--border-hairline)]">
                      {daemon.ledger.recentDays.map((d) => (
                        <div
                          key={d.dayKey}
                          className="py-1.5 flex items-center justify-between text-[11.5px] font-mono"
                        >
                          <span className="text-gray-500">{d.dayKey}</span>
                          <div className="flex items-center gap-3 tabular-nums">
                            <span className="text-gray-900">{d.cloudTokens.toLocaleString()} 云端</span>
                            <span className="text-emerald-600 dark:text-emerald-400">
                              {d.localTokens.toLocaleString()} 本地
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border-hairline)] p-4 space-y-2">
                    <div className="text-[11.5px] font-medium text-gray-600">按任务类型分布</div>
                    {daemon.ledger.byCategory.length === 0 ? (
                      <div className="py-8 text-center text-[12px] text-gray-400">
                        近 7 天暂无后台模型调用记录
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border-hairline)]">
                        {daemon.ledger.byCategory.map((c) => (
                          <div
                            key={c.category}
                            className="py-2 flex items-center justify-between text-[11.5px]"
                          >
                            <span className="text-gray-700">
                              {CATEGORY_LABELS[c.category] || c.category}
                            </span>
                            <span className="font-mono text-gray-500 tabular-nums">
                              {c.totalTokens > 0
                                ? `${c.totalTokens.toLocaleString()} tok`
                                : `${c.embedChars.toLocaleString()} chars`}{' '}
                              · {c.calls} 次
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* 后台自动任务每日用量保护（就地调节） */}
                <div className="border-t border-[var(--border-hairline)] pt-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-medium text-gray-600">后台自动任务每日用量保护</span>
                    <span className="text-gray-400">
                      达到上限后自动暂停后台同步以防 API 余额刷爆（手动操作与本机 Ollama 不受限）
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div>
                      <label className="block text-[11px] text-gray-500 mb-1">
                        每日云端对话 Token 上限（今日 {daemon.ledger.today.cloudTokens.toLocaleString()}）
                      </label>
                      <input
                        type="number"
                        min={10000}
                        step={10000}
                        value={llmBudget}
                        onChange={(e) => setLlmBudget(Number(e.target.value))}
                        className="apple-input h-8 text-[12px] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-gray-500 mb-1">
                        每日云端向量字数上限（今日 {daemon.ledger.today.embedChars.toLocaleString()}）
                      </label>
                      <input
                        type="number"
                        min={20000}
                        step={50000}
                        value={embedBudget}
                        onChange={(e) => setEmbedBudget(Number(e.target.value))}
                        className="apple-input h-8 text-[12px] font-mono"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={savingBudget}
                      onClick={() => void handleSaveBudget()}
                      className="apple-btn-secondary h-8 px-3.5 text-[12px] justify-center"
                    >
                      {savingBudget ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      保存限额
                    </button>
                  </div>
                </div>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
