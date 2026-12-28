'use client';

import { useEffect, useState } from 'react';
import { Check, Minimize2, Pause, Play, RotateCcw, X } from 'lucide-react';
import { formatTimerSeconds, getSessionLabel, getSessionMinutes } from '@/lib/pomodoro';
import { isMacDesktop, notifyTasksChanged, playChime } from '@/lib/notifications';
import { getOverlayDepth, registerOverlayEscape } from '@/lib/overlay-stack';
import type { PomodoroSessionType, PomodoroSettings, PomodoroTimerStatus } from '@/lib/pomodoro';

export type FocusedTaskInfo = {
  id: string;
  text: string;
};

type FocusOverlayProps = {
  open: boolean;
  task: FocusedTaskInfo | null;
  currentType: PomodoroSessionType;
  timerStatus: PomodoroTimerStatus;
  remainingSeconds: number;
  activeDurationMinutes: number;
  settings: PomodoroSettings;
  onStartOrResume: () => void;
  onPause: () => void;
  onReset: () => void;
  onSelectDuration: (minutes: number) => void;
  onMinimize: () => void;
  onStop: () => void;
};

const QUICK_DURATIONS = [15, 25, 45, 60];

export default function FocusOverlay({
  open,
  task,
  currentType,
  timerStatus,
  remainingSeconds,
  activeDurationMinutes,
  settings,
  onStartOrResume,
  onPause,
  onReset,
  onSelectDuration,
  onMinimize,
  onStop,
}: FocusOverlayProps) {
  const [completing, setCompleting] = useState(false);
  const [isMac, setIsMac] = useState(false);

  useEffect(() => {
    setIsMac(isMacDesktop());
  }, []);

  useEffect(() => {
    if (!open) return;
    const unregister = registerOverlayEscape(() => {
      onMinimize();
    });
    const myDepth = getOverlayDepth();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (getOverlayDepth() > myDepth) return;
      if (
        e.code === 'Space' &&
        !(
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLButtonElement
        )
      ) {
        e.preventDefault();
        if (timerStatus === 'running') onPause();
        else onStartOrResume();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unregister();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, timerStatus, onMinimize, onPause, onStartOrResume]);

  if (!open) return null;

  const totalSeconds =
    currentType === 'work'
      ? Math.max(60, activeDurationMinutes * 60)
      : Math.max(60, getSessionMinutes(currentType, settings) * 60);
  const progress = Math.min(1, Math.max(0, (totalSeconds - remainingSeconds) / totalSeconds));

  const radius = 128;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);

  const handleCompleteTask = async () => {
    if (!task || completing) return;
    try {
      setCompleting(true);
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          completed: true,
          completed_at: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      playChime('pomodoro');
      notifyTasksChanged();
      onStop();
    } catch (err) {
      console.error(err);
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="专注模式"
      className="fixed inset-0 z-[75] flex flex-col bg-[var(--surface-canvas)]/96 backdrop-blur-2xl animate-apple-backdrop select-none"
    >
      {/* 极简顶栏 */}
      <header
        data-tauri-drag-region
        className={`flex h-[52px] shrink-0 items-center justify-between pr-6 ${
          isMac ? 'pl-20' : 'pl-6'
        }`}
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-1 text-[12px] font-medium text-gray-500">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              timerStatus === 'running'
                ? 'bg-[var(--apple-green)] animate-pulse'
                : timerStatus === 'paused'
                ? 'bg-[var(--apple-orange)]'
                : 'bg-gray-400'
            }`}
          />
          <span>{currentType === 'work' ? '专注模式' : getSessionLabel(currentType)}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onMinimize}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-sm)] px-3 text-[13px] font-medium text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors cursor-pointer"
            title="收起并继续计时 (Esc)"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>收起</span>
          </button>
          <button
            type="button"
            onClick={onStop}
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors cursor-pointer"
            title="结束专注"
            aria-label="结束专注"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 居中沉浸画布 */}
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-4 pb-8">
        <div className="my-auto flex flex-col items-center">
        {/* 进度环 + 倒计时 */}
        <div className="relative flex h-[min(288px,40vh)] w-[min(288px,40vh)] min-h-[200px] min-w-[200px] items-center justify-center">
          <svg className="h-full w-full -rotate-90" viewBox="0 0 288 288">
            <circle
              cx="144"
              cy="144"
              r={radius}
              fill="none"
              stroke="var(--border-hairline)"
              strokeWidth="3"
            />
            <circle
              cx="144"
              cy="144"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className="text-gray-900 transition-all duration-500 ease-out"
            />
          </svg>

          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6">
            <div className="text-[clamp(42px,8vh,60px)] font-light leading-none tracking-[-0.04em] text-gray-900 tabular-nums">
              {formatTimerSeconds(remainingSeconds)}
            </div>
            <div className="mt-3 text-[12px] text-gray-400">
              {timerStatus === 'running'
                ? '保持当下，不被打扰'
                : timerStatus === 'paused'
                ? '已暂停'
                : '准备就绪'}
            </div>
          </div>
        </div>

        {/* 当前专注任务 */}
        <div className="mt-6 max-w-lg text-center">
          <p className="text-[12px] font-medium text-gray-400">正在专注</p>
          <h2 className="mt-1.5 text-[22px] font-semibold tracking-[-0.022em] text-gray-900 leading-snug break-words">
            {task?.text || '自由专注'}
          </h2>
        </div>

        {/* 快捷时长切换 */}
        {currentType === 'work' && (
          <div className="apple-segment mt-5">
            {QUICK_DURATIONS.map((mins) => {
              const active = activeDurationMinutes === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  onClick={() => onSelectDuration(mins)}
                  className={`rounded-[var(--radius-sm)] px-3 py-1 text-[12px] font-medium tabular-nums transition-all cursor-pointer ${
                    active
                      ? 'apple-segment-active'
                      : 'text-gray-500 hover:text-gray-900'
                  }`}
                >
                  {mins} 分钟
                </button>
              );
            })}
          </div>
        )}

        {/* 主控制区 */}
        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            onClick={onReset}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-elevated)] text-gray-500 hover:text-gray-900 hover:border-[var(--border-control)] active:scale-95 transition-all"
            title="重置倒计时"
            aria-label="重置倒计时"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={timerStatus === 'running' ? onPause : onStartOrResume}
            className="apple-btn-primary h-12 min-w-[144px] !rounded-full px-7 text-[14px] font-medium shadow-md"
          >
            {timerStatus === 'running' ? (
              <>
                <Pause className="h-4 w-4" />
                暂停
              </>
            ) : (
              <>
                <Play className="h-4 w-4" />
                {timerStatus === 'paused' ? '继续专注' : '开始专注'}
              </>
            )}
          </button>

          {task && (
            <button
              type="button"
              disabled={completing}
              onClick={() => void handleCompleteTask()}
              className="inline-flex h-11 items-center gap-1.5 rounded-full border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-4 text-[12.5px] font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 active:scale-95 transition-all"
              title="标记已完成并退出专注"
            >
              <Check className="h-4 w-4" />
              <span>完成待办</span>
            </button>
          )}
        </div>
        </div>
      </div>

      {/* 极淡快捷键提示 */}
      <footer className="pb-5 shrink-0 text-center text-[11px] text-gray-400/80">
        空格 暂停 / 继续 · Esc 收起
      </footer>
    </div>
  );
}
