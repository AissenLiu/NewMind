'use client';

import { useEffect } from 'react';

const LAST_PULSE_KEY = 'newmind-brain-last-pulse-ms';
const LAST_TIDY_KEY = 'newmind-brain-last-tidy-ms';

/**
 * 轻量化后台保活心跳：
 * 1. 当 Pro 激活且用户开启「后台定时入库」时，每 30 分钟静默执行一次四源增量入库（待办/笔记/知识库/会话）。
 * 2. 当用户同时开启「定期自动去重整理」时，每 24 小时执行一次可撤销的湖区去重整理。
 */
export default function BrainPulseRunner() {
  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      try {
        const res = await fetch('/api/brain/overview');
        if (!res.ok) return;
        const ov = await res.json();
        if (!ov?.proActive) return;

        const now = Date.now();

        if (ov?.settings?.auto_distill_enabled) {
          const intervalMs = 30 * 60 * 1000;
          const lastMs = Number(localStorage.getItem(LAST_PULSE_KEY) || 0);
          if (now - lastMs >= intervalMs) {
            localStorage.setItem(LAST_PULSE_KEY, String(now));
            await fetch('/api/brain/ingest', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ source: 'all' }),
            });
          }
        }

        if (ov?.settings?.dream_enabled) {
          const tidyIntervalMs = 24 * 60 * 60 * 1000;
          const lastTidyMs = Number(localStorage.getItem(LAST_TIDY_KEY) || 0);
          if (now - lastTidyMs >= tidyIntervalMs) {
            localStorage.setItem(LAST_TIDY_KEY, String(now));
            await fetch('/api/brain/dream', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'run' }),
            });
          }
        }
      } catch {
        // Silent background pulse
      }
    };

    const initialTimer = window.setTimeout(tick, 15_000);
    const interval = window.setInterval(tick, 10 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, []);

  return null;
}
