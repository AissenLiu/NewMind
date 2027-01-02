'use client';

import { useEffect, useState } from 'react';
import { Check, Cpu, Loader2, Play, Settings } from 'lucide-react';
import type { EngineRuntimeStatus } from '@/lib/weknora/types';
import { openSettingsModal } from '@/components/settings/SettingsModal';

export interface KbEngineStatusPanelProps {
  engineStatus: EngineRuntimeStatus | null;
  startingEngine: boolean;
  onStartEngine: () => void;
}

const STARTUP_STAGES = [
  { id: 1, label: '检查本地引擎环境', thresholdSec: 0 },
  { id: 2, label: '唤醒本地知识库与检索引擎', thresholdSec: 2 },
  { id: 3, label: '加载知识库列表与索引状态', thresholdSec: 8 },
] as const;

export default function KbEngineStatusPanel({
  engineStatus,
  startingEngine,
  onStartEngine,
}: KbEngineStatusPanelProps) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!startingEngine) {
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => {
      window.clearInterval(timer);
      setElapsedSec(0);
    };
  }, [startingEngine]);

  const activeStage = startingEngine
    ? elapsedSec >= 8
      ? 3
      : elapsedSec >= 2
      ? 2
      : 1
    : 0;

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="apple-card max-w-lg w-full space-y-4 p-7 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-700">
          {startingEngine ? (
            <Loader2 className="h-6 w-6 animate-spin text-gray-800" />
          ) : (
            <Cpu className="h-6 w-6" />
          )}
        </div>

        <h2 className="text-[16px] font-semibold text-gray-900">
          {startingEngine
            ? '正在启动本地知识库引擎...'
            : engineStatus?.mode === 'external'
            ? '尚未连接到外部知识库服务'
            : engineStatus?.binaryFound
            ? '本地知识库服务休眠中'
            : '知识库服务暂不可用'}
        </h2>

        <p className="text-[12.5px] leading-6 text-gray-500">
          {startingEngine
            ? '首次冷启动或闲置休眠唤醒可能需要 10–40 秒初始化索引服务，期间可先切去待办或笔记，引擎会在后台自动就绪。'
            : engineStatus?.mode === 'external'
            ? '请前往「设置 → AI 模型」检查外部知识库服务地址与密钥，或切回本地服务模式。'
            : engineStatus?.binaryFound
            ? '本地知识库在长时间不使用时会自动休眠以节省内存，点击下方按钮即可快速唤醒。'
            : '当前未检测到内置知识库组件，请重新安装应用，或前往「设置 → AI 模型」连接外部知识库服务。'}
        </p>

        {startingEngine && (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/70 p-3.5 text-left space-y-2">
            <div className="flex items-center justify-between text-[11.5px] text-gray-500">
              <span>启动进度</span>
              <span className="font-mono">已用 {elapsedSec}s</span>
            </div>
            <div className="space-y-1.5">
              {STARTUP_STAGES.map((stage) => {
                const done = activeStage > stage.id;
                const current = activeStage === stage.id;
                return (
                  <div
                    key={stage.id}
                    className={`flex items-center gap-2 text-[12px] ${
                      done
                        ? 'text-emerald-600'
                        : current
                        ? 'font-medium text-gray-900'
                        : 'text-gray-400'
                    }`}
                  >
                    {done ? (
                      <Check className="h-3.5 w-3.5 shrink-0" />
                    ) : current ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-current opacity-40" />
                    )}
                    <span>{stage.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {engineStatus?.lastError && !startingEngine && (
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2 text-left text-[12px] text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
            上次启动提示：{engineStatus.lastError}
          </div>
        )}

        <div className="flex items-center justify-center gap-2.5 pt-1">
          {engineStatus?.binaryFound && (
            <button
              type="button"
              disabled={startingEngine}
              onClick={onStartEngine}
              className="apple-btn-primary px-4 py-2 text-[12.5px] cursor-pointer disabled:opacity-60"
            >
              {startingEngine ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {startingEngine ? '唤醒中...' : '唤醒知识库服务'}
            </button>
          )}
          <button
            type="button"
            onClick={() => openSettingsModal('models')}
            className="apple-btn-secondary px-4 py-2 text-[12.5px] cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5" />
            前往 AI 模型设置
          </button>
        </div>
      </div>
    </div>
  );
}
