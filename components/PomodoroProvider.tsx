'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { TimerReset, X } from 'lucide-react';
import {
  DEFAULT_POMODORO_SETTINGS,
  getNextSessionTypeAfterCompletion,
  getSessionLabel,
  getSessionMinutes,
  normalizePomodoroSettings,
  type PomodoroSessionRecord,
  type PomodoroSessionType,
  type PomodoroSettings,
  type PomodoroTimerStatus,
} from '@/lib/pomodoro';
import { playChime, sendDesktopNotification } from '@/lib/notifications';
import FocusOverlay, { type FocusedTaskInfo } from '@/components/FocusOverlay';

type PomodoroStatusValue = {
  settings: PomodoroSettings;
  isLoading: boolean;
  isSavingSettings: boolean;
  currentType: PomodoroSessionType;
  timerStatus: PomodoroTimerStatus;
  completedWorkCount: number;
  recentSessions: PomodoroSessionRecord[];
  error: string;
  focusedTask: FocusedTaskInfo | null;
  isFocusOverlayOpen: boolean;
  activeDurationMinutes: number;
};

type PomodoroActionsValue = {
  startOrResume: () => void;
  pause: () => void;
  resetCurrentStage: () => void;
  switchStage: (type: PomodoroSessionType) => void;
  saveSettings: (next: Omit<PomodoroSettings, 'id'>) => Promise<boolean>;
  startFocusForTask: (task: FocusedTaskInfo, minutes?: number) => void;
  openFocusOverlay: () => void;
  closeFocusOverlay: () => void;
  setFocusDuration: (minutes: number) => void;
  stopFocus: () => void;
};

type PomodoroContextValue = PomodoroStatusValue &
  PomodoroActionsValue & {
    remainingSeconds: number;
  };

const PomodoroStatusContext = createContext<PomodoroStatusValue | null>(null);
const PomodoroActionsContext = createContext<PomodoroActionsValue | null>(null);
const PomodoroTickContext = createContext<number | null>(null);

