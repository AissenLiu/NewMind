'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Activity, Loader2, Plug, Shield } from 'lucide-react';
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
import { registerOverlayEscape } from '@/lib/overlay-stack';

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
    ideasTotal?: number;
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
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const clearContextQueryParams = useCallback(() => {
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const openObserveModal = useCallback((client?: string | null) => {
    setObserveClient(client ?? null);
    setObserveOpen(true);
  }, []);

  const closeObserveModal = useCallback(() => {
    setObserveOpen(false);
    setObserveClient(null);
    clearContextQueryParams();
  }, [clearContextQueryParams]);

  useEffect(() => {
    if (!observeOpen) return;
    return registerOverlayEscape(() => {
      closeObserveModal();
    });
  }, [observeOpen, closeObserveModal]);

  useEffect(() => {
    const sessId = searchParams.get('sessionId')?.trim();
    if (sessId) {
      setOverlaySessionId(sessId);
      setOverlayMode('sessions');
    } else if (searchParams.get('sessions') === '1') {
      setOverlayMode('sessions');
    } else if (searchParams.get('privacy') === '1') {
      openContextAccessModal('privacy');
    } else if (searchParams.get('observe') === '1') {
      const client = searchParams.get('client')?.trim() || null;
      setObserveClient(client);
      setObserveOpen(true);
    }
  }, [searchParams]);

  const load = useCallback(async () => {
    try {
      const ovRes = await fetch('/api/brain/overview');
      if (ovRes.ok) {
        setData((await ovRes.json()) as OverviewPayload);
        setLoadError(null);
      } else {
        const body = (await ovRes.json().catch(() => null)) as { error?: string } | null;
        setLoadError(body?.error || '加载上下文状态失败');
      }
    } catch {
      setLoadError('无法连接本地服务，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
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

  const flowSources: FlowSourceNode[] = useMemo(() => {
    if (!data) return [];
    return [
      {
        id: 'tasks',
        label: '待办',
        sublabel: '今日计划与未完成事项',
        count: data.counts.activeTasks,
        unit: '未完',
        href: '/',
        active: data.counts.activeTasks > 0,
      },
      {
        id: 'notes',
        label: '笔记',
        sublabel: '手写想法与工作沉淀',
        count: data.counts.notesTotal,
        unit: '篇',
        href: '/notes',
        active: data.counts.notesTotal > 0,
      },
      {
        id: 'ideas',
        label: '灵感白板',
        sublabel: '手绘草图与思维图表',
        count: data.counts.ideasTotal ?? 0,
        unit: '张',
        href: '/ideas',
        active: (data.counts.ideasTotal ?? 0) > 0,
      },
      {
        id: 'kb',
        label: '知识库',
        sublabel: '外部文档与参考资料',
        count: data.counts.kbDocsTotal,
        unit: '文档',
        href: '/knowledge',
        active: data.counts.kbDocsTotal > 0 || data.counts.kbTotal > 0,
      },
      {
        id: 'sessions',
        label: 'AI 对话',
        sublabel: '自动收集 · 点击查看历史',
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

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] p-6 text-center">
        <p className="text-[13px] text-red-600">{loadError || '加载上下文状态失败'}</p>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setLoadError(null);
            void load();
          }}
          className="apple-btn-secondary h-8.5 px-3.5 text-[12.5px]"
        >
          重新加载
        </button>
      </div>
    );
  }

  const hasLiveTraffic = activeAgents.some((a) => a.status === 'live');
  const totalIndexedItems =
    data.counts.activeTasks +
    data.counts.notesTotal +
    (data.counts.ideasTotal ?? 0) +
    data.counts.kbDocsTotal +
    data.counts.sessionsTotal;

  const policy = data.settings?.access_policy;
  const summary = policy ? summarizeAccessPolicy(policy) : null;
  const isPaused = policy ? !policy.mcp_enabled : false;

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      {/* 统一 52px 顶栏 */}
      <header
        data-tauri-drag-region
        className="h-[52px] px-6 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0"
      >
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[16px] font-semibold tracking-[-0.018em] text-gray-900 shrink-0">
            上下文
          </h1>
          <span className="hidden sm:inline-block h-3.5 w-px bg-[var(--border-hairline)] shrink-0" />
          <span className="hidden sm:inline text-[12px] text-gray-400 truncate">
            让外部 AI 读懂你的待办、笔记、灵感、资料与历史对话
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => openObserveModal()}
            className="apple-btn-secondary h-8 px-3 text-[13px] cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5" />
            访问记录
          </button>
          <button
            type="button"
            onClick={() => openContextAccessModal('access')}
            className={`apple-btn-secondary h-8 px-3 text-[13px] cursor-pointer ${
              isPaused ? 'border-[var(--apple-red)]/40 text-[var(--apple-red)]' : ''
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            <span>{isPaused ? '已暂停' : '权限与隐私'}</span>
            {summary?.restricted && (
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isPaused ? 'bg-[var(--apple-red)]' : 'bg-[var(--apple-orange)]'
                }`}
              />
            )}
          </button>
          <button
            type="button"
            onClick={openContextConnectModal}
            className="apple-btn-primary h-8 px-3 text-[13px] cursor-pointer"
          >
            <Plug className="h-3.5 w-3.5" />
            接入外部 AI
          </button>
        </div>
      </header>

      {/* 主画布：保留克制的四源 → 中心 → 外部 AI 连线图 */}
      <div className="relative flex-1 flex flex-col min-h-0 overflow-y-auto">
        <ContextFlowCanvas
          sources={flowSources}
          agents={activeAgents}
          lake={{
            totalIndexedItems,
            todayMcpCalls: data.counts.todayMcpCalls,
            hasLiveTraffic,
          }}
          activeTrace={latestTrace}
          onOpenObserve={(client) => openObserveModal(client)}
        />
      </div>

      {/* 底部极简状态条 */}
      <footer className="h-11 px-6 border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)]/85 backdrop-blur-md flex items-center justify-between gap-4 shrink-0 text-[12px]">
        <button
          type="button"
          onClick={() => openObserveModal(latestTrace?.client)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
          title="点击查看最近访问记录"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full shrink-0 ${
              latestTrace
                ? latestTrace.ok
                  ? 'bg-[var(--apple-green)]'
                  : 'bg-[var(--apple-red)]'
                : 'bg-gray-300'
            }`}
          />
          {latestTrace ? (
            <p className="truncate">
              <strong className="font-semibold text-gray-900">{latestTrace.client}</strong>
              <span className="mx-1.5 text-gray-300">·</span>
              {latestTrace.query ? (
                <span className="text-gray-600">查找「{latestTrace.query}」</span>
              ) : (
                <span className="text-gray-500">{latestTrace.actionLabel}</span>
              )}
              {latestTrace.layersHit.length > 0 && (
                <span className="ml-2 text-[var(--apple-green)]">
                  命中{' '}
                  {latestTrace.layersHit
                    .map((l) => {
                      const c = latestTrace.layerCounts?.[l];
                      return c ? `${LAYER_SHORT_LABEL[l]}×${c}` : LAYER_SHORT_LABEL[l];
                    })
                    .join(' · ')}
                </span>
              )}
            </p>
          ) : (
            <p className="truncate text-gray-400">
              已就绪 · 接入外部 AI 后这里会显示最新访问动态
            </p>
          )}
        </button>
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
            aria-label="最近 AI 访问记录"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-3xl h-[min(82vh,680px)] overflow-hidden bg-[var(--surface-canvas)]"
          >
            <ContextObserveView
              initialClient={observeClient}
              onClose={closeObserveModal}
            />
          </div>
        </div>
      )}
    </div>
  );
}
