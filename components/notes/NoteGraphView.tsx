'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, RefreshCw, Search, ZoomIn, ZoomOut } from 'lucide-react';
import type { NoteGraphData, NoteGraphNode } from '@/lib/notes';

type SimNode = NoteGraphNode & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
};

type NoteGraphViewProps = {
  data: NoteGraphData;
  activeNoteId?: string | null;
  compact?: boolean;
  onOpenNote: (node: NoteGraphNode) => void;
  onRefresh?: () => void;
};

export default function NoteGraphView({
  data,
  activeNoteId,
  compact = false,
  onOpenNote,
  onRefresh,
}: NoteGraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [filterText, setFilterText] = useState('');
  const [showOrphans, setShowOrphans] = useState(true);
  const [showUnresolved, setShowUnresolved] = useState(true);
  const [hoveredTitle, setHoveredTitle] = useState<string | null>(null);

  const filteredData = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const visibleNodes = data.nodes.filter((n) => {
      if (!showUnresolved && !n.exists) return false;
      if (!showOrphans && n.link_count === 0 && n.id !== activeNoteId) return false;
      if (q && !n.title.toLowerCase().includes(q) && !n.tags.some((t) => t.toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = data.edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));
    return { nodes: visibleNodes, edges: visibleEdges };
  }, [activeNoteId, data.edges, data.nodes, filterText, showOrphans, showUnresolved]);

  const simRef = useRef<{
    nodes: SimNode[];
    edges: Array<{ source: SimNode; target: SimNode }>;
    camX: number;
    camY: number;
    scale: number;
    hoverId: string | null;
    dragNode: SimNode | null;
    panStart: { x: number; y: number; camX: number; camY: number } | null;
    didMove: boolean;
    alpha: number;
  }>({
    nodes: [],
    edges: [],
    camX: 0,
    camY: 0,
    scale: 1,
    hoverId: null,
    dragNode: null,
    panStart: null,
    didMove: false,
    alpha: 1,
  });

  const resetCamera = useCallback(() => {
    simRef.current.camX = 0;
    simRef.current.camY = 0;
    simRef.current.scale = compact ? 0.95 : 1;
    simRef.current.alpha = Math.max(simRef.current.alpha, 0.35);
  }, [compact]);

  const zoomBy = useCallback((factor: number) => {
    simRef.current.scale = Math.max(0.3, Math.min(3, simRef.current.scale * factor));
  }, []);

  // Rebuild simulation nodes whenever filteredData changes
  useEffect(() => {
    const prevById = new Map(simRef.current.nodes.map((n) => [n.id, n]));
    const count = Math.max(1, filteredData.nodes.length);
    const spread = compact ? 70 : Math.min(260, 75 + count * 10);

    const nodes: SimNode[] = filteredData.nodes.map((n, idx) => {
      const prev = prevById.get(n.id);
      const angle = (idx / count) * Math.PI * 2;
      const r = n.id === activeNoteId && compact ? 0 : spread * (0.45 + ((idx * 37) % 100) / 160);
      return {
        ...n,
        x: prev ? prev.x : Math.cos(angle) * r,
        y: prev ? prev.y : Math.sin(angle) * r,
        vx: 0,
        vy: 0,
        radius: Math.min(14, (compact ? 4.5 : 5.5) + Math.sqrt(n.link_count) * 2.1),
      };
    });

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const edges = filteredData.edges
      .map((e) => {
        const source = nodeById.get(e.source);
        const target = nodeById.get(e.target);
        return source && target ? { source, target } : null;
      })
      .filter((e): e is { source: SimNode; target: SimNode } => Boolean(e));

    simRef.current.nodes = nodes;
    simRef.current.edges = edges;
    simRef.current.alpha = 1;
  }, [activeNoteId, compact, filteredData]);

  // Animation & physics loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const tick = () => {
      const sim = simRef.current;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const ctx = canvas.getContext('2d');

      if (ctx) {
        // Physics step while cooling or dragging
        if (sim.alpha > 0.008 || sim.dragNode) {
          const nodes = sim.nodes;
          const repulsion = compact ? 1100 : 2200;
          const linkDist = compact ? 58 : 96;
          const centerPull = compact ? 0.028 : 0.016;

          for (let i = 0; i < nodes.length; i++) {
            const a = nodes[i];
            for (let j = i + 1; j < nodes.length; j++) {
              const b = nodes[j];
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const distSq = dx * dx + dy * dy + 25;
              const force = repulsion / distSq;
              const dist = Math.sqrt(distSq);
              const fx = (dx / dist) * force;
              const fy = (dy / dist) * force;
              a.vx -= fx * 0.14;
              a.vy -= fy * 0.14;
              b.vx += fx * 0.14;
              b.vy += fy * 0.14;
            }
          }

          for (const edge of sim.edges) {
            const dx = edge.target.x - edge.source.x;
            const dy = edge.target.y - edge.source.y;
            const dist = Math.sqrt(dx * dx + dy * dy) || 1;
            const diff = (dist - linkDist) * 0.04;
            const fx = (dx / dist) * diff;
            const fy = (dy / dist) * diff;
            edge.source.vx += fx;
            edge.source.vy += fy;
            edge.target.vx -= fx;
            edge.target.vy -= fy;
          }

          for (const node of nodes) {
            if (node === sim.dragNode) {
              node.vx = 0;
              node.vy = 0;
              continue;
            }
            node.vx -= node.x * centerPull;
            node.vy -= node.y * centerPull;
            node.vx *= 0.82;
            node.vy *= 0.82;
            node.x += node.vx * Math.max(0.25, sim.alpha);
            node.y += node.vy * Math.max(0.25, sim.alpha);
          }

          sim.alpha *= 0.985;
        }

        // Theme-aware colors
        const isDark = document.documentElement.dataset.theme === 'dark';
        const edgeColor = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)';
        const edgeHighlight = isDark ? 'rgba(129,140,248,0.8)' : 'rgba(79,70,229,0.7)';
        const nodeDefault = isDark ? '#94a3b8' : '#475569';
        const nodeDaily = isDark ? '#34d399' : '#10b981';
        const nodeActive = isDark ? '#818cf8' : '#4f46e5';
        const nodeGhost = isDark ? 'rgba(148,163,184,0.38)' : 'rgba(148,163,184,0.55)';
        const labelColor = isDark ? 'rgba(241,245,249,0.85)' : 'rgba(15,23,42,0.8)';
        const labelDim = isDark ? 'rgba(241,245,249,0.22)' : 'rgba(15,23,42,0.2)';

        // Determine neighbor set when hovering
        const hoverId = sim.hoverId;
        const neighborIds = new Set<string>();
        if (hoverId) {
          neighborIds.add(hoverId);
          for (const e of sim.edges) {
            if (e.source.id === hoverId) neighborIds.add(e.target.id);
            if (e.target.id === hoverId) neighborIds.add(e.source.id);
          }
        }

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        ctx.translate(w / 2 + sim.camX, h / 2 + sim.camY);
        ctx.scale(sim.scale, sim.scale);

        // Draw edges
        for (const edge of sim.edges) {
          const isLit =
            hoverId && (edge.source.id === hoverId || edge.target.id === hoverId);
          ctx.beginPath();
          ctx.moveTo(edge.source.x, edge.source.y);
          ctx.lineTo(edge.target.x, edge.target.y);
          ctx.strokeStyle = isLit ? edgeHighlight : edgeColor;
          ctx.globalAlpha = hoverId && !isLit ? 0.16 : 1;
          ctx.lineWidth = isLit ? 1.6 / sim.scale : 1 / sim.scale;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Draw nodes
        for (const node of sim.nodes) {
          const isActive = node.id === activeNoteId;
          const isHovered = node.id === hoverId;
          const isDimmed = Boolean(hoverId && !neighborIds.has(node.id));

          ctx.globalAlpha = isDimmed ? 0.2 : 1;
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);

          if (!node.exists) {
            ctx.fillStyle = isDark ? '#1e2028' : '#ffffff';
            ctx.fill();
            ctx.setLineDash([3 / sim.scale, 2.5 / sim.scale]);
            ctx.strokeStyle = isHovered ? nodeActive : nodeGhost;
            ctx.lineWidth = 1.4 / sim.scale;
            ctx.stroke();
            ctx.setLineDash([]);
          } else {
            ctx.fillStyle = isActive || isHovered ? nodeActive : node.is_daily ? nodeDaily : nodeDefault;
            ctx.fill();
            if (isActive || isHovered) {
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius + 3.5 / sim.scale, 0, Math.PI * 2);
              ctx.strokeStyle = isDark ? 'rgba(129,140,248,0.45)' : 'rgba(79,70,229,0.32)';
              ctx.lineWidth = 2 / sim.scale;
              ctx.stroke();
            }
          }

          // Labels
          const showLabel =
            isHovered ||
            isActive ||
            (hoverId && neighborIds.has(node.id)) ||
            (!compact && sim.scale >= 0.72) ||
            (compact && sim.nodes.length <= 12);

          if (showLabel) {
            const fontSize = Math.max(9.5, Math.min(13, (compact ? 10.5 : 11.5) / Math.sqrt(sim.scale)));
            ctx.font = `${isActive || isHovered ? 600 : 500} ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillStyle = isDimmed ? labelDim : labelColor;
            const shortTitle = node.title.length > 18 ? `${node.title.slice(0, 17)}…` : node.title;
            ctx.fillText(shortTitle, node.x, node.y + node.radius + 4 / sim.scale);
          }
        }

        ctx.restore();
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [activeNoteId, compact]);

  // Pointer hit testing & interactions
  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sim = simRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2 - sim.camX) / sim.scale,
      y: (clientY - rect.top - rect.height / 2 - sim.camY) / sim.scale,
    };
  };

  const findNodeAt = (worldX: number, worldY: number): SimNode | null => {
    const sim = simRef.current;
    for (let i = sim.nodes.length - 1; i >= 0; i--) {
      const n = sim.nodes[i];
      const dx = worldX - n.x;
      const dy = worldY - n.y;
      const hitR = n.radius + 6 / sim.scale;
      if (dx * dx + dy * dy <= hitR * hitR) return n;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    sim.didMove = false;
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(world.x, world.y);
    if (hit) {
      sim.dragNode = hit;
      sim.alpha = Math.max(sim.alpha, 0.5);
    } else {
      sim.panStart = {
        x: e.clientX,
        y: e.clientY,
        camX: sim.camX,
        camY: sim.camY,
      };
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    const world = screenToWorld(e.clientX, e.clientY);

    if (sim.dragNode) {
      sim.didMove = true;
      sim.dragNode.x = world.x;
      sim.dragNode.y = world.y;
      sim.alpha = Math.max(sim.alpha, 0.4);
      return;
    }

    if (sim.panStart) {
      const dx = e.clientX - sim.panStart.x;
      const dy = e.clientY - sim.panStart.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) sim.didMove = true;
      sim.camX = sim.panStart.camX + dx;
      sim.camY = sim.panStart.camY + dy;
      return;
    }

    const hit = findNodeAt(world.x, world.y);
    const nextHover = hit?.id ?? null;
    if (sim.hoverId !== nextHover) {
      sim.hoverId = nextHover;
      setHoveredTitle(hit ? (hit.exists ? hit.title : `${hit.title}（未创建，点击新建）`) : null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    const dragged = sim.dragNode;
    const didMove = sim.didMove;
    sim.dragNode = null;
    sim.panStart = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (dragged && !didMove) {
      onOpenNote(dragged);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    zoomBy(factor);
  };

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          simRef.current.hoverId = null;
          setHoveredTitle(null);
        }}
        onWheel={handleWheel}
        className={`block h-full w-full ${hoveredTitle ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'}`}
      />

      {!compact && (
        <div className="apple-popover absolute left-4 top-4 flex flex-wrap items-center gap-2 px-3 py-2 text-[12px]">
          <div className="relative w-44">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选节点或标签..."
              className="apple-input h-7 pl-7 pr-2 text-[12px]"
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-gray-600">
            <input
              type="checkbox"
              checked={showOrphans}
              onChange={(e) => setShowOrphans(e.target.checked)}
              className="accent-gray-900"
            />
            孤立节点
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-gray-600">
            <input
              type="checkbox"
              checked={showUnresolved}
              onChange={(e) => setShowUnresolved(e.target.checked)}
              className="accent-gray-900"
            />
            虚链
          </label>
          <span className="text-[11px] tabular-nums text-gray-400">
            {filteredData.nodes.length} 节点 · {filteredData.edges.length} 连线
          </span>
        </div>
      )}

      <div className="absolute right-3 bottom-3 flex items-center gap-1">
        <button
          type="button"
          onClick={() => zoomBy(1.2)}
          title="放大"
          className="apple-btn-secondary h-7 w-7 !rounded-lg"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomBy(0.83)}
          title="缩小"
          className="apple-btn-secondary h-7 w-7 !rounded-lg"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={resetCamera}
          title="重置视角"
          className="apple-btn-secondary h-7 w-7 !rounded-lg"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            title="刷新图谱"
            className="apple-btn-secondary h-7 w-7 !rounded-lg"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {filteredData.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-gray-400">
          暂无关联节点，在笔记中使用 [[双链]] 建立知识连接
        </div>
      )}
    </div>
  );
}
