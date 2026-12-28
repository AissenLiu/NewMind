'use client';

import { useEffect, useState } from 'react';

type Precision = 'minute' | 'second';

export function useNow(precision: Precision = 'minute') {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const clearScheduled = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    const syncNow = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        clearScheduled();
        return;
      }
      setNow(new Date());
      const interval = precision === 'second' ? 1000 : 60000;
      const nextDelay = interval - (Date.now() % interval) + 50;
      timeoutId = setTimeout(syncNow, nextDelay);
    };

    const handleVisibilityChange = () => {
      clearScheduled();
      if (!document.hidden) {
        syncNow();
      }
    };

    const handleFocus = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      clearScheduled();
      syncNow();
    };

    syncNow();
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearScheduled();
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [precision]);

  return now;
}