export function PomodoroProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<PomodoroSettings>(DEFAULT_POMODORO_SETTINGS);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  const [currentType, setCurrentType] = useState<PomodoroSessionType>('work');
  const [timerStatus, setTimerStatus] = useState<PomodoroTimerStatus>('idle');
  const [activeDurationMinutes, setActiveDurationMinutes] = useState(
    DEFAULT_POMODORO_SETTINGS.work_minutes
  );
  const [remainingSeconds, setRemainingSeconds] = useState(
    DEFAULT_POMODORO_SETTINGS.work_minutes * 60
  );
  const [completedWorkCount, setCompletedWorkCount] = useState(0);
  const [recentSessions, setRecentSessions] = useState<PomodoroSessionRecord[]>([]);
  const [error, setError] = useState('');
  const [completionBanner, setCompletionBanner] = useState<string | null>(null);

  const [focusedTask, setFocusedTask] = useState<FocusedTaskInfo | null>(null);
  const [isFocusOverlayOpen, setIsFocusOverlayOpen] = useState(false);

  const timerStatusRef = useRef<PomodoroTimerStatus>('idle');
  const currentTypeRef = useRef<PomodoroSessionType>('work');
  const settingsRef = useRef<PomodoroSettings>(DEFAULT_POMODORO_SETTINGS);
  const activeDurationRef = useRef<number>(DEFAULT_POMODORO_SETTINGS.work_minutes);
  const remainingSecondsRef = useRef<number>(DEFAULT_POMODORO_SETTINGS.work_minutes * 60);
  const completedWorkCountRef = useRef(0);
  const focusedTaskRef = useRef<FocusedTaskInfo | null>(null);
  const targetEndAtRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<string | null>(null);
  const plannedMinutesRef = useRef<number | null>(null);
  const completeLockRef = useRef(false);

  useEffect(() => {
    timerStatusRef.current = timerStatus;
  }, [timerStatus]);

  useEffect(() => {
    currentTypeRef.current = currentType;
  }, [currentType]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    activeDurationRef.current = activeDurationMinutes;
  }, [activeDurationMinutes]);

  useEffect(() => {
    remainingSecondsRef.current = remainingSeconds;
  }, [remainingSeconds]);

  useEffect(() => {
    completedWorkCountRef.current = completedWorkCount;
  }, [completedWorkCount]);

  useEffect(() => {
    focusedTaskRef.current = focusedTask;
  }, [focusedTask]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [settingsRes, sessionsRes] = await Promise.all([
          fetch('/api/pomodoro/settings'),
          fetch('/api/pomodoro/sessions?limit=12'),
        ]);
        const settingsData = normalizePomodoroSettings(await settingsRes.json());
        const sessionsData = (await sessionsRes.json()) as PomodoroSessionRecord[];
        if (!active) return;

        setSettings(settingsData);
        settingsRef.current = settingsData;
        const safeSessions = Array.isArray(sessionsData) ? sessionsData : [];
        setRecentSessions(safeSessions);

        const workCompleted = safeSessions.filter(
          (item) => item.session_type === 'work' && item.status === 'completed'
        ).length;
        setCompletedWorkCount(workCompleted);
        completedWorkCountRef.current = workCompleted;

        if (timerStatusRef.current === 'idle') {
          setActiveDurationMinutes(settingsData.work_minutes);
          activeDurationRef.current = settingsData.work_minutes;
          const secs = settingsData.work_minutes * 60;
          remainingSecondsRef.current = secs;
          setRemainingSeconds(secs);
        }
      } catch (e) {
        console.error(e);
        if (active) setError('专注数据加载失败，请稍后重试');
      } finally {
        if (active) setIsLoading(false);
      }
    };
    const timerId = window.setTimeout(() => {
      void load();
    }, 350);
    return () => {
      active = false;
      window.clearTimeout(timerId);
    };
  }, []);

  const resetCurrentStage = useCallback(() => {
    targetEndAtRef.current = null;
    sessionStartedAtRef.current = null;
    plannedMinutesRef.current = null;
    completeLockRef.current = false;
    setTimerStatus('idle');
    const mins =
      currentTypeRef.current === 'work'
        ? activeDurationRef.current
        : getSessionMinutes(currentTypeRef.current, settingsRef.current);
    const secs = mins * 60;
    remainingSecondsRef.current = secs;
    setRemainingSeconds(secs);
  }, []);

  const switchStage = useCallback((type: PomodoroSessionType) => {
    currentTypeRef.current = type;
    setCurrentType(type);
    targetEndAtRef.current = null;
    sessionStartedAtRef.current = null;
    plannedMinutesRef.current = null;
    completeLockRef.current = false;
    setTimerStatus('idle');
    const mins =
      type === 'work' ? activeDurationRef.current : getSessionMinutes(type, settingsRef.current);
    const secs = mins * 60;
    remainingSecondsRef.current = secs;
    setRemainingSeconds(secs);
  }, []);

  const completeCurrentStage = useCallback(async () => {
    if (completeLockRef.current) return;
    completeLockRef.current = true;

    const endedAt = new Date().toISOString();
    const type = currentTypeRef.current;
    const plannedMinutes =
      plannedMinutesRef.current ??
      (type === 'work' ? activeDurationRef.current : getSessionMinutes(type, settingsRef.current));
    const startedAt =
      sessionStartedAtRef.current ??
      new Date(Date.now() - plannedMinutes * 60 * 1000).toISOString();

    const payload = {
      session_type: type,
      planned_minutes: plannedMinutes,
      started_at: startedAt,
      ended_at: endedAt,
      status: 'completed',
    };

    try {
      const res = await fetch('/api/pomodoro/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const savedSession = (await res.json()) as PomodoroSessionRecord;
      if (savedSession && savedSession.id) {
        setRecentSessions((prev) => [savedSession, ...prev].slice(0, 12));
      }
    } catch (e) {
      console.error(e);
    }

    let nextWorkCount = completedWorkCountRef.current;
    if (type === 'work') {
      nextWorkCount += 1;
      completedWorkCountRef.current = nextWorkCount;
      setCompletedWorkCount(nextWorkCount);
    }

    const nextType = getNextSessionTypeAfterCompletion(
      type,
      nextWorkCount,
      settingsRef.current.long_break_interval
    );

    const taskSuffix = focusedTaskRef.current ? ` · 「${focusedTaskRef.current.text}」` : '';
    const message =
      type === 'work'
        ? `专注完成${taskSuffix}，休息一下吧`
        : `${getSessionLabel(type)}结束，准备开始下一轮专注`;

    playChime('pomodoro');
    setCompletionBanner(message);
    void sendDesktopNotification('专注完成', message);

    currentTypeRef.current = nextType;
    setCurrentType(nextType);
    setTimerStatus('idle');
    const nextSecs =
      (nextType === 'work'
        ? activeDurationRef.current
        : getSessionMinutes(nextType, settingsRef.current)) * 60;
    remainingSecondsRef.current = nextSecs;
    setRemainingSeconds(nextSecs);
    targetEndAtRef.current = null;
    sessionStartedAtRef.current = null;
    plannedMinutesRef.current = null;
    completeLockRef.current = false;
  }, []);

  useEffect(() => {
    if (!completionBanner) return;
    const t = window.setTimeout(() => setCompletionBanner(null), 8000);
    return () => window.clearTimeout(t);
  }, [completionBanner]);

  useEffect(() => {
    if (timerStatus !== 'running') return;

    const tick = () => {
      if (targetEndAtRef.current === null) return;
      const diff = targetEndAtRef.current - Date.now();
      const nextSeconds = Math.ceil(diff / 1000);

      if (nextSeconds <= 0) {
        remainingSecondsRef.current = 0;
        setRemainingSeconds(0);
        targetEndAtRef.current = null;
        setTimerStatus('idle');
        void completeCurrentStage();
        return;
      }

      if (remainingSecondsRef.current !== nextSeconds) {
        remainingSecondsRef.current = nextSeconds;
        setRemainingSeconds(nextSeconds);
      }
    };

    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [timerStatus, completeCurrentStage]);

  const startOrResume = useCallback(() => {
    if (timerStatusRef.current === 'running') return;
    let seconds = remainingSecondsRef.current;
    if (timerStatusRef.current === 'idle') {
      if (seconds <= 0) {
        const mins =
          currentTypeRef.current === 'work'
            ? activeDurationRef.current
            : getSessionMinutes(currentTypeRef.current, settingsRef.current);
        seconds = mins * 60;
        remainingSecondsRef.current = seconds;
        setRemainingSeconds(seconds);
      }
      sessionStartedAtRef.current = new Date().toISOString();
      plannedMinutesRef.current = Math.max(1, Math.ceil(seconds / 60));
    }

    targetEndAtRef.current = Date.now() + Math.max(1, seconds) * 1000;
    setTimerStatus('running');
  }, []);

  const pause = useCallback(() => {
    if (timerStatusRef.current !== 'running') return;
    if (targetEndAtRef.current !== null) {
      const diff = targetEndAtRef.current - Date.now();
      const clamped = Math.max(0, Math.ceil(diff / 1000));
      remainingSecondsRef.current = clamped;
      setRemainingSeconds(clamped);
    }
    targetEndAtRef.current = null;
    setTimerStatus('paused');
  }, []);

  const startFocusForTask = useCallback((task: FocusedTaskInfo, minutes?: number) => {
    const isSameTaskRunning =
      focusedTaskRef.current?.id === task.id && timerStatusRef.current !== 'idle';

    setFocusedTask(task);
    focusedTaskRef.current = task;
    setIsFocusOverlayOpen(true);

    if (isSameTaskRunning && !minutes) {
      return;
    }

    const duration = minutes ?? activeDurationRef.current;
    setActiveDurationMinutes(duration);
    activeDurationRef.current = duration;
    currentTypeRef.current = 'work';
    setCurrentType('work');

    const seconds = duration * 60;
    remainingSecondsRef.current = seconds;
    setRemainingSeconds(seconds);
    sessionStartedAtRef.current = new Date().toISOString();
    plannedMinutesRef.current = duration;
    completeLockRef.current = false;
    targetEndAtRef.current = Date.now() + seconds * 1000;
    setTimerStatus('running');
  }, []);

  const openFocusOverlay = useCallback(() => {
    setIsFocusOverlayOpen(true);
  }, []);

  const closeFocusOverlay = useCallback(() => {
    setIsFocusOverlayOpen(false);
  }, []);

  const setFocusDuration = useCallback((minutes: number) => {
    const safe = Math.max(1, Math.min(180, Math.trunc(minutes)));
    setActiveDurationMinutes(safe);
    activeDurationRef.current = safe;
    currentTypeRef.current = 'work';
    setCurrentType('work');
    const seconds = safe * 60;
    remainingSecondsRef.current = seconds;
    setRemainingSeconds(seconds);
    if (timerStatusRef.current === 'running') {
      sessionStartedAtRef.current = new Date().toISOString();
      plannedMinutesRef.current = safe;
      targetEndAtRef.current = Date.now() + seconds * 1000;
    } else {
      targetEndAtRef.current = null;
    }
  }, []);

  const stopFocus = useCallback(() => {
    targetEndAtRef.current = null;
    sessionStartedAtRef.current = null;
    plannedMinutesRef.current = null;
    completeLockRef.current = false;
    setTimerStatus('idle');
    currentTypeRef.current = 'work';
    setCurrentType('work');
    const secs = activeDurationRef.current * 60;
    remainingSecondsRef.current = secs;
    setRemainingSeconds(secs);
    setFocusedTask(null);
    focusedTaskRef.current = null;
    setIsFocusOverlayOpen(false);
  }, []);

  const saveSettings = useCallback(async (next: Omit<PomodoroSettings, 'id'>) => {
    setIsSavingSettings(true);
    setError('');
    const normalized = normalizePomodoroSettings({
      ...next,
      id: 1,
    });

    try {
      const res = await fetch('/api/pomodoro/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized),
      });
      const data = normalizePomodoroSettings(await res.json());
      setSettings(data);
      settingsRef.current = data;
      if (timerStatusRef.current === 'idle') {
        setActiveDurationMinutes(data.work_minutes);
        activeDurationRef.current = data.work_minutes;
        const secs = getSessionMinutes(currentTypeRef.current, data) * 60;
        remainingSecondsRef.current = secs;
        setRemainingSeconds(secs);
      }
      return true;
    } catch (e) {
      console.error(e);
      setError('保存设置失败，请稍后重试');
      return false;
    } finally {
      setIsSavingSettings(false);
    }
  }, []);

  const actionsValue = useMemo<PomodoroActionsValue>(
    () => ({
      startOrResume,
      pause,
      resetCurrentStage,
      switchStage,
      saveSettings,
      startFocusForTask,
      openFocusOverlay,
      closeFocusOverlay,
      setFocusDuration,
      stopFocus,
    }),
    [
      startOrResume,
      pause,
      resetCurrentStage,
      switchStage,
      saveSettings,
      startFocusForTask,
      openFocusOverlay,
      closeFocusOverlay,
      setFocusDuration,
      stopFocus,
    ]
  );

  const statusValue = useMemo<PomodoroStatusValue>(
    () => ({
      settings,
      isLoading,
      isSavingSettings,
      currentType,
      timerStatus,
      completedWorkCount,
      recentSessions,
      error,
      focusedTask,
      isFocusOverlayOpen,
      activeDurationMinutes,
    }),
    [
      settings,
      isLoading,
      isSavingSettings,
      currentType,
      timerStatus,
      completedWorkCount,
      recentSessions,
      error,
      focusedTask,
      isFocusOverlayOpen,
      activeDurationMinutes,
    ]
  );

  return (
    <PomodoroActionsContext.Provider value={actionsValue}>
      <PomodoroStatusContext.Provider value={statusValue}>
        <PomodoroTickContext.Provider value={remainingSeconds}>
          {children}

          <FocusOverlay
            open={isFocusOverlayOpen}
            task={focusedTask}
            currentType={currentType}
            timerStatus={timerStatus}
            remainingSeconds={remainingSeconds}
            activeDurationMinutes={activeDurationMinutes}
            settings={settings}
            onStartOrResume={startOrResume}
            onPause={pause}
            onReset={resetCurrentStage}
            onSelectDuration={setFocusDuration}
            onMinimize={closeFocusOverlay}
            onStop={stopFocus}
          />

          {completionBanner && (
            <div className="fixed bottom-5 right-5 z-[80] flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/95 backdrop-blur-md px-4 py-3 shadow-lg">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <TimerReset className="h-4 w-4" />
              </div>
              <div className="text-[13px] font-medium text-gray-800">{completionBanner}</div>
              <button
                onClick={() => setCompletionBanner(null)}
                className="p-1 rounded-md text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)]"
                aria-label="关闭提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </PomodoroTickContext.Provider>
      </PomodoroStatusContext.Provider>
    </PomodoroActionsContext.Provider>
  );
}

export function usePomodoroActions(): PomodoroActionsValue {
  const ctx = useContext(PomodoroActionsContext);
  if (!ctx) {
    throw new Error('usePomodoroActions must be used within PomodoroProvider');
  }
  return ctx;
}

export function usePomodoroStatus(): PomodoroStatusValue {
  const ctx = useContext(PomodoroStatusContext);
  if (!ctx) {
    throw new Error('usePomodoroStatus must be used within PomodoroProvider');
  }
  return ctx;
}

export function usePomodoroTick(): number {
  const ctx = useContext(PomodoroTickContext);
  if (ctx === null) {
    throw new Error('usePomodoroTick must be used within PomodoroProvider');
  }
  return ctx;
}

export function usePomodoro(): PomodoroContextValue {
  const status = usePomodoroStatus();
  const actions = usePomodoroActions();
  const remainingSeconds = usePomodoroTick();
  return useMemo(
    () => ({
      ...status,
      ...actions,
      remainingSeconds,
    }),
    [status, actions, remainingSeconds]
  );
}
