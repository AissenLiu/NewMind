'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Focus, Maximize2, Minus, Plus, RotateCcw } from 'lucide-react';
import type { WeKnoraWikiGraphData, WeKnoraWikiGraphNode } from '@/lib/weknora/types';

type SimNode = WeKnoraWikiGraphNode & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
};

export const WIKI_TYPE_META: Record<string, { label: string; color: string; pill: string }> = {
  concept: { label: '概念', color: '#6366f1', pill: 'bg-indigo-50 text-indigo-700 border-indigo-200/80' },
  entity: { label: '实体', color: '#10b981', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200/80' },
  summary: { label: '摘要', color: '#f59e0b', pill: 'bg-amber-50 text-amber-700 border-amber-200/80' },
  synthesis: { label: '综述', color: '#8b5cf6', pill: 'bg-violet-50 text-violet-700 border-violet-200/80' },
  comparison: { label: '对比', color: '#ec4899', pill: 'bg-pink-50 text-pink-700 border-pink-200/80' },
  index: { label: '目录', color: '#64748b', pill: 'bg-slate-100 text-slate-700 border-slate-200/80' },
};

export function getWikiTypeMeta(pageType?: string) {
  const key = (pageType || '').toLowerCase();
  return (
    WIKI_TYPE_META[key] || {
      label: pageType || '词条',
      color: '#475569',
      pill: 'bg-gray-100 text-gray-700 border-gray-200/80',
    }
  );
}

type WikiGraphCanvasProps = {
  graph: WeKnoraWikiGraphData;
  selectedSlug: string | null;
  egoCenter: string | null;
  onSelectNode: (slug: string) => void;
  onFocusEgo: (slug: string | null) => void;
};

const COOL_FRAMES = 220;

export default function WikiGraphCanvas({
  graph,
  selectedSlug,
  egoCenter,
  onSelectNode,
  onFocusEgo,
}: WikiGraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [size, setSize] = useState({ width: 640, height: 460 });
  const [activeTypeFilter, setActiveTypeFilter] = useState<string>('');
  const [hoveredNode, setHoveredNode] = useState<WeKnoraWikiGraphNode | null>(null);

  const transformRef = useRef({ x: 320, y: 230, scale: 1 });
  const nodesRef = useRef<SimNode[]>([]);
  const nodeBySlugRef = useRef<Map<string, SimNode>>(new Map());
  const edgesRef = useRef(graph.edges);
  const selectedSlugRef = useRef(selectedSlug);
  const egoCenterRef = useRef(egoCenter);
  const sizeRef = useRef(size);

  const dragNodeRef = useRef<SimNode | null>(null);
  const panningRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });
  const hoveredSlugRef = useRef<string | null>(null);
  const didDragRef = useRef(false);

  // 按需渲染循环控制：物理冷却后自动停止 rAF，彻底避免静止空转
  const frameRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const needsDrawRef = useRef(false);

  const availableTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of graph.nodes) {
      const t = (n.page_type || 'concept').toLowerCase();
      counts.set(t, (counts.get(t) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [graph.nodes]);

  const filteredGraph = useMemo(() => {
    if (!activeTypeFilter) return graph;
    const keptNodes = graph.nodes.filter(
      (n) => (n.page_type || 'concept').toLowerCase() === activeTypeFilter
    );
    const keptSet = new Set(keptNodes.map((n) => n.slug));
    const keptEdges = graph.edges.filter((e) => keptSet.has(e.source) && keptSet.has(e.target));
    return { ...graph, nodes: keptNodes, edges: keptEdges };
  }, [graph, activeTypeFilter]);

  useEffect(() => {
    edgesRef.current = filteredGraph.edges;
    selectedSlugRef.current = selectedSlug;
    egoCenterRef.current = egoCenter;
    sizeRef.current = size;
  }, [filteredGraph.edges, selectedSlug, egoCenter, size]);

  const scheduleRender = useCallback((reheatFrame?: number) => {
    if (typeof reheatFrame === 'number') {
      frameRef.current = Math.min(frameRef.current, reheatFrame);
    }
    needsDrawRef.current = true;
    if (rafIdRef.current !== null) return;

    const tick = () => {
      rafIdRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { width, height } = sizeRef.current;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.floor(width * dpr);
      const targetH = Math.floor(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const nodes = nodesRef.current;
      const nodeBySlug = nodeBySlugRef.current;
      const edges = edgesRef.current;
      const isDragging = Boolean(dragNodeRef.current);

      const alpha = isDragging
        ? 0.35
        : frameRef.current < COOL_FRAMES
        ? Math.max(0, 0.9 * Math.pow(0.983, frameRef.current))
        : 0;

      const physicsActive = alpha > 0.015 && nodes.length > 0;
      if (physicsActive) {
        const repulsion = nodes.length > 80 ? 1400 : 2400;
        const linkDist = nodes.length > 80 ? 85 : 115;

        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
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
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          }
        }

        for (const e of edges) {
          const s = nodeBySlug.get(e.source);
          const t = nodeBySlug.get(e.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const force = (dist - linkDist) * 0.035 * alpha;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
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
          n.vx += -n.x * 0.008 * alpha;
          n.vy += -n.y * 0.008 * alpha;
          n.vx *= 0.82;
          n.vy *= 0.82;
          n.x += Math.max(-18, Math.min(18, n.vx));
          n.y += Math.max(-18, Math.min(18, n.vy));
        }

        if (!isDragging) {
          frameRef.current += 1;
        }
      }

      const curSelected = selectedSlugRef.current;
      const curEgo = egoCenterRef.current;
      const focusSlug = hoveredSlugRef.current || curSelected;
      const connected = new Set<string>();
      if (focusSlug) {
        connected.add(focusSlug);
        for (const e of edges) {
          if (e.source === focusSlug) connected.add(e.target);
          if (e.target === focusSlug) connected.add(e.source);
        }
      }

      const isDark =
        document.documentElement.dataset.theme === 'dark' ||
        document.documentElement.classList.contains('dark');
      const { x: tx, y: ty, scale } = transformRef.current;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);
      ctx.translate(tx, ty);
      ctx.scale(scale, scale);

      for (const e of edges) {
        const s = nodeBySlug.get(e.source);
        const t = nodeBySlug.get(e.target);
        if (!s || !t) continue;

        const isActiveEdge =
          Boolean(focusSlug) && (e.source === focusSlug || e.target === focusSlug);

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.lineWidth = isActiveEdge ? 1.8 / scale : 1 / scale;
        ctx.strokeStyle = isActiveEdge
          ? isDark
            ? 'rgba(165, 180, 252, 0.85)'
            : 'rgba(79, 70, 229, 0.65)'
          : focusSlug
          ? isDark
            ? 'rgba(148, 163, 184, 0.08)'
            : 'rgba(100, 116, 139, 0.1)'
          : isDark
          ? 'rgba(148, 163, 184, 0.25)'
          : 'rgba(100, 116, 139, 0.25)';
        ctx.stroke();
      }

      for (const n of nodes) {
        const meta = getWikiTypeMeta(n.page_type);
        const isSelected = n.slug === curSelected;
        const isHovered = n.slug === hoveredSlugRef.current;
        const isEgo = n.slug === curEgo;
        const dimmed = Boolean(focusSlug) && !connected.has(n.slug);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.22 : 1;

        if (isSelected || isHovered || isEgo) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 5, 0, Math.PI * 2);
          ctx.fillStyle = `${meta.color}2e`;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = meta.color;
        ctx.fill();

        if (isSelected || isHovered || isEgo) {
          ctx.lineWidth = 2 / scale;
          ctx.strokeStyle = isDark ? '#f8fafc' : '#111827';
          ctx.stroke();
        }

        const showLabel =
          scale >= 0.72 ||
          isSelected ||
          isHovered ||
          isEgo ||
          (n.link_count || 0) >= 3 ||
          nodes.length <= 35;
        if (showLabel) {
          const fontSize = Math.max(9.5, Math.min(13, 11.5 / Math.sqrt(scale)));
          ctx.font = `${isSelected || isHovered ? '600' : '500'} ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = isDark ? '#e2e8f0' : '#1f2937';
          const label = n.title.length > 18 ? `${n.title.slice(0, 17)}…` : n.title;
          ctx.fillText(label, n.x, n.y + n.radius + 4);
        }

        ctx.restore();
      }

      ctx.restore();
      needsDrawRef.current = false;

      // 仅在物理未冷却、拖拽中或仍有脏帧时继续下一帧；静止后彻底休眠
      if (physicsActive || isDragging || panningRef.current.active || needsDrawRef.current) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, []);

  // 组件卸载时取消挂起帧
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  // 监听暗黑模式切换，触发单帧重绘
  useEffect(() => {
    const observer = new MutationObserver(() => scheduleRender());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, [scheduleRender]);

  // 监听容器尺寸（仅同步尺寸并保持视野中心平滑偏移，不重置缩放与物理仿真）
  const prevSizeRef = useRef<{ width: number; height: number } | null>(null);
  const hasInitializedViewRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        const nextW = Math.floor(rect.width);
        const nextH = Math.floor(rect.height);
        setSize((prev) =>
          prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }
        );
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const prev = prevSizeRef.current;
    if (!hasInitializedViewRef.current) {
      transformRef.current = { x: size.width / 2, y: size.height / 2, scale: 1 };
      hasInitializedViewRef.current = true;
    } else if (prev && (prev.width !== size.width || prev.height !== size.height)) {
      transformRef.current = {
        ...transformRef.current,
        x: transformRef.current.x + (size.width - prev.width) / 2,
        y: transformRef.current.y + (size.height - prev.height) / 2,
      };
    }
    prevSizeRef.current = size;
    scheduleRender();
  }, [size, scheduleRender]);

  // 初始化力导向节点位置并启动冷却仿真（仅在图谱拓扑变化时运行）
  useEffect(() => {
    const existing = new Map(nodesRef.current.map((n) => [n.slug, n]));
    const count = Math.max(1, filteredGraph.nodes.length);
    const { width, height } = sizeRef.current;
    const spread = Math.min(width, height) * 0.34;

    const nextNodes: SimNode[] = filteredGraph.nodes.map((node, i) => {
      const prev = existing.get(node.slug);
      const angle = (2 * Math.PI * i) / count;
      const r = spread * (0.45 + (0.55 * ((i * 37) % 100)) / 100);
      const radius = Math.min(20, Math.max(7, 7 + Math.sqrt(Math.max(0, node.link_count || 0)) * 2.4));
      return {
        ...node,
        x: prev ? prev.x : Math.cos(angle) * r,
        y: prev ? prev.y : Math.sin(angle) * r,
        vx: 0,
        vy: 0,
        radius,
      };
    });

    nodesRef.current = nextNodes;
    nodeBySlugRef.current = new Map(nextNodes.map((n) => [n.slug, n]));
    if (!hasInitializedViewRef.current) {
      transformRef.current = { x: width / 2, y: height / 2, scale: 1 };
      hasInitializedViewRef.current = true;
    }
    frameRef.current = 0;
    scheduleRender(0);
  }, [filteredGraph.nodes, filteredGraph.edges, scheduleRender]);

  // 选中节点或局部中心切换时单帧重绘
  useEffect(() => {
    scheduleRender();
  }, [selectedSlug, egoCenter, scheduleRender]);

  // 使用原生非 passive wheel 监听以正确阻止外层页面滚动并平滑缩放
  const hasNodes = filteredGraph.nodes.length > 0;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasNodes) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const prev = transformRef.current;
      const nextScale = Math.max(0.25, Math.min(3.5, prev.scale * factor));
      transformRef.current = {
        scale: nextScale,
        x: sx - ((sx - prev.x) / prev.scale) * nextScale,
        y: sy - ((sy - prev.y) / prev.scale) * nextScale,
      };
      scheduleRender();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [hasNodes, scheduleRender]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { wx: 0, wy: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const { x, y, scale } = transformRef.current;
    return { wx: (sx - x) / scale, wy: (sy - y) / scale };
  };

  const hitTest = (wx: number, wy: number): SimNode | null => {
    const nodes = nodesRef.current;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const dx = wx - n.x;
      const dy = wy - n.y;
      const hitR = n.radius + 5;
      if (dx * dx + dy * dy <= hitR * hitR) return n;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    didDragRef.current = false;
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTest(wx, wy);
    if (hit) {
      dragNodeRef.current = hit;
      e.currentTarget.setPointerCapture(e.pointerId);
      scheduleRender(120);
    } else {
      panningRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        origX: transformRef.current.x,
        origY: transformRef.current.y,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      scheduleRender();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    if (dragNodeRef.current) {
      didDragRef.current = true;
      dragNodeRef.current.x = wx;
      dragNodeRef.current.y = wy;
      scheduleRender(140);
      return;
    }
    if (panningRef.current.active) {
      const dx = e.clientX - panningRef.current.startX;
      const dy = e.clientY - panningRef.current.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didDragRef.current = true;
      transformRef.current.x = panningRef.current.origX + dx;
      transformRef.current.y = panningRef.current.origY + dy;
      scheduleRender();
      return;
    }
    const hit = hitTest(wx, wy);
    const nextSlug = hit?.slug ?? null;
    if (hoveredSlugRef.current !== nextSlug) {
      hoveredSlugRef.current = nextSlug;
      setHoveredNode(hit);
      scheduleRender();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const dragged = dragNodeRef.current;
    dragNodeRef.current = null;
    panningRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    if (dragged && !didDragRef.current) {
      onSelectNode(dragged.slug);
    } else if (dragged) {
      scheduleRender(160);
    } else {
      scheduleRender();
    }
  };

  const adjustZoom = (factor: number) => {
    const prev = transformRef.current;
    const cx = size.width / 2;
    const cy = size.height / 2;
    const nextScale = Math.max(0.25, Math.min(3.5, prev.scale * factor));
    transformRef.current = {
      scale: nextScale,
      x: cx - ((cx - prev.x) / prev.scale) * nextScale,
      y: cy - ((cy - prev.y) / prev.scale) * nextScale,
    };
    scheduleRender();
  };

  const resetView = () => {
    transformRef.current = { x: size.width / 2, y: size.height / 2, scale: 1 };
    scheduleRender();
  };

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]"
    >
      {/* 顶部图例与分组聚焦条 */}
      <div className="absolute left-3 top-3 right-3 z-10 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
          <button
            type="button"
            onClick={() => setActiveTypeFilter('')}
            className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm transition-colors ${
              activeTypeFilter === ''
                ? 'border-gray-900 bg-gray-900 text-white'
                : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 text-gray-600 hover:text-gray-900'
            }`}
          >
            全部分组 ({graph.nodes.length})
          </button>
          {availableTypes.map(([t, count]) => {
            const meta = getWikiTypeMeta(t);
            const active = activeTypeFilter === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setActiveTypeFilter(active ? '' : t)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm transition-colors ${
                  active
                    ? 'border-gray-900 bg-gray-900 text-white'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 text-gray-600 hover:text-gray-900'
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{ backgroundColor: meta.color }}
                />
                {meta.label} ({count})
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 pointer-events-auto">
          {egoCenter && (
            <button
              type="button"
              onClick={() => onFocusEgo(null)}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/95 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100"
            >
              <Maximize2 className="h-3 w-3" />
              返回全图
            </button>
          )}
          {!egoCenter && selectedSlug && (
            <button
              type="button"
              onClick={() => onFocusEgo(selectedSlug)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 px-2.5 py-1 text-[11px] font-medium text-gray-600 hover:text-gray-900"
              title="只看当前词条的相关关联"
            >
              <Focus className="h-3 w-3" />
              只看相关
            </button>
          )}
        </div>
      </div>

      {/* Canvas 主体 */}
      {filteredGraph.nodes.length === 0 ? (
        <div className="flex h-full w-full flex-col items-center justify-center text-[12.5px] text-gray-400 px-4 text-center">
          暂无图谱内容（待 AI 整理生成 Wiki 词条后自动展示词条关联图谱）
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          style={{ width: size.width, height: size.height }}
          className="block cursor-grab active:cursor-grabbing"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        />
      )}

      {/* 左下角悬停节点信息 / 统计 */}
      <div className="absolute bottom-3 left-3 z-10 flex items-center gap-2 pointer-events-none">
        {hoveredNode ? (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/95 px-3 py-1.5 text-[11.5px] shadow-sm backdrop-blur-sm">
            <span className="font-semibold text-gray-900">{hoveredNode.title}</span>
            <span className="mx-1.5 text-gray-300">·</span>
            <span className="text-gray-500">{getWikiTypeMeta(hoveredNode.page_type).label}</span>
            <span className="mx-1.5 text-gray-300">·</span>
            <span className="text-gray-500">{hoveredNode.link_count} 条关联</span>
          </div>
        ) : (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 px-2.5 py-1 text-[11px] text-gray-400 backdrop-blur-sm">
            {filteredGraph.nodes.length} 个词条 · {filteredGraph.edges.length} 条关联
            {graph.meta.truncated ? `（核心 ${graph.meta.returned}/${graph.meta.total}）` : ''}
            {' · 点击词条查看内容'}
          </div>
        )}
      </div>

      {/* 右下角缩放控件 */}
      <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/95 p-1 shadow-xs backdrop-blur-sm">
        <button
          type="button"
          onClick={() => adjustZoom(1.25)}
          className="flex h-6 w-6 items-center justify-center rounded text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          title="放大"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => adjustZoom(0.8)}
          className="flex h-6 w-6 items-center justify-center rounded text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          title="缩小"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={resetView}
          className="flex h-6 w-6 items-center justify-center rounded text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
          title="重置视角"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
