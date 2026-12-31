import { randomUUID } from 'node:crypto';
import type { SketchSkeletonElement, SketchSummary } from '@/lib/ideas/types';

export interface ExcalidrawBoundElement {
  id: string;
  type: 'arrow' | 'text';
}

export interface ExcalidrawElementBinding {
  elementId: string;
  focus: number;
  gap: number;
}

export interface ExcalidrawScenePayload {
  type: 'excalidraw';
  version: number;
  source?: string;
  elements: Array<Record<string, unknown>>;
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

function stableHashInt(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2147483647 || 1;
}

export function createEmptySketchContent(): string {
  const payload: ExcalidrawScenePayload = {
    type: 'excalidraw',
    version: 2,
    source: 'newmind',
    elements: [],
    appState: {
      viewBackgroundColor: '#ffffff',
      gridSize: null,
    },
    files: {},
  };
  return JSON.stringify(payload);
}

export function parseSketchContent(raw?: string | null): ExcalidrawScenePayload {
  const fallback: ExcalidrawScenePayload = {
    type: 'excalidraw',
    version: 2,
    source: 'newmind',
    elements: [],
    appState: {
      viewBackgroundColor: '#ffffff',
      gridSize: null,
    },
    files: {},
  };
  if (!raw || typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<ExcalidrawScenePayload>;
    if (!parsed || typeof parsed !== 'object') return fallback;
    const elements = Array.isArray(parsed.elements)
      ? parsed.elements.filter((el): el is Record<string, unknown> => Boolean(el && typeof el === 'object'))
      : [];
    const appState =
      parsed.appState && typeof parsed.appState === 'object' && !Array.isArray(parsed.appState)
        ? { ...(parsed.appState as Record<string, unknown>) }
        : { viewBackgroundColor: '#ffffff', gridSize: null };
    const files =
      parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)
        ? { ...(parsed.files as Record<string, unknown>) }
        : {};
    return {
      type: 'excalidraw',
      version: 2,
      source: 'newmind',
      elements,
      appState,
      files,
    };
  } catch {
    return fallback;
  }
}

export function summarizeSketchElements(raw?: string | null): SketchSummary {
  const scene = parseSketchContent(raw);
  const alive = scene.elements.filter((el) => el.isDeleted !== true);
  const nodes: SketchSummary['nodes'] = [];
  const edges: SketchSummary['edges'] = [];
  const texts: string[] = [];

  for (const el of alive) {
    const type = String(el.type ?? '');
    const id = String(el.id ?? '');
    if (type === 'text') {
      const txt = String(el.originalText ?? el.text ?? '').trim();
      if (txt) texts.push(txt);
      if (!el.containerId) {
        nodes.push({
          id,
          type,
          text: txt || undefined,
          x: Math.round(Number(el.x ?? 0)),
          y: Math.round(Number(el.y ?? 0)),
          width: Math.round(Number(el.width ?? 0)),
          height: Math.round(Number(el.height ?? 0)),
        });
      }
      continue;
    }

    if (type === 'arrow' || type === 'line') {
      const startBinding = el.startBinding as { elementId?: string } | null | undefined;
      const endBinding = el.endBinding as { elementId?: string } | null | undefined;
      const labelEl = alive.find((c) => c.type === 'text' && c.containerId === id);
      edges.push({
        id,
        type,
        fromId: startBinding?.elementId ? String(startBinding.elementId) : undefined,
        toId: endBinding?.elementId ? String(endBinding.elementId) : undefined,
        label: labelEl ? String(labelEl.originalText ?? labelEl.text ?? '').trim() || undefined : undefined,
      });
      continue;
    }

    const boundText = alive.find((c) => c.type === 'text' && c.containerId === id);
    nodes.push({
      id,
      type,
      text: boundText ? String(boundText.originalText ?? boundText.text ?? '').trim() || undefined : undefined,
      x: Math.round(Number(el.x ?? 0)),
      y: Math.round(Number(el.y ?? 0)),
      width: Math.round(Number(el.width ?? 0)),
      height: Math.round(Number(el.height ?? 0)),
    });
  }

  return {
    elementCount: alive.length,
    nodes,
    edges,
    texts,
  };
}

export function extractSketchSummaryText(raw?: string | null): string {
  const summary = summarizeSketchElements(raw);
  const parts: string[] = [];
  if (summary.texts.length > 0) {
    parts.push(summary.texts.join(' · '));
  }
  const shapeCount = summary.nodes.filter((n) => n.type !== 'text').length;
  const edgeCount = summary.edges.length;
  if (shapeCount > 0 || edgeCount > 0) {
    parts.push(`图形 ${shapeCount} 个 · 连线 ${edgeCount} 条`);
  } else if (summary.texts.length === 0 && summary.elementCount > 0) {
    parts.push(`手绘元素 ${summary.elementCount} 个`);
  }
  return parts.join(' | ').slice(0, 600);
}

