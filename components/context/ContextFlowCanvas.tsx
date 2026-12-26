'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Database,
  LayoutList,
  MessageSquare,
  NotebookText,
  Plug,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { McpTraceLayer } from '@/lib/mcp/audit';
import { openContextConnectModal } from '@/components/context/ContextConnectModal';

export interface FlowSourceNode {
  id: 'tasks' | 'notes' | 'kb' | 'sessions';
  label: string;
  sublabel: string;
  count: number;
  unit: string;
  href?: string;
  onClick?: () => void;
  active: boolean;
}

export interface FlowAgentNode {
  id: string;
  clientKey: string;
  name: string;
  status: 'live' | 'active_today' | 'historical';
  todayCalls: number;
  totalRecentCalls: number;
  todayKnowledgeHits: number;
  avgDurationMs: number;
  lastTool?: string;
  lastActionLabel?: string;
  lastQuery?: string | null;
  lastHitCount?: number;
  lastDurationMs?: number;
  lastCalledAt?: string;
  layersHit?: Partial<Record<McpTraceLayer, number>>;
}

export interface ActiveRouteTrace {
  id: string;
  client: string;
  toolName: string;
  actionLabel: string;
  query?: string;
  ok: boolean;
  durationMs: number;
  layersHit: McpTraceLayer[];
  layerCounts?: Partial<Record<McpTraceLayer, number>>;
  hitCount: number;
  createdAtIso: string;
}

type Props = {
  sources: FlowSourceNode[];
  agents: FlowAgentNode[];
  lake: {
    totalIndexedItems: number;
    projectsCount: number;
    todayMcpCalls: number;
    hasLiveTraffic: boolean;
  };
  activeTrace: ActiveRouteTrace | null;
  onOpenObserve?: (client?: string) => void;
};

// 上层 4 列等宽网格中心：12.5%, 37.5%, 62.5%, 87.5%
const SOURCE_COL_X = [125, 375, 625, 875] as const;
const SOURCE_HUB_X = [446, 482, 518, 554] as const;

const SOURCE_ICONS: Record<string, typeof LayoutList> = {
  tasks: LayoutList,
  notes: NotebookText,
  kb: Database,
  sessions: MessageSquare,
};

export const LAYER_SHORT_LABEL: Record<McpTraceLayer, string> = {
  brain: '记忆',
  notes: '笔记',
  kb: '知识库',
  tasks: '待办',
  sessions: '会话',
};

function getDynamicAnchorX(count: number): { colX: number[]; hubX: number[] } {
  if (count <= 1) return { colX: [500], hubX: [500] };
  if (count === 2) return { colX: [250, 750], hubX: [476, 524] };
  if (count === 3) return { colX: [166.67, 500, 833.33], hubX: [462, 500, 538] };
  return { colX: [125, 375, 625, 875], hubX: [446, 482, 518, 554] };
}

