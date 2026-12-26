'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import type { McpTraceLayer, McpTraceSummary } from '@/lib/mcp/audit';
import { LAYER_SHORT_LABEL } from '@/components/context/ContextFlowCanvas';
import { openContextConnectModal } from '@/components/context/ContextConnectModal';

type ObserveRange = 'today' | '7d' | '30d' | 'all';

type ObserveLog = {
  id: string;
  tool_name: string;
  ok: boolean;
  error: string | null;
  duration_ms: number;
  client_origin: string;
  created_at_iso: string;
  summary: McpTraceSummary;
};

type ObservePayload = {
  range: ObserveRange;
  stats: {
    totalCalls: number;
    knowledgeHits: number;
  };
  byClient: Array<{
    client: string;
    calls: number;
  }>;
  logs: ObserveLog[];
};

const RANGE_OPTIONS: Array<{ id: ObserveRange; label: string }> = [
  { id: 'today', label: '今天' },
  { id: '7d', label: '7 天' },
  { id: '30d', label: '30 天' },
  { id: 'all', label: '全部' },
];

function formatObserveError(err: string | null): string {
  if (!err) return '访问已被拦截';
  const trimmed = err.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'tool returned iserror' || lower.includes('tool returned iserror')) {
    return '访问未成功';
  }
  if (lower.includes('mcp_paused') || lower.includes('mcp 服务已')) {
    return '外部 AI 访问已暂停';
  }
  return trimmed;
}

function formatTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export default function ContextObserveView({
  initialClient = null,
  onClose,
}: {
  initialClient?: string | null;
  onClose?: () => void;
}) {
  const [range, setRange] = useState<ObserveRange>('7d');
  const [clientFilter, setClientFilter] = useState<string>(initialClient || '');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<ObservePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      try {
        if (!silent) setLoading(true);
        else setRefreshing(true);
        const params = new URLSearchParams({ range, limit: '100' });
        if (clientFilter) params.set('client', clientFilter);
        const res = await fetch(`/api/brain/observe?${params.toString()}`, { cache: 'no-store' });
        if (res.ok) {
          setData((await res.json()) as ObservePayload);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [range, clientFilter]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const filteredLogs = useMemo(() => {
    const list = data?.logs ?? [];
    const q = search.trim().toLowerCase();
    return list.filter((log) => {
      if (clientFilter && log.client_origin !== clientFilter) return false;
      if (!q) return true;
      const hay = `${log.client_origin} ${log.summary.query || ''} ${log.summary.action_label}`.toLowerCase();
      return hay.includes(q);
    });
  }, [data, search, clientFilter]);

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      {/* 极简顶栏 */}
      <header className="h-14 px-6 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900 shrink-0">
            <Activity className="h-3.5 w-3.5" />
          </span>
          <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900 shrink-0">
            最近 AI 查了什么
          </h2>
          {data && (
            <span className="hidden sm:inline text-[12px] text-gray-400 tabular-nums">
              共 {data.stats.totalCalls} 次访问 · 查到 {data.stats.knowledgeHits} 条内容
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="apple-segment">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-all ${
                  range === opt.id
                    ? 'apple-segment-active'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void load(true)}
            disabled={refreshing}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
            title="刷新记录"
            aria-label="刷新记录"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* 搜索 + 客户端轻筛选 */}
      <div className="px-6 py-3 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] flex flex-wrap items-center gap-2.5 shrink-0">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 AI 查过的关键词..."
            className="apple-input h-8.5 pl-8.5 pr-3 text-[12.5px]"
          />
        </div>

        {(data?.byClient?.length ?? 0) > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setClientFilter('')}
              className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                !clientFilter
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'bg-[var(--surface-subtle)] text-gray-500 hover:text-gray-900'
              }`}
            >
              全部 AI
            </button>
            {data?.byClient.map((c) => (
              <button
                key={c.client}
                type="button"
                onClick={() => setClientFilter(clientFilter === c.client ? '' : c.client)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                  clientFilter === c.client
                    ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                    : 'bg-[var(--surface-subtle)] text-gray-500 hover:text-gray-900'
                }`}
              >
                {c.client}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 简洁记录列表 */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {loading ? (
          <div className="flex h-48 items-center justify-center text-gray-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center text-center gap-3">
            <p className="text-[13.5px] font-medium text-gray-700">暂无访问记录</p>
            <p className="text-[12px] text-gray-400 max-w-xs">
              接入外部 AI 后，它们的每次查询都会记录在这里
            </p>
            <button
              type="button"
              onClick={() => {
                onClose?.();
                openContextConnectModal();
              }}
              className="apple-btn-primary h-8.5 px-4 text-[12px] mt-1"
            >
              <Plug className="h-3.5 w-3.5" />
              接入外部 AI
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)] rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] overflow-hidden">
            {filteredLogs.map((log) => (
              <div
                key={log.id}
                className="px-4 py-3 flex items-start justify-between gap-4 hover:bg-[var(--surface-hover)]/60 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                        log.ok ? 'bg-emerald-500' : 'bg-red-500'
                      }`}
                    />
                    <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-gray-900 shrink-0">
                      <Terminal className="h-3 w-3 text-gray-400" />
                      {log.client_origin}
                    </span>
                    <span className="text-[12px] text-gray-600 truncate">
                      {log.summary.query ? `查找「${log.summary.query}」` : log.summary.action_label}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pl-3.5">
                    {log.summary.layers_hit.length > 0 ? (
                      log.summary.layers_hit.map((layer: McpTraceLayer) => {
                        const cnt = log.summary.layer_counts?.[layer];
                        return (
                          <span
                            key={layer}
                            className="inline-flex items-center rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-gray-600"
                          >
                            {LAYER_SHORT_LABEL[layer]}
                            {cnt ? ` ×${cnt}` : ''}
                          </span>
                        );
                      })
                    ) : log.ok ? (
                      <span className="text-[11px] text-gray-400">{log.summary.action_label}</span>
                    ) : (
                      <span className="text-[11px] text-red-500">
                        {formatObserveError(log.error)}
                      </span>
                    )}
                  </div>
                </div>

                <span className="text-[11px] text-gray-400 tabular-nums shrink-0 pt-0.5">
                  {formatTimeLabel(log.created_at_iso)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
