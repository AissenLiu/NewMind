'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Check, Clock, X } from 'lucide-react';
import {
  notifyTasksChanged,
  playChime,
  sendDesktopNotification,
  TASKS_CHANGED_EVENT,
} from '@/lib/notifications';

type TaskLike = {
  id: string;
  text: string;
  completed: boolean;
  reminder_time?: string | null;
  reminder_type?: 'popup' | 'none' | null;
  is_reminded?: boolean;
};

type ActiveAlert = {
  id: string;
  taskId: string;
  text: string;
  reminderTime: string;
};

export default function ReminderCenter() {
  const [alerts, setAlerts] = useState<ActiveAlert[]>([]);
  const processingRef = useRef<Set<string>>(new Set());

  const dismissAlert = useCallback((id: string) => {
    setAlerts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const checkDueReminders = useCallback(async () => {
    try {
      const res = await fetch('/api/reminders/due', { cache: 'no-store' });
      if (!res.ok) return null;
      const payload = (await res.json()) as { reminders?: TaskLike[] };
      const pending = Array.isArray(payload?.reminders) ? payload.reminders : [];

      const nowMs = Date.now();
      const dueTasks: TaskLike[] = [];
      let nextFutureMs: number | null = null;

      for (const task of pending) {
        if (
          task.completed ||
          task.is_reminded ||
          !task.reminder_time ||
          !task.reminder_type ||
          task.reminder_type === 'none'
        ) {
          continue;
        }
        const dueMs = new Date(task.reminder_time).getTime();
        if (Number.isNaN(dueMs)) continue;
        if (dueMs > nowMs) {
          if (nextFutureMs === null || dueMs < nextFutureMs) {
            nextFutureMs = dueMs;
          }
          continue;
        }
        const key = `${task.id}:${task.reminder_time}`;
        if (processingRef.current.has(key)) continue;
        processingRef.current.add(key);
        dueTasks.push(task);
      }

      for (const task of dueTasks) {
        const key = `${task.id}:${task.reminder_time}`;
        const reminderTimeStr = task.reminder_time || new Date().toISOString();
        const formattedTime = new Date(reminderTimeStr).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });

        try {
          const putRes = await fetch(`/api/tasks/${task.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_reminded: true }),
          });
          if (!putRes.ok) {
            processingRef.current.delete(key);
            continue;
          }
        } catch (err) {
          console.error(err);
          processingRef.current.delete(key);
          continue;
        }

        // 防止长驻页面 processingRef 无限增长
        if (processingRef.current.size > 200) {
          const iter = processingRef.current.values();
          for (let i = 0; i < 50; i++) {
            const oldest = iter.next().value;
            if (oldest) processingRef.current.delete(oldest);
          }
        }

        playChime('reminder');
        setAlerts((prev) => [
          {
            id: `${task.id}-${Date.now()}`,
            taskId: task.id,
            text: task.text,
            reminderTime: formattedTime,
          },
          ...prev.slice(0, 4),
        ]);
        void sendDesktopNotification('待办提醒', `${task.text} · ${formattedTime}`);
        notifyTasksChanged();
      }
      return nextFutureMs;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let nextTimer: number | null = null;
    let disposed = false;

    const scheduleCheck = async () => {
      if (disposed) return;
      if (nextTimer !== null) {
        window.clearTimeout(nextTimer);
        nextTimer = null;
      }
      const nextFutureMs = await checkDueReminders();
      if (disposed) return;
      const delay =
        nextFutureMs !== null
          ? Math.max(1000, Math.min(60_000, nextFutureMs - Date.now() + 200))
          : 60_000;
      nextTimer = window.setTimeout(() => {
        void scheduleCheck();
      }, delay);
    };

    const initialTimer = window.setTimeout(() => {
      void scheduleCheck();
    }, 300);

    const onWake = () => {
      if (!document.hidden) {
        void scheduleCheck();
      }
    };
    window.addEventListener(TASKS_CHANGED_EVENT, onWake);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      disposed = true;
      window.clearTimeout(initialTimer);
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      window.removeEventListener(TASKS_CHANGED_EVENT, onWake);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [checkDueReminders]);

  const handleMarkComplete = async (alert: ActiveAlert) => {
    dismissAlert(alert.id);
    try {
      await fetch(`/api/tasks/${alert.taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: true }),
      });
      notifyTasksChanged();
    } catch (err) {
      console.error(err);
    }
  };

  const handleSnooze = async (alert: ActiveAlert, minutes = 10) => {
    dismissAlert(alert.id);
    const nextIso = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    try {
      await fetch(`/api/tasks/${alert.taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reminder_time: nextIso,
          reminder_type: 'popup',
          is_reminded: false,
        }),
      });
      notifyTasksChanged();
    } catch (err) {
      console.error(err);
    }
  };

  if (alerts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-[60] flex flex-col gap-2.5 w-80 max-w-[calc(100vw-2rem)] pointer-events-none">
      {alerts.map((alert) => (
        <div
          key={alert.id}
          className="pointer-events-auto apple-popover animate-apple-pop !rounded-2xl p-3.5"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                <Bell className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                  <span>待办提醒</span>
                  <span>·</span>
                  <span>{alert.reminderTime}</span>
                </div>
                <p className="mt-0.5 text-[13px] font-semibold text-gray-900 break-words leading-snug">
                  {alert.text}
                </p>
              </div>
            </div>
            <button
              onClick={() => dismissAlert(alert.id)}
              className="p-1 rounded-md text-gray-400 hover:text-gray-900 hover:bg-gray-100 transition-colors shrink-0"
              aria-label="关闭提醒"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-3 flex items-center justify-end gap-1.5">
            <button
              onClick={() => void handleSnooze(alert, 10)}
              className="apple-btn-secondary px-2.5 py-1 text-[11px]"
            >
              <Clock className="h-3 w-3" />
              10分钟后
            </button>
            <button
              onClick={() => void handleMarkComplete(alert)}
              className="apple-btn-primary px-2.5 py-1 text-[11px]"
            >
              <Check className="h-3 w-3" />
              标记完成
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
