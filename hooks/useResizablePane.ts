'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type UseResizablePaneOptions = {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  /** 'right' 表示向右拖拽变宽（左侧栏）；'left' 表示向左拖拽变宽（右侧栏） */
  direction: 'left' | 'right';
};

export function useResizablePane({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  direction,
}: UseResizablePaneOptions) {
  const [width, setWidth] = useState(defaultWidth);
  const [isResizing, setIsResizing] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(defaultWidth);
  const latestWidthRef = useRef(defaultWidth);

  const clamp = useCallback(
    (value: number) => {
      const viewportCap =
        typeof window !== 'undefined' && window.innerWidth > 0
          ? Math.max(minWidth, Math.floor(window.innerWidth * 0.42))
          : maxWidth;
      const effectiveMax = Math.min(maxWidth, viewportCap);
      return Math.round(Math.min(effectiveMax, Math.max(minWidth, value)));
    },
    [maxWidth, minWidth]
  );

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = Number(raw);
          if (Number.isFinite(parsed)) {
            const next = clamp(parsed);
            latestWidthRef.current = next;
            setWidth(next);
          }
        }
      } catch {
        // ignore storage errors
      }
    });
    const onResize = () => {
      setWidth((prev) => {
        const clamped = clamp(prev);
        latestWidthRef.current = clamped;
        return clamped === prev ? prev : clamped;
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [storageKey, clamp]);

  useEffect(() => {
    if (!isResizing) return;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    let rafId: number | null = null;

    const onPointerMove = (e: PointerEvent) => {
      const delta =
        direction === 'right'
          ? e.clientX - startXRef.current
          : startXRef.current - e.clientX;
      const next = clamp(startWidthRef.current + delta);
      latestWidthRef.current = next;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          setWidth(latestWidthRef.current);
        });
      }
    };

    const onPointerUp = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setWidth(latestWidthRef.current);
      setIsResizing(false);
      try {
        localStorage.setItem(storageKey, String(latestWidthRef.current));
      } catch {
        // ignore storage errors
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [isResizing, direction, clamp, storageKey]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      startXRef.current = e.clientX;
      startWidthRef.current = width;
      latestWidthRef.current = width;
      setIsResizing(true);
    },
    [width]
  );

  const resetWidth = useCallback(() => {
    latestWidthRef.current = defaultWidth;
    setWidth(defaultWidth);
    try {
      localStorage.setItem(storageKey, String(defaultWidth));
    } catch {
      // ignore storage errors
    }
  }, [defaultWidth, storageKey]);

  return {
    width,
    isResizing,
    handlePointerDown,
    resetWidth,
  };
}
