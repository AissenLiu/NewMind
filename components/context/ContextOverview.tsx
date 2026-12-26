'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Activity, Loader2, Plug, Radar, Shield } from 'lucide-react';
import type { McpTraceLayer, McpTraceSummary } from '@/lib/mcp/audit';
import type { McpAccessPolicy } from '@/lib/brain/types';
import { summarizeAccessPolicy } from '@/lib/brain/access';
import ContextFlowCanvas, {
  LAYER_SHORT_LABEL,
  type ActiveRouteTrace,
  type FlowAgentNode,
  type FlowSourceNode,
} from '@/components/context/ContextFlowCanvas';
import { openContextConnectModal } from '@/components/context/ContextConnectModal';
import {
  CONTEXT_ACCESS_UPDATED_EVENT,
  openContextAccessModal,
} from '@/components/context/ContextAccessModal';
import type { ContextOverlayMode } from '@/components/context/ContextSessionsModal';
import type { ObserveTab } from '@/components/context/ContextObserveView';

const ContextSessionsModal = dynamic(
  () => import('@/components/context/ContextSessionsModal'),
  { ssr: false }
);

const ContextObserveView = dynamic(
  () => import('@/components/context/ContextObserveView'),
  { ssr: false }
);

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
  counts: {
    sessionsTotal: number;
    todayMcpCalls: number;
    projectsCount: number;
    activeTasks: number;
    notesTotal: number;
    kbTotal: number;
    kbDocsTotal: number;
  };
  mcpClients: McpClientTelemetry[];
  recentMcpLogs: McpTraceLog[];
  settings?: {
    privacy_redact_enabled?: boolean;
    access_policy?: McpAccessPolicy;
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
  const searchParams = useSearchParams();
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [overlayMode, setOverlayMode] = useState<ContextOverlayMode>(null);
  const [overlaySessionId, setOverlaySessionId] = useState<string | null>(null);
  const [observeOpen, setObserveOpen] = useState(false);
  const [observeClient, setObserveClient] = useState<string | null>(null);
  const [observeTab, setObserveTab] = useState<ObserveTab>('calls');
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);

  const openObserveModal = useCallback((client?: string | null, tab: ObserveTab = 'calls') => {
    setObserveClient(client ?? null);
    setObserveTab(tab);
    setObserveOpen(true);
  }, []);

  const closeObserveModal = useCallback(() => {
    setObserveOpen(false);
    setObserveClient(null);
  }, []);

  useEffect(() => {
    const sessId = searchParams.get('sessionId')?.trim();
    if (sessId) {
      setOverlaySessionId(sessId);
      setOverlayMode('sessions');
    } else if (searchParams.get('sessions') === '1') {
      setOverlayMode('sessions');
    } else if (searchParams.get('privacy') === '1') {
      setOverlayMode('privacy');
    } else if (searchParams.get('observe') === '1') {
      const client = searchParams.get('client')?.trim() || null;
      const tab: ObserveTab = searchParams.get('tab') === 'engine' ? 'engine' : 'calls';
      setObserveClient(client);
      setObserveTab(tab);
      setObserveOpen(true);
    }
  }, [searchParams]);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };

  const load = useCallback(async () => {
    try {
      const ovRes = await fetch('/api/brain/overview');
      if (ovRes.ok) {
        setData((await ovRes.json()) as OverviewPayload);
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
    const onPolicyUpdated = () => {
      void load();
    };
    window.addEventListener(CONTEXT_ACCESS_UPDATED_EVENT, onPolicyUpdated);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(CONTEXT_ACCESS_UPDATED_EVENT, onPolicyUpdated);
    };
  }, [load]);

  const handleScanSessions = async () => {
    try {
      setScanning(true);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'scan' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '扫描失败');
      await load();
      showToast(
        `扫描完成：共 ${json.discovered} 段本机对话（新增 ${json.created}，更新 ${json.updated}）`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '扫描失败');
    } finally {
      setScanning(false);
    }
  };

  const flowSources: FlowSourceNode[] = useMemo(() => {
    if (!data) return [];
    return [
      {
        id: 'tasks',
        label: '待办',
        sublabel: '实时可搜 · 工作状态',
        count: data.counts.activeTasks,
        unit: '未完',
        href: '/',
        active: data.counts.activeTasks > 0,
      },
      {
        id: 'notes',
        label: '笔记',
        sublabel: '实时可搜 · 个人经验',
        count: data.counts.notesTotal,
        unit: '篇',
        href: '/notes',
        active: data.counts.notesTotal > 0,
      },
      {
        id: 'kb',
        label: '知识库',
        sublabel: '实时可搜 · 文档参考',
        count: data.counts.kbDocsTotal,
        unit: '文档',
        href: '/knowledge',
        active: data.counts.kbDocsTotal > 0 || data.counts.kbTotal > 0,
      },
      {
        id: 'sessions',
        label: 'AI 会话',
        sublabel: '自动扫描 · 点击浏览对话',
        count: data.counts.sessionsTotal,
        unit: '段',
        onClick: () => {
          setOverlaySessionId(null);
          setOverlayMode('sessions');
        },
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
  const totalIndexedItems =
    data.counts.activeTasks +
    data.counts.notesTotal +
    data.counts.kbDocsTotal +
    data.counts.sessionsTotal;

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      {/* 极简透明感顶栏 */}
      <header className="h-14 px-7 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900 shrink-0">
            上下文网关
          </h1>
          <span className="h-3.5 w-[1px] bg-[var(--border-hairline)] shrink-0" />
          <span className="text-[12px] text-gray-400 truncate">
            四类本地数据实时全文索引 · 统一 MCP 出口
          </span>
          {toast && (
            <span className="ml-1 text-[11.5px] text-emerald-600 dark:text-emerald-400 truncate">
              · {toast}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleScanSessions}
            disabled={scanning}
            className="apple-btn-secondary h-8 px-3 text-[12px]"
          >
            {scanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Radar className="h-3.5 w-3.5" />
            )}
            {scanning ? '扫描中…' : '扫描新对话'}
          </button>
          <button
            type="button"
            onClick={() => openObserveModal()}
            className="apple-btn-secondary h-8 px-3 text-[12px]"
          >
            <Activity className="h-3.5 w-3.5" />
            调用记录
          </button>
          {(() => {
            const policy = data.settings?.access_policy;
            const summary = policy ? summarizeAccessPolicy(policy) : null;
            const isPaused = policy ? !policy.mcp_enabled : false;
            return (
              <button
                type="button"
                onClick={openContextAccessModal}
                className={`apple-btn-secondary h-8 px-3 text-[12px] ${
                  isPaused ? 'border-red-500/40 text-red-600 dark:text-red-400' : ''
                }`}
              >
                <Shield className="h-3.5 w-3.5" />
                <span>{summary?.restricted ? summary.label : '权限管控'}</span>
                {summary?.restricted && (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isPaused ? 'bg-red-500' : 'bg-amber-500'
                    }`}
                  />
                )}
              </button>
            );
          })()}
          <button
            type="button"
            onClick={openContextConnectModal}
            className="apple-btn-primary h-8 px-3 text-[12px]"
          >
            <Plug className="h-3.5 w-3.5" />
            接入外部 AI
          </button>
        </div>
      </header>

      {/* 主舞台（空态引导采用自然流排版，绝不遮挡画布） */}
      <div className="relative flex-1 flex flex-col min-h-0 overflow-y-auto">
        <ContextFlowCanvas
          sources={flowSources}
          agents={activeAgents}
          lake={{
            totalIndexedItems,
            projectsCount: data.counts.projectsCount,
            todayMcpCalls: data.counts.todayMcpCalls,
            hasLiveTraffic,
          }}
          activeTrace={latestTrace}
          onOpenObserve={(client) => openObserveModal(client)}
        />
      </div>

      {/* 底部极简实时状态 HUD 条 */}
      <footer className="h-12 px-7 border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)]/85 backdrop-blur-md flex items-center justify-between gap-4 shrink-0 text-[11.5px]">
        <button
          type="button"
          onClick={() => openObserveModal(latestTrace?.client)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
          title="点击查看完整 MCP 调用记录"
        >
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
              MCP 服务就绪 · 接入外部 AI 后这里会实时显示每次检索与命中记录
            </p>
          )}
        </button>

        <div className="flex items-center gap-5 shrink-0">
          <button
            type="button"
            onClick={() => setOverlayMode('privacy')}
            className="inline-flex items-center gap-1 text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
          >
            隐私与规则
          </button>
        </div>
      </footer>

      {overlayMode && (
        <ContextSessionsModal
          mode={overlayMode}
          initialSessionId={overlaySessionId}
          onClose={() => {
            setOverlayMode(null);
            setOverlaySessionId(null);
          }}
          onDataChanged={() => void load()}
        />
      )}

      {observeOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/28 backdrop-blur-sm p-4 sm:p-6 animate-apple-backdrop"
          onClick={closeObserveModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="MCP 调用记录与后台状态"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-6xl h-[min(88vh,780px)] overflow-hidden bg-[var(--surface-canvas)]"
          >
            <ContextObserveView
              initialClient={observeClient}
              initialTab={observeTab}
              onClose={closeObserveModal}
            />
          </div>
        </div>
      )}
    </div>
  );
}
