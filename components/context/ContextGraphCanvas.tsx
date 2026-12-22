'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Focus,
  Loader2,
  Maximize2,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  ContextGraphEdge,
  ContextGraphNode,
  ContextGraphNodeType,
  ContextGraphResponse,
} from '@/lib/brain/graph';

type SimNode = ContextGraphNode & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
};

const NODE_STYLE: Record<
  ContextGraphNodeType,
  { label: string; color: string; dotClass: string }
> = {
  project: { label: '项目', color: '#111827', dotClass: 'bg-gray-900 dark:bg-white' },
  memory: { label: '记忆', color: '#6366f1', dotClass: 'bg-indigo-500' },
  note: { label: '笔记', color: '#3b82f6', dotClass: 'bg-blue-500' },
  kb: { label: '知识库', color: '#f59e0b', dotClass: 'bg-amber-500' },
  wiki: { label: 'Wiki', color: '#8b5cf6', dotClass: 'bg-violet-500' },
  session: { label: '会话', color: '#64748b', dotClass: 'bg-slate-500' },
};

const RELATION_LABEL: Record<ContextGraphEdge['relation'], string> = {
  belongs_to: '所属项目',
  distilled_from: '提炼溯源',
  wikilink: '词条关联',
  shared_tag: '主题共现',
};

type Props = {
  graph: ContextGraphResponse | null;
  loading: boolean;
  onRefresh: () => void;
};

