'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import type { McpTraceLayer, McpTraceSummary } from '@/lib/mcp/audit';
import ContextFlowCanvas, {
  LAYER_SHORT_LABEL,
  type ActiveRouteTrace,
  type FlowAgentNode,
  type FlowSourceNode,
} from '@/components/context/ContextFlowCanvas';

type McpClientTelemetry = {
  client: string;
  todayCalls: number;
  totalRecentCalls: number;
  todayKnowledgeHits: number;
  todayErrors: number;
  avgDurationMs: number;
  lastTool: string;
  lastActionLabel: string;
  lastQuery: string | null;
  lastHitCount: number;
  lastLayersHit: McpTraceLayer[];
  lastDurationMs: number;
  lastCalledAt: string;
  isLive: boolean;
  layersHit: Partial<Record<McpTraceLayer, number>>;
};

type McpTraceLog = {
  id: string;
  tool_name: string;
  ok: boolean;
  duration_ms: number;
  client_origin: string;
  created_at_iso: string;
  summary: McpTraceSummary;
};

type OverviewPayload = {
  mcpMode: 'brain' | 'full';
  counts: {
    activeMemories: number;
    candidateMemories: number;
    sessionsTotal: number;
    todayMcpCalls: number;
    spacesCount: number;
    activeTasks: number;
    notesTotal: number;
    kbTotal: number;
    kbDocsTotal: number;
  };
  mcpStats: {
    todayCalls: number;
    todayKnowledgeHits: number;
    avgDurationMs: number;
    todayErrors: number;
  };
  mcpClients: McpClientTelemetry[];
  recentMcpLogs: McpTraceLog[];
  settings: {
    digest_synced_count: number;
  };
};

function nameToClientKey(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('claude')) return 'claude_code';
  if (lower.includes('antigravity') || lower === 'agy') return 'antigravity';
  if (lower.includes('cursor')) return 'cursor';
  if (lower.includes('workbuddy')) return 'workbuddy';
  if (lower.includes('codex')) return 'codex';
  return lower.replace(/[^a-z0-9_-]+/g, '_').replace(/^_|_$/g, '') || 'agent';
}