function isNativeExcalidrawElement(el: unknown): el is Record<string, unknown> {
  if (!el || typeof el !== 'object') return false;
  const rec = el as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    typeof rec.type === 'string' &&
    typeof rec.versionNonce === 'number' &&
    typeof rec.seed === 'number' &&
    typeof rec.strokeWidth === 'number'
  );
}

function makeBaseElement(id: string, type: string, overrides: Record<string, unknown>): Record<string, unknown> {
  const seed = stableHashInt(id);
  const versionNonce = stableHashInt(`${id}:${Date.now()}:${Math.random()}`);
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 160,
    height: 72,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: type === 'rectangle' ? { type: 3 } : type === 'diamond' ? { type: 2 } : type === 'arrow' || type === 'line' ? { type: 2 } : null,
    seed,
    version: 1,
    versionNonce,
    isDeleted: false,
    boundElements: [],
    updated: Date.now(),
    link: null,
    locked: false,
    ...overrides,
  };
}

function estimateTextMetrics(text: string, fontSize: number): { width: number; height: number } {
  const lines = text.split('\n');
  let maxUnits = 1;
  for (const line of lines) {
    let units = 0;
    for (const ch of line) {
      units += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.05 : 0.62;
    }
    if (units > maxUnits) maxUnits = units;
  }
  return {
    width: Math.max(24, Math.ceil(maxUnits * fontSize) + 8),
    height: Math.max(fontSize * 1.3, Math.ceil(lines.length * fontSize * 1.35)),
  };
}

function getElementCenter(el: Record<string, unknown>): { cx: number; cy: number; x: number; y: number; w: number; h: number } {
  const x = Number(el.x ?? 0);
  const y = Number(el.y ?? 0);
  const w = Number(el.width ?? 0);
  const h = Number(el.height ?? 0);
  return { cx: x + w / 2, cy: y + h / 2, x, y, w, h };
}

function computeAnchorPoint(
  from: { cx: number; cy: number; x: number; y: number; w: number; h: number },
  to: { cx: number; cy: number }
): [number, number] {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
    return [from.cx, from.cy];
  }
  const halfW = Math.max(1, from.w / 2);
  const halfH = Math.max(1, from.h / 2);
  const scaleX = Math.abs(dx) > 0.001 ? halfW / Math.abs(dx) : Infinity;
  const scaleY = Math.abs(dy) > 0.001 ? halfH / Math.abs(dy) : Infinity;
  const scale = Math.min(scaleX, scaleY);
  const pad = 6;
  const px = from.cx + dx * scale + Math.sign(dx) * (scale === scaleX ? pad : 0);
  const py = from.cy + dy * scale + Math.sign(dy) * (scale === scaleY ? pad : 0);
  return [Math.round(px), Math.round(py)];
}

function addBoundElement(target: Record<string, unknown>, ref: ExcalidrawBoundElement) {
  const existing = Array.isArray(target.boundElements) ? [...(target.boundElements as ExcalidrawBoundElement[])] : [];
  if (!existing.some((b) => b.id === ref.id && b.type === ref.type)) {
    existing.push(ref);
  }
  target.boundElements = existing;
}