export default function ContextGraphCanvas({ graph, loading, onRefresh }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<ContextGraphEdge[]>([]);
  const transformRef = useRef({ x: 0, y: 0, k: 1 });
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const isPanningRef = useRef(false);
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const alphaRef = useRef(1);

  const [typeFilter, setTypeFilter] = useState<ContextGraphNodeType | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [hoveredNode, setHoveredNode] = useState<ContextGraphNode | null>(null);
  const [selectedNode, setSelectedNode] = useState<ContextGraphNode | null>(null);

  const filteredGraph = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] };
    const q = searchQuery.trim().toLowerCase();
    const kept = graph.nodes.filter((n) => {
      if (typeFilter !== 'all' && n.type !== typeFilter) return false;
      if (q) {
        const hay = `${n.label} ${n.subtitle || ''} ${n.excerpt || ''} ${(n.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const keptIds = new Set(kept.map((n) => n.id));
    const edges = graph.edges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target));
    return { nodes: kept, edges };
  }, [graph, typeFilter, searchQuery]);

  // Connected neighbor lookup for selected node inspector
  const selectedNeighbors = useMemo(() => {
    if (!selectedNode || !graph) return [];
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const list: Array<{ node: ContextGraphNode; relation: ContextGraphEdge['relation'] }> = [];
    for (const e of graph.edges) {
      if (e.source === selectedNode.id) {
        const other = nodeMap.get(e.target);
        if (other) list.push({ node: other, relation: e.relation });
      } else if (e.target === selectedNode.id) {
        const other = nodeMap.get(e.source);
        if (other) list.push({ node: other, relation: e.relation });
      }
    }
    return list.slice(0, 16);
  }, [selectedNode, graph]);

  useEffect(() => {
    selectedIdRef.current = selectedNode?.id ?? null;
  }, [selectedNode]);

  // Initialize force simulation when filtered graph changes
  useEffect(() => {
    const count = filteredGraph.nodes.length;
    const simNodes: SimNode[] = filteredGraph.nodes.map((n, idx) => {
      const angle = (idx / Math.max(1, count)) * Math.PI * 2;
      const ring = n.type === 'project' ? 50 : 120 + (idx % 4) * 55;
      return {
        ...n,
        x: Math.cos(angle) * ring + (Math.random() - 0.5) * 24,
        y: Math.sin(angle) * ring + (Math.random() - 0.5) * 24,
        vx: 0,
        vy: 0,
        radius: n.type === 'project' ? 14 : Math.max(5.5, Math.min(10.5, 4.5 + n.weight * 1.1)),
      };
    });

    simNodesRef.current = simNodes;
    edgesRef.current = filteredGraph.edges;
    transformRef.current = { x: 0, y: 0, k: 1 };
    alphaRef.current = 1;
  }, [filteredGraph]);

  // Animation loop: force physics + crisp high-DPI Canvas rendering
  useEffect(() => {
    let rafId = 0;

    const tick = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));

      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const nodes = simNodesRef.current;
      const edges = edgesRef.current;
      const nodeById = new Map(nodes.map((n) => [n.id, n]));

      // Force simulation step
      if (alphaRef.current > 0.015 && nodes.length > 0) {
        const alpha = alphaRef.current;
        const repulsion = 2100;
        const springDist = 96;

        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          // Center gravity
          a.vx -= a.x * 0.008 * alpha;
          a.vy -= a.y * 0.008 * alpha;

          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            let dx = a.x - b.x;
            let dy = a.y - b.y;
            let distSq = dx * dx + dy * dy;
            if (distSq < 1) {
              dx = (Math.random() - 0.5) * 2;
              dy = (Math.random() - 0.5) * 2;
              distSq = dx * dx + dy * dy;
            }
            const dist = Math.sqrt(distSq);
            const force = (repulsion / distSq) * alpha;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx += fx;
            a.vy += fy;
            b.vx -= fx;
            b.vy -= fy;
          }
        }

        for (const e of edges) {
          const s = nodeById.get(e.source);
          const t = nodeById.get(e.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
          const targetLen = e.relation === 'belongs_to' ? 115 : springDist;
          const pull = (dist - targetLen) * 0.032 * alpha;
          const fx = (dx / dist) * pull;
          const fy = (dy / dist) * pull;
          s.vx += fx;
          s.vy += fy;
          t.vx -= fx;
          t.vy -= fy;
        }

        for (const n of nodes) {
          if (dragNodeRef.current === n) {
            n.vx = 0;
            n.vy = 0;
            continue;
          }
          n.vx *= 0.84;
          n.vy *= 0.84;
          n.x += n.vx;
          n.y += n.vy;
        }

        alphaRef.current *= 0.985;
      }

      // Determine spotlight neighborhood
      const focusId = hoveredIdRef.current || selectedIdRef.current;
      const activeSet = new Set<string>();
      if (focusId) {
        activeSet.add(focusId);
        for (const e of edges) {
          if (e.source === focusId) activeSet.add(e.target);
          if (e.target === focusId) activeSet.add(e.source);
        }
      }

      const isDark = document.documentElement.classList.contains('dark');
      const { x: tx, y: ty, k } = transformRef.current;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      ctx.translate(w / 2 + tx, h / 2 + ty);
      ctx.scale(k, k);

      // Draw edges
      for (const e of edges) {
        const s = nodeById.get(e.source);
        const t = nodeById.get(e.target);
        if (!s || !t) continue;
        const isHi = !focusId || (activeSet.has(s.id) && activeSet.has(t.id));

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        if (e.relation === 'distilled_from') {
          ctx.strokeStyle = isHi
            ? 'rgba(16, 185, 129, 0.55)'
            : isDark
            ? 'rgba(255,255,255,0.05)'
            : 'rgba(15,23,42,0.05)';
          ctx.lineWidth = isHi ? 1.4 / k : 0.8 / k;
        } else if (e.relation === 'wikilink') {
          ctx.strokeStyle = isHi
            ? 'rgba(99, 102, 241, 0.5)'
            : isDark
            ? 'rgba(255,255,255,0.05)'
            : 'rgba(15,23,42,0.05)';
          ctx.lineWidth = isHi ? 1.3 / k : 0.8 / k;
        } else {
          ctx.strokeStyle = isHi
            ? isDark
              ? 'rgba(255,255,255,0.16)'
              : 'rgba(15,23,42,0.13)'
            : isDark
            ? 'rgba(255,255,255,0.04)'
            : 'rgba(15,23,42,0.04)';
          ctx.lineWidth = 0.9 / k;
        }
        ctx.stroke();
      }

      // Draw nodes
      for (const n of nodes) {
        const isHi = !focusId || activeSet.has(n.id);
        const isFocused = focusId === n.id;
        const baseColor =
          n.type === 'project'
            ? isDark
              ? '#f3f4f6'
              : '#111827'
            : NODE_STYLE[n.type].color;

        ctx.globalAlpha = isHi ? 1 : 0.16;

        // Subtle glow ring on focused or project nodes
        if (isFocused || n.type === 'project') {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + (isFocused ? 5 : 3), 0, Math.PI * 2);
          ctx.fillStyle = isFocused
            ? 'rgba(16, 185, 129, 0.22)'
            : isDark
            ? 'rgba(255,255,255,0.08)'
            : 'rgba(15,23,42,0.06)';
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = baseColor;
        ctx.fill();

        // Labels for projects, focused/neighbor nodes, or when zoomed in
        const showLabel =
          n.type === 'project' ||
          isFocused ||
          (focusId && activeSet.has(n.id)) ||
          k > 1.12 ||
          nodes.length <= 28;
        if (showLabel) {
          ctx.font = `${n.type === 'project' || isFocused ? '600' : '500'} ${Math.max(
            9.5,
            (n.type === 'project' ? 11.5 : 10.5) / Math.min(1.4, k)
          )}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillStyle = isDark ? 'rgba(243,244,246,0.92)' : 'rgba(17,24,39,0.88)';
          const short = n.label.length > 18 ? `${n.label.slice(0, 18)}…` : n.label;
          ctx.fillText(short, n.x, n.y + n.radius + 13 / Math.min(1.3, k));
        }

        ctx.globalAlpha = 1;
      }

      ctx.restore();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const { x: tx, y: ty, k } = transformRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2 - tx) / k,
      y: (clientY - rect.top - rect.height / 2 - ty) / k,
    };
  };

  const hitTest = (wx: number, wy: number): SimNode | null => {
    const nodes = simNodesRef.current;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const dx = wx - n.x;
      const dy = wy - n.y;
      const hitR = Math.max(n.radius + 6, 12);
      if (dx * dx + dy * dy <= hitR * hitR) return n;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = hitTest(world.x, world.y);
    lastPointerRef.current = { x: e.clientX, y: e.clientY };
    if (hit) {
      dragNodeRef.current = hit;
      setSelectedNode(hit);
      alphaRef.current = Math.max(alphaRef.current, 0.35);
    } else {
      isPanningRef.current = true;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const dx = e.clientX - lastPointerRef.current.x;
    const dy = e.clientY - lastPointerRef.current.y;
    lastPointerRef.current = { x: e.clientX, y: e.clientY };

    if (dragNodeRef.current) {
      const { k } = transformRef.current;
      dragNodeRef.current.x += dx / k;
      dragNodeRef.current.y += dy / k;
      alphaRef.current = Math.max(alphaRef.current, 0.25);
      return;
    }
    if (isPanningRef.current) {
      transformRef.current.x += dx;
      transformRef.current.y += dy;
      return;
    }
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = hitTest(world.x, world.y);
    hoveredIdRef.current = hit?.id ?? null;
    setHoveredNode(hit);
  };

  const handlePointerUp = () => {
    dragNodeRef.current = null;
    isPanningRef.current = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    const nextK = Math.min(3, Math.max(0.35, transformRef.current.k * factor));
    transformRef.current.k = nextK;
  };

  const zoomBy = (factor: number) => {
    transformRef.current.k = Math.min(3, Math.max(0.35, transformRef.current.k * factor));
  };

  const resetView = () => {
    transformRef.current = { x: 0, y: 0, k: 1 };
    alphaRef.current = 0.6;
  };

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden relative">
      {/* 图谱主画布 */}
      <div ref={containerRef} className="relative flex-1 min-w-0 h-full overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 context-dot-grid opacity-70"
        />

        {/* 左上角极简类型筛选与搜索条 */}
        <div className="absolute left-4 top-4 z-10 flex flex-wrap items-center gap-1.5 max-w-[calc(100%-120px)]">
          <div className="relative w-44">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="定位节点..."
              className="apple-input h-7.5 pl-8 pr-2 text-[11.5px] bg-[var(--surface-elevated)]/90 backdrop-blur-md"
            />
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 backdrop-blur-md p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setTypeFilter('all')}
              className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                typeFilter === 'all'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              全部 {graph?.stats.totalNodes ?? 0}
            </button>
            {(Object.keys(NODE_STYLE) as ContextGraphNodeType[]).map((t) => {
              const cnt = graph?.stats.byType[t] ?? 0;
              if (cnt === 0) return null;
              const active = typeFilter === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTypeFilter(active ? 'all' : t)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors ${
                    active
                      ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                      : 'text-gray-500 hover:text-gray-900'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${NODE_STYLE[t].dotClass}`} />
                  {NODE_STYLE[t].label}
                  <span className="font-mono text-[10px] opacity-75">{cnt}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 右下角画布控制按钮 */}
        <div className="absolute right-4 bottom-4 z-10 flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 backdrop-blur-md p-1">
          <button
            type="button"
            onClick={() => zoomBy(1.2)}
            title="放大"
            className="flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.82)}
            title="缩小"
            className="flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={resetView}
            title="居中重置"
            className="flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            title="刷新图谱"
            className="flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          >
            <Focus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 左下角悬停提示 */}
        {hoveredNode && (
          <div className="pointer-events-none absolute left-4 bottom-4 z-10 max-w-xs rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/95 backdrop-blur-md px-3.5 py-2.5 shadow-lg">
            <div className="flex items-center gap-1.5 text-[10.5px] text-gray-400">
              <span className={`h-1.5 w-1.5 rounded-full ${NODE_STYLE[hoveredNode.type].dotClass}`} />
              <span>{NODE_STYLE[hoveredNode.type].label}</span>
              {hoveredNode.subtitle && <span className="truncate">· {hoveredNode.subtitle}</span>}
            </div>
            <div className="mt-0.5 text-[12.5px] font-semibold text-gray-900 line-clamp-2">
              {hoveredNode.label}
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex h-full items-center justify-center text-gray-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : filteredGraph.nodes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center px-6">
            <p className="text-[13px] font-medium text-gray-600">当前图谱暂无节点</p>
            <p className="text-[11.5px] text-gray-400 max-w-md leading-relaxed">
              在「来源」页点击「同步上下文」后，笔记、知识库文档、长期记忆与 AI 对话会自动关联成全局知识图谱
            </p>
            <Link href="/context/sources" className="apple-btn-secondary h-8 px-3 text-[12px]">
              前往来源页同步
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onWheel={handleWheel}
            className="h-full w-full cursor-grab active:cursor-grabbing"
          />
        )}
      </div>

      {/* 右侧节点检查器（选中节点时展示） */}
      {selectedNode && (
        <aside className="w-[330px] shrink-0 border-l border-[var(--border-hairline)] bg-[var(--surface-inspector)] flex flex-col overflow-hidden">
          <div className="h-12 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-gray-600">
              <span className={`h-2 w-2 rounded-full ${NODE_STYLE[selectedNode.type].dotClass}`} />
              {NODE_STYLE[selectedNode.type].label}节点
            </span>
            <button
              type="button"
              onClick={() => setSelectedNode(null)}
              className="text-gray-400 hover:text-gray-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div>
              <h3 className="text-[14px] font-semibold text-gray-900 leading-snug">
                {selectedNode.label}
              </h3>
              {selectedNode.subtitle && (
                <p className="mt-1 text-[11.5px] text-gray-400">{selectedNode.subtitle}</p>
              )}
            </div>

            {selectedNode.excerpt && (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 text-[12.5px] text-gray-700 leading-relaxed whitespace-pre-wrap">
                {selectedNode.excerpt}
              </div>
            )}

            {selectedNode.tags && selectedNode.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedNode.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-gray-500"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}

            {/* 关联节点 */}
            <div className="space-y-2 border-t border-[var(--border-hairline)] pt-4">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-500">
                <span>关联节点</span>
                <span className="font-mono text-[10.5px] text-gray-400">
                  {selectedNeighbors.length}
                </span>
              </div>
              {selectedNeighbors.length === 0 ? (
                <p className="text-[11.5px] text-gray-400">暂无直接关联</p>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                  {selectedNeighbors.map(({ node, relation }, i) => (
                    <button
                      key={`${node.id}-${i}`}
                      type="button"
                      onClick={() => setSelectedNode(node)}
                      className="w-full text-left px-3 py-2 flex items-center justify-between gap-2 hover:bg-[var(--surface-inspector)] transition-colors"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${NODE_STYLE[node.type].dotClass}`}
                        />
                        <span className="text-[12px] text-gray-800 truncate">{node.label}</span>
                      </span>
                      <span className="text-[10px] text-gray-400 shrink-0">
                        {RELATION_LABEL[relation]}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {selectedNode.href && (
            <div className="p-3.5 border-t border-[var(--border-hairline)] shrink-0">
              <Link
                href={selectedNode.href}
                className="apple-btn-secondary w-full h-8 text-[12px] justify-center"
              >
                打开原始来源
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