function formatRelativeShort(iso?: string): string {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (Number.isNaN(diffSec)) return '';
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h 前`;
  return `${Math.floor(diffSec / 86400)}d 前`;
}

export default function ContextFlowCanvas({
  sources,
  agents,
  lake,
  activeTrace,
  onOpenObserve,
}: Props) {
  const [hoveredSource, setHoveredSource] = useState<number | null>(null);
  const [hoveredAgent, setHoveredAgent] = useState<number | null>(null);
  const [hoveredHub, setHoveredHub] = useState(false);

  const visibleAgents = agents.slice(0, 4);
  const agentCount = visibleAgents.length;
  const { colX: agentColX, hubX: agentHubX } = getDynamicAnchorX(Math.max(1, agentCount));

  const traceLayersSet = new Set<McpTraceLayer>(activeTrace?.layersHit ?? []);
  const hasTraceHits = (activeTrace?.hitCount ?? 0) > 0;
  const activeTraceClientLower = activeTrace?.client.toLowerCase() ?? '';

  const agentGridClass =
    agentCount <= 1
      ? 'grid-cols-1'
      : agentCount === 2
      ? 'grid-cols-2'
      : agentCount === 3
      ? 'grid-cols-3'
      : 'grid-cols-4';

  return (
    <div className="relative flex-1 w-full flex flex-col justify-center overflow-hidden">
      {/* 极淡点阵背景 + 边缘柔光遮罩 */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 context-dot-grid"
        style={{
          maskImage: 'radial-gradient(ellipse at center, #000 58%, transparent 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse at center, #000 58%, transparent 100%)',
        }}
      />

      {/* 湖心柔和呼吸底光 */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[320px] w-[620px] rounded-full blur-3xl animate-context-breathe"
        style={{
          background:
            lake.hasLiveTraffic || hasTraceHits
              ? 'radial-gradient(circle, rgba(16,185,129,0.16) 0%, rgba(99,102,241,0.08) 45%, transparent 72%)'
              : 'radial-gradient(circle, rgba(99,102,241,0.12) 0%, rgba(148,163,184,0.06) 48%, transparent 72%)',
        }}
      />

      <div className="relative mx-auto w-full max-w-[1000px] px-6 py-6 sm:py-8">
        {/* ==================== 第一层：上层知识来源 ==================== */}
        <div className="grid grid-cols-4 -mx-2">
          {sources.slice(0, 4).map((src, idx) => {
            const Icon = SOURCE_ICONS[src.id] || LayoutList;
            const isTraceHit = traceLayersSet.has(src.id);
            const hitCount = activeTrace?.layerCounts?.[src.id] ?? 0;
            const isHi = hoveredSource === idx || hoveredHub || isTraceHit;

            const cardClassName = `group relative block w-full text-left rounded-xl border bg-[var(--surface-elevated)]/92 backdrop-blur-md px-4 py-3.5 transition-all duration-300 ${
              isTraceHit
                ? 'border-emerald-500/45 shadow-[0_6px_22px_rgba(16,185,129,0.09)]'
                : isHi
                ? 'border-gray-900/25 dark:border-white/25 -translate-y-0.5 shadow-[0_8px_24px_rgba(15,23,42,0.06)]'
                : 'border-[var(--border-hairline)] shadow-[0_1px_2px_rgba(15,23,42,0.02)]'
            }`;
            const cardInner = (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[12px] font-medium text-gray-500 group-hover:text-gray-900 transition-colors">
                    <Icon className="h-3.5 w-3.5 text-gray-400 group-hover:text-gray-700 transition-colors" />
                    {src.label}
                  </span>
                  {isTraceHit ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-emerald-700 dark:text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      命中{hitCount > 0 ? ` ${hitCount}` : ''}
                    </span>
                  ) : (
                    <span
                      className={`h-1.5 w-1.5 rounded-full transition-colors ${
                        src.active
                          ? 'bg-indigo-500/70 group-hover:bg-indigo-500'
                          : 'bg-gray-300 dark:bg-gray-700'
                      }`}
                    />
                  )}
                </div>

                <div className="mt-2.5 flex items-baseline gap-1.5">
                  <span className="text-[24px] font-semibold tracking-[-0.03em] text-gray-900 tabular-nums leading-none">
                    {src.count}
                  </span>
                  <span className="text-[11px] text-gray-400">{src.unit}</span>
                </div>

                <div className="mt-1.5 text-[10.5px] text-gray-400 truncate">
                  {src.sublabel}
                </div>

                {/* 底部连接锚点 */}
                <span
                  className={`pointer-events-none absolute -bottom-[4.5px] left-1/2 -translate-x-1/2 h-[8px] w-[8px] rounded-full border transition-all ${
                    isTraceHit
                      ? 'border-emerald-500 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]'
                      : isHi
                      ? 'border-indigo-500 bg-indigo-500 scale-110'
                      : src.active
                      ? 'border-gray-300 dark:border-gray-600 bg-[var(--surface-elevated)]'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)]'
                  }`}
                />
              </>
            );

            return (
              <div key={src.id} className="px-2">
                {src.onClick ? (
                  <button
                    type="button"
                    onClick={src.onClick}
                    onMouseEnter={() => setHoveredSource(idx)}
                    onMouseLeave={() => setHoveredSource(null)}
                    className={`${cardClassName} cursor-pointer`}
                  >
                    {cardInner}
                  </button>
                ) : (
                  <Link
                    href={src.href || '/'}
                    onMouseEnter={() => setHoveredSource(idx)}
                    onMouseLeave={() => setHoveredSource(null)}
                    className={cardClassName}
                  >
                    {cardInner}
                  </Link>
                )}
              </div>
            );
          })}
        </div>

        {/* ==================== 上半段贝塞尔汇流连线（Sources -> Lake） ==================== */}
        <div className="relative h-[88px] sm:h-[104px] w-full -my-[1px]">
          <svg
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
            aria-hidden
          >
            <defs>
              <linearGradient id="inflow-beam" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#6366f1" stopOpacity="0.15" />
                <stop offset="50%" stopColor="#6366f1" stopOpacity="0.85" />
                <stop offset="100%" stopColor="#818cf8" stopOpacity="0.95" />
              </linearGradient>
              <linearGradient id="inflow-hit" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.25" />
                <stop offset="50%" stopColor="#10b981" stopOpacity="0.95" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="1" />
              </linearGradient>
            </defs>

            {sources.slice(0, 4).map((src, idx) => {
              const x1 = SOURCE_COL_X[idx];
              const x2 = SOURCE_HUB_X[idx];
              const d = `M ${x1} 0 C ${x1} 58, ${x2} 42, ${x2} 100`;
              const isTraceHit = traceLayersSet.has(src.id);
              const isHi = hoveredSource === idx || hoveredHub;
              return (
                <g key={src.id}>
                  <path
                    d={d}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    className={`transition-all duration-300 ${
                      isTraceHit
                        ? 'stroke-emerald-500/50'
                        : isHi
                        ? 'stroke-indigo-500/45'
                        : 'stroke-gray-300/75 dark:stroke-gray-700/75'
                    }`}
                    strokeWidth={isTraceHit || isHi ? 1.55 : 1.15}
                  />
                  {(isTraceHit || src.active || isHi) && (
                    <path
                      d={d}
                      fill="none"
                      pathLength={260}
                      vectorEffect="non-scaling-stroke"
                      stroke={isTraceHit ? 'url(#inflow-hit)' : 'url(#inflow-beam)'}
                      strokeWidth={isTraceHit ? 2.2 : isHi ? 2.0 : 1.45}
                      strokeLinecap="round"
                      className={isTraceHit ? 'animate-context-beam-fast' : 'animate-context-beam'}
                      style={{
                        animationDuration: isTraceHit ? '1.65s' : `${3.1 + idx * 0.35}s`,
                        animationDelay: `${idx * -0.75}s`,
                      }}
                    />
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        {/* ==================== 第二层：中央 Context Lake 呼吸湖心 ==================== */}
        <div className="relative flex justify-center">
          <div
            onMouseEnter={() => setHoveredHub(true)}
            onMouseLeave={() => setHoveredHub(false)}
            className="relative w-full max-w-[460px]"
          >
            <div
              aria-hidden
              className={`pointer-events-none absolute -inset-[7px] rounded-[24px] border animate-context-ring ${
                lake.hasLiveTraffic || hasTraceHits
                  ? 'border-emerald-500/35'
                  : 'border-indigo-500/20'
              }`}
            />

            <div className="relative rounded-2xl border border-gray-900/15 dark:border-white/15 bg-[var(--surface-elevated)]/95 backdrop-blur-xl px-6 py-5 shadow-[0_16px_48px_rgba(15,23,42,0.09)] dark:shadow-[0_16px_48px_rgba(0,0,0,0.48)] transition-all duration-300">
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-10 top-0 h-[1px] bg-gradient-to-r from-transparent via-indigo-400/50 to-transparent"
              />

              {/* 顶部 4 个汇入锚点 */}
              <div className="pointer-events-none absolute -top-[4px] left-1/2 -translate-x-1/2 flex items-center gap-[30px]">
                {sources.slice(0, 4).map((src, i) => (
                  <span
                    key={src.id || i}
                    className={`h-[6px] w-[6px] rounded-full ring-2 ring-[var(--surface-elevated)] ${
                      traceLayersSet.has(src.id) ? 'bg-emerald-500' : 'bg-indigo-500/70'
                    }`}
                  />
                ))}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-8.5 w-8.5 items-center justify-center rounded-xl bg-gray-900 text-white dark:bg-white dark:text-gray-900 shadow-xs">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold tracking-[-0.02em] text-gray-900">
                      NewMind 上下文网关
                    </div>
                    <div className="text-[11px] text-gray-400">
                      SQLite FTS5 全文直连 · 可选语义混合检索
                    </div>
                  </div>
                </div>

                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-mono font-medium shrink-0 ${
                    lake.hasLiveTraffic
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-500'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      lake.hasLiveTraffic ? 'bg-emerald-500 animate-pulse' : 'bg-emerald-500/70'
                    }`}
                  />
                  {lake.hasLiveTraffic ? 'LIVE' : 'READY'}
                </span>
              </div>

              {/* 湖心三项核心数字 */}
              <div className="mt-4 grid grid-cols-3 divide-x divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/80 py-3">
                <div className="px-3 text-center">
                  <div className="text-[19px] font-semibold text-gray-900 tabular-nums leading-none">
                    {lake.totalIndexedItems}
                  </div>
                  <div className="mt-1.5 text-[10.5px] text-gray-400">
                    实时可搜条目
                  </div>
                </div>
                <div className="px-3 text-center">
                  <div className="text-[19px] font-semibold text-gray-900 tabular-nums leading-none">
                    {lake.projectsCount}
                  </div>
                  <div className="mt-1.5 text-[10.5px] text-gray-400">识别项目</div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenObserve?.()}
                  className="px-3 text-center hover:opacity-80 transition-opacity cursor-pointer"
                >
                  <div className="text-[19px] font-semibold text-gray-900 tabular-nums leading-none">
                    {lake.todayMcpCalls}
                  </div>
                  <div className="mt-1.5 text-[10.5px] text-gray-400">今日 MCP 调用</div>
                </button>
              </div>

              <div className="mt-3 flex items-center justify-between text-[11px] text-gray-400">
                <span>
                  {agentCount > 0 ? `${agentCount} 个活跃外部 AI` : '本机上下文池已就绪'}
                </span>
                <span>点击上方卡片浏览各数据源</span>
              </div>

              {/* 底部动态分发锚点（与当前在用 Agent 数量严格一致） */}
              <div className="pointer-events-none absolute -bottom-[4px] left-1/2 -translate-x-1/2 flex items-center gap-[30px]">
                {agentCount === 0 ? (
                  <span className="h-[6px] w-[6px] rounded-full bg-gray-300 dark:bg-gray-600 ring-2 ring-[var(--surface-elevated)]" />
                ) : (
                  visibleAgents.map((ag, i) => {
                    const isActiveTarget =
                      activeTraceClientLower && ag.name.toLowerCase() === activeTraceClientLower;
                    return (
                      <span
                        key={ag.id || i}
                        className={`h-[6px] w-[6px] rounded-full ring-2 ring-[var(--surface-elevated)] ${
                          ag.status === 'live' || isActiveTarget
                            ? 'bg-emerald-500'
                            : ag.status === 'active_today'
                            ? 'bg-emerald-500/65'
                            : 'bg-gray-400'
                        }`}
                      />
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ==================== 下半段动态贝塞尔分发连线（仅连接在用 Agent） ==================== */}
        <div className="relative h-[88px] sm:h-[104px] w-full -my-[1px]">
          <svg
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
            aria-hidden
          >
            <defs>
              <linearGradient id="outflow-live" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.25" />
                <stop offset="50%" stopColor="#10b981" stopOpacity="0.95" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="1" />
              </linearGradient>
              <linearGradient id="outflow-called" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#6366f1" stopOpacity="0.18" />
                <stop offset="55%" stopColor="#10b981" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0.88" />
              </linearGradient>
            </defs>

            {agentCount === 0 ? (
              <path
                d="M 500 0 C 500 50, 500 50, 500 100"
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeDasharray="4 5"
                className="stroke-gray-300/80 dark:stroke-gray-700/80"
                strokeWidth={1.2}
              />
            ) : (
              visibleAgents.map((ag, idx) => {
                const x1 = agentHubX[idx];
                const x2 = agentColX[idx];
                const d = `M ${x1} 0 C ${x1} 58, ${x2} 42, ${x2} 100`;
                const isLive = ag.status === 'live';
                const isToday = ag.status === 'active_today';
                const isTraceTarget =
                  Boolean(activeTraceClientLower) &&
                  ag.name.toLowerCase() === activeTraceClientLower;
                const isHi = hoveredAgent === idx || hoveredHub;
                const showBeam = isLive || isToday || isHi;

                return (
                  <g key={ag.id}>
                    <path
                      d={d}
                      fill="none"
                      vectorEffect="non-scaling-stroke"
                      strokeDasharray={isLive || isToday ? undefined : '4 5'}
                      className={`transition-all duration-300 ${
                        isLive || (isToday && isTraceTarget)
                          ? 'stroke-emerald-500/55'
                          : isToday || isHi
                          ? 'stroke-emerald-500/35'
                          : 'stroke-gray-300/75 dark:stroke-gray-700/75'
                      }`}
                      strokeWidth={isLive || isHi ? 1.6 : 1.2}
                    />
                    {showBeam && (
                      <path
                        d={d}
                        fill="none"
                        pathLength={260}
                        vectorEffect="non-scaling-stroke"
                        stroke={isLive ? 'url(#outflow-live)' : 'url(#outflow-called)'}
                        strokeWidth={isLive ? 2.3 : 1.55}
                        strokeLinecap="round"
                        className={
                          isLive ? 'animate-context-beam-fast' : 'animate-context-beam'
                        }
                        style={{
                          animationDelay: `${idx * -0.6}s`,
                        }}
                      />
                    )}
                  </g>
                );
              })
            )}
          </svg>
        </div>

        {/* ==================== 第三层：动态在用外部 Agent（用谁才显示谁） ==================== */}
        {agentCount === 0 ? (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={openContextConnectModal}
              className="group relative flex items-center gap-3 rounded-xl border border-dashed border-[var(--border-hairline)] bg-[var(--surface-elevated)]/80 backdrop-blur-md px-5 py-3.5 text-left cursor-pointer hover:border-gray-900/30 dark:hover:border-white/30 transition-all"
            >
              <span className="pointer-events-none absolute -top-[4.5px] left-1/2 -translate-x-1/2 h-[8px] w-[8px] rounded-full border border-[var(--border-hairline)] bg-[var(--surface-canvas)]" />
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-gray-500 group-hover:text-gray-900 transition-colors">
                <Plug className="h-4 w-4" />
              </span>
              <div>
                <div className="text-[13px] font-medium text-gray-800 flex items-center gap-1">
                  接入 Claude / Cursor / Codex 等外部 AI
                  <ArrowUpRight className="h-3.5 w-3.5 text-gray-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                </div>
                <div className="text-[11px] text-gray-400">
                  接入并产生调用后，外部 AI 客户端将在此实时浮现
                </div>
              </div>
            </button>
          </div>
        ) : (
          <div className={`grid ${agentGridClass} justify-items-center -mx-2`}>
            {visibleAgents.map((ag, idx) => {
              const isLive = ag.status === 'live';
              const isToday = ag.status === 'active_today';
              const isTraceTarget =
                Boolean(activeTraceClientLower) &&
                ag.name.toLowerCase() === activeTraceClientLower;
              const isHi = hoveredAgent === idx || hoveredHub;

              const fetchedLayers = Object.entries(ag.layersHit ?? {})
                .filter(([, cnt]) => (cnt ?? 0) > 0)
                .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
                .slice(0, 3) as Array<[McpTraceLayer, number]>;

              return (
                <div
                  key={ag.id}
                  className={`px-2 w-full ${
                    agentCount === 1
                      ? 'max-w-[340px]'
                      : agentCount === 2
                      ? 'max-w-[300px]'
                      : agentCount === 3
                      ? 'max-w-[290px]'
                      : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onOpenObserve?.(ag.name)}
                    onMouseEnter={() => setHoveredAgent(idx)}
                    onMouseLeave={() => setHoveredAgent(null)}
                    className={`group relative block w-full text-left cursor-pointer rounded-xl border bg-[var(--surface-elevated)]/94 backdrop-blur-md px-4 py-3.5 transition-all duration-300 ${
                      isLive || isTraceTarget
                        ? 'border-emerald-500/45 shadow-[0_8px_28px_rgba(16,185,129,0.11)]'
                        : isHi
                        ? 'border-gray-900/25 dark:border-white/25 translate-y-0.5 shadow-[0_8px_24px_rgba(15,23,42,0.06)]'
                        : 'border-[var(--border-hairline)] shadow-[0_1px_2px_rgba(15,23,42,0.02)]'
                    }`}
                  >
                    {/* 顶部接收锚点 */}
                    <span
                      className={`pointer-events-none absolute -top-[4.5px] left-1/2 -translate-x-1/2 h-[8px] w-[8px] rounded-full border transition-all ${
                        isLive || isTraceTarget
                          ? 'border-emerald-500 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]'
                          : 'border-emerald-500/70 bg-[var(--surface-elevated)]'
                      }`}
                    />

                    {/* Row 1: Agent 名称 + 延迟 + 实时状态点 */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[13px] font-semibold text-gray-900 truncate">
                        <Terminal className="h-3.5 w-3.5 text-gray-400 shrink-0" />
                        <span className="truncate">{ag.name}</span>
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {typeof ag.lastDurationMs === 'number' && (
                          <span className="font-mono text-[10.5px] text-gray-400 tabular-nums">
                            {ag.lastDurationMs}ms
                          </span>
                        )}
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isLive
                              ? 'bg-emerald-500 animate-pulse'
                              : isToday
                              ? 'bg-emerald-500/75'
                              : 'bg-gray-400'
                          }`}
                        />
                      </div>
                    </div>

                    {/* Row 2: 调用频次与知识获取量 */}
                    <div className="mt-2 flex items-baseline justify-between gap-2">
                      <span
                        className={`text-[11.5px] font-medium truncate ${
                          isLive
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isToday
                            ? 'text-gray-800'
                            : 'text-gray-500'
                        }`}
                      >
                        {isLive
                          ? `实时调用中 · 今日 ${ag.todayCalls} 次`
                          : isToday
                          ? `今日 ${ag.todayCalls} 次调用`
                          : `近期 ${ag.totalRecentCalls} 次 · ${formatRelativeShort(ag.lastCalledAt)}`}
                      </span>
                      {ag.todayKnowledgeHits > 0 && (
                        <span className="font-mono text-[10.5px] text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                          +{ag.todayKnowledgeHits} 知识
                        </span>
                      )}
                    </div>

                    {/* Row 3: 命中的知识来源 + 工具 */}
                    <div className="mt-2 min-h-[20px] flex items-center gap-1 overflow-hidden">
                      {fetchedLayers.length > 0 ? (
                        fetchedLayers.map(([layer]) => (
                          <span
                            key={layer}
                            className="inline-flex items-center rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-gray-600 dark:text-gray-300 shrink-0"
                          >
                            {LAYER_SHORT_LABEL[layer]}
                          </span>
                        ))
                      ) : (
                        <span className="inline-flex items-center rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500 shrink-0">
                          {ag.lastActionLabel || '工具调用'}
                        </span>
                      )}
                      {ag.lastTool && (
                        <span className="font-mono text-[10px] text-gray-400 truncate ml-auto">
                          {ag.lastTool}
                        </span>
                      )}
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
