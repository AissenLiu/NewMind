'use client';

import { useEffect } from 'react';

const HIDE_DELAY_MS = 850;
const SCROLLING_CLASS = 'is-scrolling';

/**
 * 全局监听任意可滚动容器的 scroll 事件（捕获阶段）：
 * 滑动时为该容器添加 is-scrolling 类以显示滚动条，停止滑动后自动隐藏。
 */
export default function ScrollbarAutoHide() {
  useEffect(() => {
    const deadlines = new Map<Element, number>();
    let sweepTimer: number | null = null;

    const ensureSweeper = () => {
      if (sweepTimer !== null) return;
      sweepTimer = window.setInterval(() => {
        const now = Date.now();
        for (const [el, expireAt] of deadlines.entries()) {
          if (now >= expireAt || !el.isConnected) {
            el.classList.remove(SCROLLING_CLASS);
            deadlines.delete(el);
          }
        }
        if (deadlines.size === 0 && sweepTimer !== null) {
          window.clearInterval(sweepTimer);
          sweepTimer = null;
        }
      }, 250);
    };

    const handleScroll = (event: Event) => {
      const target =
        event.target === document ? document.documentElement : event.target;
      if (!(target instanceof Element)) return;

      if (!target.classList.contains(SCROLLING_CLASS)) {
        target.classList.add(SCROLLING_CLASS);
      }

      deadlines.set(target, Date.now() + HIDE_DELAY_MS);
      ensureSweeper();
    };

    document.addEventListener('scroll', handleScroll, {
      capture: true,
      passive: true,
    });

    return () => {
      document.removeEventListener('scroll', handleScroll, true);
      if (sweepTimer !== null) {
        window.clearInterval(sweepTimer);
        sweepTimer = null;
      }
      deadlines.forEach((_expireAt, el) => {
        el.classList.remove(SCROLLING_CLASS);
      });
      deadlines.clear();
    };
  }, []);

  return null;
}
