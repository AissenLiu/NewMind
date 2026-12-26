'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Bot, Check, Clock, X } from 'lucide-react';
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
  reminder_type?: 'popup' | 'robot' | 'none' | null;
  bot_id?: string | null;
  is_reminded?: boolean;
};

type ActiveAlert = {
  id: string;
  taskId: string;
  text: string;
  reminderTime: string;
  kind: 'popup' | 'robot_ok' | 'robot_error';
  detail?: string;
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
        const reminderTimeStr = task.reminder_time || new Date().toISOString();
        const formattedTime = new Date(reminderTimeStr).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });

        if (task.reminder_type === 'robot' && task.bot_id) {
          try {
            const dispatchRes = await fetch('/api/reminders/dispatch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ taskId: task.id }),
            });
            const data = await dispatchRes.json().catch(() => ({}));
            if (dispatchRes.ok && !data.skipped) {
              playChime('reminder');
              setAlerts((prev) => [
                {
                  id: `${task.id}-${Date.now()}`,
                  taskId: task.id,
                  text: task.text,
                  reminderTime: formattedTime,
                  kind: 'robot_ok',
                  detail: data.botName ? `已通过「${data.botName}」推送` : '已推送机器人消息',
                },
                ...prev.slice(0, 4),
              ]);
              notifyTasksChanged();
            } else if (!dispatchRes.ok) {
              playChime('reminder');
              setAlerts((prev) => [
                {
                  id: `${task.id}-${Date.now()}`,
                  taskId: task.id,
                  text: task.text,
                  reminderTime: formattedTime,
                  kind: 'robot_error',
                  detail: data?.error || '机器人推送失败，请检查配置',
                },
                ...prev.slice(0, 4),
              ]);
              await sendDesktopNotification('待办提醒（机器人推送失败）', task.text);
            }
          } catch (err) {
            console.error('Robot reminder dispatch failed:', err);
          }
        } else {
          await fetch(`/api/tasks/${task.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_reminded: true }),
          }).catch(console.error);

          playChime('reminder');
          setAlerts((prev) => [
            {
              id: `${task.id}-${Date.now()}`,
              taskId: task.id,
              text: task.text,
              reminderTime: formattedTime,
              kind: 'popup',
            },
            ...prev.slice(0, 4),
          ]);
          void sendDesktopNotification('待办到期提醒', `${task.text}（计划 ${formattedTime}）`);
          notifyTasksChanged();
        }
      }
      return nextFutureMs;
    } catch {
      // 网络瞬时抖动静默忽略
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
      // 精准定时触发：无待提醒任务时零后台轮询；有待提醒任务时在到期点唤醒（最多 60s 校时一次）
      if (nextFutureMs !== null) {
        const delay = Math.max(1000, Math.min(60_000, nextFutureMs - Date.now() + 200));
        nextTimer = window.setTimeout(() => {
          void scheduleCheck();
        }, delay);
      }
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

    return () => {
      disposed = true;
      window.clearTimeout(initialTimer);
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      window.removeEventListener(TASKS_CHANGED_EVENT, onWake);
      window.removeEventListener('focus', onWake);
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
              <div
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                  alert.kind === 'robot_error'
                    ? 'bg-red-50 text-red-500'
                    : alert.kind === 'robot_ok'
                    ? 'bg-emerald-50 text-emerald-600'
                    : 'bg-blue-50 text-blue-600'
                }`}
              >
                {alert.kind === 'popup' ? (
                  <Bell className="h-3.5 w-3.5" />
                ) : (
                  <Bot className="h-3.5 w-3.5" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                  <span>
                    {alert.kind === 'robot_error'
                      ? '机器人提醒失败'
                      : alert.kind === 'robot_ok'
                      ? '机器人已推送'
                      : '待办提醒'}
                  </span>
                  <span>·</span>
                  <span>{alert.reminderTime}</span>
                </div>
                <p className="mt-0.5 text-[13px] font-semibold text-gray-900 break-words leading-snug">
                  {alert.text}
                </p>
                {alert.detail && (
                  <p
                    className={`mt-1 text-[11px] ${
                      alert.kind === 'robot_error' ? 'text-red-500' : 'text-gray-500'
                    }`}
                  >
                    {alert.detail}
                  </p>
                )}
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