export default function ContextOverview() {
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [ingesting, setIngesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/brain/overview');
      if (res.ok) {
        setData((await res.json()) as OverviewPayload);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // 6 秒静默轮询，让全屏大屏保持实时呼吸与路由状态同步
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    }, 6000);
    return () => window.clearInterval(timer);
  }, [load]);

  const handleQuickIngestAll = async () => {
    try {
      setIngesting(true);
      const res = await fetch('/api/brain/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'all' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '入库失败');
      await load();
      const results = (json.results || []) as Array<{
        memoriesCreated?: number;
        candidatesCreated?: number;
      }>;
      const m = results.reduce((s, r) => s + (r.memoriesCreated || 0), 0);
      const c = results.reduce((s, r) => s + (r.candidatesCreated || 0), 0);
      showToast(`四源入库完成：生效 ${m} 条，待确认 ${c} 条`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '入库失败');
    } finally {
      setIngesting(false);
    }
  };

  const handleQuickSyncDigest = async () => {
    try {
      setSyncing(true);
      const res = await fetch('/api/brain/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '同步失败');
      await load();
      const synced = (json.results || []).filter(
        (r: { action: string }) => r.action === 'synced'
      ).length;
      showToast(synced > 0 ? `已同步至 ${synced} 个 AI 提示词` : '请先在「接入」页勾选目标 AI');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const flowSources: FlowSourceNode[] = useMemo(() => {
    if (!data) return [];
    return [
      {
        id: 'tasks',
        label: '待办',
        sublabel: '高频碎片与当下行动',
        count: data.counts.activeTasks,
        unit: '未完',
        href: '/',
        active: data.counts.activeTasks > 0,
      },
      {
        id: 'notes',
        label: '笔记',
        sublabel: '沉淀的个人经验',
        count: data.counts.notesTotal,
        unit: '篇',
        href: '/notes',
        active: data.counts.notesTotal > 0,
      },
      {
        id: 'kb',
        label: '知识库',
        sublabel: '文档与体系资料',
        count: data.counts.kbDocsTotal,
        unit: '文档',
        href: '/knowledge',
        active: data.counts.kbDocsTotal > 0 || data.counts.kbTotal > 0,
      },
      {
        id: 'sessions',
        label: 'AI 会话',
        sublabel: '自动采集的对话记录',
        count: data.counts.sessionsTotal,
        unit: '段',
        href: '/context/observe?tab=ingest',
        active: data.counts.sessionsTotal > 0,
      },
    ];
  }, [data]);

  // 严格动态呈现：仅展示真实通过 MCP 使用中的 Agent，不展示未调用的空占位卡片
  const activeAgents: FlowAgentNode[] = useMemo(() => {
    if (!data) return [];
    const liveOrToday = (data.mcpClients ?? []).filter((c) => c.isLive || c.todayCalls > 0);
    const list = liveOrToday.length > 0 ? liveOrToday : (data.mcpClients ?? []).slice(0, 4);

    return list.slice(0, 4).map((c) => ({
      id: `mcp-${c.client}`,
      clientKey: nameToClientKey(c.client),
      name: c.client,
      status: c.isLive ? 'live' : c.todayCalls > 0 ? 'active_today' : 'historical',
      todayCalls: c.todayCalls,
      totalRecentCalls: c.totalRecentCalls,
      todayKnowledgeHits: c.todayKnowledgeHits,
      avgDurationMs: c.avgDurationMs,
      lastTool: c.lastTool,
      lastActionLabel: c.lastActionLabel,
      lastQuery: c.lastQuery,
      lastHitCount: c.lastHitCount,
      lastDurationMs: c.lastDurationMs,
      lastCalledAt: c.lastCalledAt,
      layersHit: c.layersHit,
    }));
  }, [data]);

  const latestTrace: ActiveRouteTrace | null = useMemo(() => {
    const first = data?.recentMcpLogs?.[0];
    if (!first) return null;
    return {
      id: first.id,
      client: first.client_origin,
      toolName: first.tool_name,
      actionLabel: first.summary.action_label,
      query: first.summary.query,
      ok: first.ok,
      durationMs: first.duration_ms,
      layersHit: first.summary.layers_hit,
      layerCounts: first.summary.layer_counts,
      hitCount: first.summary.hit_count,
      createdAtIso: first.created_at_iso,
    };
  }, [data]);

  if (loading || !data) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const hasLiveTraffic = activeAgents.some((a) => a.status === 'live');

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      {/* 极简透明感顶栏 */}
      <header className="h-14 px-7 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900">
            Context Lake
          </h1>
          <span className="h-3.5 w-[1px] bg-[var(--border-hairline)]" />
          <span className="text-[12px] text-gray-400 truncate">
            全局上下文流向大屏
          </span>
          {toast && (
            <span className="ml-2 text-[11.5px] text-gray-500 truncate">· {toast}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleQuickIngestAll}
            disabled={ingesting}
            className="apple-btn-secondary h-8 px-3 text-[12px]"
          >
            {ingesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            全源入库
          </button>
          <button
            type="button"
            onClick={handleQuickSyncDigest}
            disabled={syncing}
            className="apple-btn-primary h-8 px-3 text-[12px]"
          >
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            同步提示词
          </button>
        </div>
      </header>

      {/* 全屏居中大屏舞台（无滚动割裂感） */}
      <ContextFlowCanvas
        sources={flowSources}
        agents={activeAgents}
        lake={{
          activeMemories: data.counts.activeMemories,
          candidateMemories: data.counts.candidateMemories,
          spacesCount: data.counts.spacesCount,
          todayMcpCalls: data.counts.todayMcpCalls,
          mcpMode: data.mcpMode,
          digestSyncedCount: data.settings.digest_synced_count,
          hasLiveTraffic,
        }}
        activeTrace={latestTrace}
      />

      {/* 底部极简实时状态 HUD 条 */}
      <footer className="h-12 px-7 border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)]/85 backdrop-blur-md flex items-center justify-between gap-4 shrink-0 text-[11.5px]">
        <div className="flex items-center gap-2 min-w-0 flex-1 text-gray-500">
          <span
            className={`h-1.5 w-1.5 rounded-full shrink-0 ${
              latestTrace
                ? latestTrace.ok
                  ? 'bg-emerald-500'
                  : 'bg-red-500'
                : 'bg-gray-300 dark:bg-gray-700'
            }`}
          />
          {latestTrace ? (
            <p className="truncate">
              <strong className="font-semibold text-gray-900">{latestTrace.client}</strong>
              <span className="mx-1.5 text-gray-300">→</span>
              <code className="font-mono text-[11px] text-gray-700">{latestTrace.toolName}</code>
              {latestTrace.query && (
                <span className="ml-1.5 text-gray-500">「{latestTrace.query}」</span>
              )}
              {latestTrace.layersHit.length > 0 ? (
                <span className="ml-2 text-emerald-700 dark:text-emerald-400">
                  命中{' '}
                  {latestTrace.layersHit
                    .map((l) => {
                      const c = latestTrace.layerCounts?.[l];
                      return c ? `${LAYER_SHORT_LABEL[l]}×${c}` : LAYER_SHORT_LABEL[l];
                    })
                    .join(' · ')}
                </span>
              ) : (
                <span className="ml-2 text-gray-400">{latestTrace.actionLabel}</span>
              )}
              <span className="ml-2 font-mono text-[10.5px] text-gray-400 tabular-nums">
                {latestTrace.durationMs}ms
              </span>
            </p>
          ) : (
            <p className="truncate text-gray-400">
              当前暂无外部 Agent 调用记录
            </p>
          )}
        </div>

        <div className="flex items-center gap-5 shrink-0">
          <div className="hidden md:flex items-center gap-4 font-mono text-[11px] text-gray-400 tabular-nums">
            <span>
              今日调用 <strong className="text-gray-900 font-semibold">{data.mcpStats.todayCalls}</strong>
            </span>
            <span>
              获取知识{' '}
              <strong className="text-gray-900 font-semibold">
                {data.mcpStats.todayKnowledgeHits}
              </strong>{' '}
              条
            </span>
            {data.mcpStats.avgDurationMs > 0 && (
              <span>
                均耗时{' '}
                <strong className="text-gray-900 font-semibold">
                  {data.mcpStats.avgDurationMs}ms
                </strong>
              </span>
            )}
            {data.mcpStats.todayErrors > 0 && (
              <span className="text-red-500">
                异常 <strong>{data.mcpStats.todayErrors}</strong>
              </span>
            )}
          </div>

          <Link
            href="/context/observe"
            className="inline-flex items-center gap-1 font-medium text-gray-700 hover:text-gray-900 transition-colors"
          >
            观测详情
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </footer>
    </div>
  );
}