export function compileSketchInput(
  inputElements: Array<SketchSkeletonElement | Record<string, unknown>>,
  existingContent?: string | null,
  mode: 'replace' | 'append' = 'replace',
  appStatePatch?: Record<string, unknown>
): {
  content: string;
  elementCount: number;
  summary: SketchSummary;
} {
  const baseScene = mode === 'append' ? parseSketchContent(existingContent) : parseSketchContent(null);
  const existingAlive = baseScene.elements.filter((el) => el.isDeleted !== true);

  let yOffset = 0;
  if (mode === 'append' && existingAlive.length > 0 && inputElements.length > 0) {
    const incomingHasRawCoords = inputElements.every((el) => isNativeExcalidrawElement(el));
    if (!incomingHasRawCoords) {
      const existingMinY = Math.min(...existingAlive.map((el) => Number(el.y ?? 0)));
      const existingMaxY = Math.max(...existingAlive.map((el) => Number(el.y ?? 0) + Number(el.height ?? 0)));
      const incomingMinY = Math.min(...inputElements.map((el) => Number((el as SketchSkeletonElement).y ?? 0)));
      const incomingMaxY = Math.max(
        ...inputElements.map((el) => Number((el as SketchSkeletonElement).y ?? 0) + Number((el as SketchSkeletonElement).height ?? 72))
      );
      const overlapsVertically = incomingMinY < existingMaxY && incomingMaxY > existingMinY;
      if (overlapsVertically) {
        yOffset = Math.round(existingMaxY + 80 - incomingMinY);
      }
    }
  }

  const elementById = new Map<string, Record<string, unknown>>();
  for (const el of existingAlive) {
    if (typeof el.id === 'string') {
      elementById.set(el.id, { ...el });
    }
  }

  const compiledNew: Array<Record<string, unknown>> = [];
  const pendingArrows: Array<{ el: Record<string, unknown>; fromId?: string; toId?: string; label?: string }> = [];

  for (const raw of inputElements) {
    if (isNativeExcalidrawElement(raw)) {
      const cloned = { ...raw };
      if (cloned.isDeleted === undefined) cloned.isDeleted = false;
      compiledNew.push(cloned);
      elementById.set(String(cloned.id), cloned);
      continue;
    }

    const sk = raw as SketchSkeletonElement;
    if (!sk || typeof sk !== 'object' || !sk.type) continue;

    const id = (sk.id && sk.id.trim()) || `el_${randomUUID().slice(0, 8)}`;
    const x = Number.isFinite(sk.x) ? Number(sk.x) : 0;
    const y = (Number.isFinite(sk.y) ? Number(sk.y) : 0) + yOffset;
    const fontSize = Number.isFinite(sk.fontSize) ? Number(sk.fontSize) : 16;

    if (sk.type === 'text') {
      const text = String(sk.text ?? sk.label ?? '').trim();
      const metrics = estimateTextMetrics(text || ' ', fontSize);
      const textEl = makeBaseElement(id, 'text', {
        x,
        y,
        width: Number.isFinite(sk.width) ? Number(sk.width) : metrics.width,
        height: Number.isFinite(sk.height) ? Number(sk.height) : metrics.height,
        strokeColor: sk.strokeColor || '#1e1e1e',
        backgroundColor: 'transparent',
        strokeWidth: 1,
        roughness: 0,
        text,
        originalText: text,
        fontSize,
        fontFamily: 5,
        textAlign: 'left',
        verticalAlign: 'top',
        lineHeight: 1.25,
        baseline: Math.round(fontSize),
        containerId: null,
        autoResize: true,
      });
      compiledNew.push(textEl);
      elementById.set(id, textEl);
      continue;
    }

    if (sk.type === 'arrow' || sk.type === 'line') {
      const rawPoints =
        Array.isArray(sk.points) && sk.points.length >= 2
          ? sk.points.map((pt) => [Number(pt[0] ?? 0), Number(pt[1] ?? 0)] as [number, number])
          : ([
              [0, 0],
              [Number.isFinite(sk.width) ? Number(sk.width) : 120, Number.isFinite(sk.height) ? Number(sk.height) : 0],
            ] as Array<[number, number]>);

      const maxAbsX = Math.max(...rawPoints.map((p) => Math.abs(p[0])));
      const maxAbsY = Math.max(...rawPoints.map((p) => Math.abs(p[1])));
      const arrowEl = makeBaseElement(id, sk.type, {
        x,
        y,
        width: maxAbsX,
        height: maxAbsY,
        strokeColor: sk.strokeColor || '#1e1e1e',
        backgroundColor: 'transparent',
        strokeWidth: sk.strokeWidth ?? 2,
        strokeStyle: sk.strokeStyle || 'solid',
        roughness: sk.roughness ?? 1,
        opacity: sk.opacity ?? 100,
        points: rawPoints,
        lastCommittedPoint: null,
        startBinding: null,
        endBinding: null,
        startArrowhead: null,
        endArrowhead: sk.type === 'arrow' ? 'arrow' : null,
      });
      compiledNew.push(arrowEl);
      elementById.set(id, arrowEl);
      pendingArrows.push({
        el: arrowEl,
        fromId: sk.fromId?.trim(),
        toId: sk.toId?.trim(),
        label: (sk.label ?? sk.text)?.trim(),
      });
      continue;
    }

    // rectangle / ellipse / diamond / frame
    const width = Number.isFinite(sk.width) ? Math.max(40, Number(sk.width)) : 180;
    const height = Number.isFinite(sk.height) ? Math.max(36, Number(sk.height)) : 76;
    const shapeEl = makeBaseElement(id, sk.type === 'frame' ? 'frame' : sk.type, {
      x,
      y,
      width,
      height,
      strokeColor: sk.strokeColor || '#1e1e1e',
      backgroundColor: sk.backgroundColor || 'transparent',
      fillStyle: sk.fillStyle || 'solid',
      strokeWidth: sk.strokeWidth ?? 2,
      strokeStyle: sk.strokeStyle || 'solid',
      roughness: sk.roughness ?? 1,
      opacity: sk.opacity ?? 100,
      ...(sk.type === 'frame' ? { name: sk.label || sk.text || 'Frame' } : {}),
    });

    compiledNew.push(shapeEl);
    elementById.set(id, shapeEl);

    const label = (sk.label ?? sk.text)?.trim();
    if (label && sk.type !== 'frame') {
      const textId = `${id}_label`;
      const metrics = estimateTextMetrics(label, fontSize);
      const textEl = makeBaseElement(textId, 'text', {
        x: Math.round(x + (width - Math.min(width - 16, metrics.width)) / 2),
        y: Math.round(y + (height - metrics.height) / 2),
        width: Math.min(width - 12, metrics.width),
        height: metrics.height,
        strokeColor: sk.strokeColor || '#1e1e1e',
        backgroundColor: 'transparent',
        strokeWidth: 1,
        roughness: 0,
        text: label,
        originalText: label,
        fontSize,
        fontFamily: 5,
        textAlign: 'center',
        verticalAlign: 'middle',
        lineHeight: 1.25,
        baseline: Math.round(fontSize),
        containerId: id,
        autoResize: true,
      });
      addBoundElement(shapeEl, { id: textId, type: 'text' });
      compiledNew.push(textEl);
      elementById.set(textId, textEl);
    }
  }

  // 解析箭头的 fromId / toId 绑定
  for (const item of pendingArrows) {
    const fromEl = item.fromId ? elementById.get(item.fromId) : undefined;
    const toEl = item.toId ? elementById.get(item.toId) : undefined;

    if (fromEl && toEl) {
      const fromB = getElementCenter(fromEl);
      const toB = getElementCenter(toEl);
      const startPt = computeAnchorPoint(fromB, toB);
      const endPt = computeAnchorPoint(toB, fromB);
      const dx = endPt[0] - startPt[0];
      const dy = endPt[1] - startPt[1];
      item.el.x = startPt[0];
      item.el.y = startPt[1];
      item.el.width = Math.abs(dx);
      item.el.height = Math.abs(dy);
      item.el.points = [
        [0, 0],
        [dx, dy],
      ];
      item.el.startBinding = { elementId: String(fromEl.id), focus: 0, gap: 6 } satisfies ExcalidrawElementBinding;
      item.el.endBinding = { elementId: String(toEl.id), focus: 0, gap: 6 } satisfies ExcalidrawElementBinding;
      addBoundElement(fromEl, { id: String(item.el.id), type: 'arrow' });
      addBoundElement(toEl, { id: String(item.el.id), type: 'arrow' });
    } else if (fromEl && !toEl) {
      item.el.startBinding = { elementId: String(fromEl.id), focus: 0, gap: 6 } satisfies ExcalidrawElementBinding;
      addBoundElement(fromEl, { id: String(item.el.id), type: 'arrow' });
    } else if (!fromEl && toEl) {
      item.el.endBinding = { elementId: String(toEl.id), focus: 0, gap: 6 } satisfies ExcalidrawElementBinding;
      addBoundElement(toEl, { id: String(item.el.id), type: 'arrow' });
    }

    if (item.label) {
      const labelId = `${String(item.el.id)}_label`;
      const pts = (item.el.points as Array<[number, number]>) || [
        [0, 0],
        [80, 0],
      ];
      const end = pts[pts.length - 1];
      const metrics = estimateTextMetrics(item.label, 14);
      const lx = Math.round(Number(item.el.x ?? 0) + end[0] / 2 - metrics.width / 2);
      const ly = Math.round(Number(item.el.y ?? 0) + end[1] / 2 - metrics.height / 2);
      const labelEl = makeBaseElement(labelId, 'text', {
        x: lx,
        y: ly,
        width: metrics.width,
        height: metrics.height,
        strokeColor: String(item.el.strokeColor ?? '#1e1e1e'),
        backgroundColor: 'transparent',
        strokeWidth: 1,
        roughness: 0,
        text: item.label,
        originalText: item.label,
        fontSize: 14,
        fontFamily: 5,
        textAlign: 'center',
        verticalAlign: 'middle',
        lineHeight: 1.25,
        baseline: 14,
        containerId: String(item.el.id),
        autoResize: true,
      });
      addBoundElement(item.el, { id: labelId, type: 'text' });
      compiledNew.push(labelEl);
      elementById.set(labelId, labelEl);
    }
  }

  const finalElements =
    mode === 'append'
      ? [
          ...existingAlive.map((el) => elementById.get(String(el.id)) ?? el),
          ...compiledNew,
        ]
      : compiledNew;

  const finalScene: ExcalidrawScenePayload = {
    type: 'excalidraw',
    version: 2,
    source: 'newmind',
    elements: finalElements,
    appState: {
      ...baseScene.appState,
      ...(appStatePatch ?? {}),
    },
    files: baseScene.files,
  };

  const content = JSON.stringify(finalScene);
  return {
    content,
    elementCount: finalElements.length,
    summary: summarizeSketchElements(content),
  };
}
