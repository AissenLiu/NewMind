'use client';

import { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, X } from 'lucide-react';
import AppleCheckbox from '@/components/AppleCheckbox';
import { registerOverlayEscape } from '@/lib/overlay-stack';
import {
  WIDGET_META,
  type SalaryMode,
  type WidgetId,
  type WidgetsConfig,
} from '@/lib/widgets';

type WidgetConfigModalProps = {
  widgetId: WidgetId | null;
  config: WidgetsConfig;
  onClose: () => void;
  onSave: (patch: Partial<WidgetsConfig>) => Promise<void>;
};

function clampNumber(raw: string, min: number, max: number, fallback: number, integer = false): number {
  const n = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(n)) return fallback;
  const val = integer ? Math.trunc(n) : n;
  return Math.max(min, Math.min(max, val));
}

export default function WidgetConfigModal({
  widgetId,
  config,
  onClose,
  onSave,
}: WidgetConfigModalProps) {
  const [salaryDraft, setSalaryDraft] = useState(config.salary);
  const [waterDraft, setWaterDraft] = useState(config.water);
  const [timeDraft, setTimeDraft] = useState(config.timeProgress);
  const [countdownDraft, setCountdownDraft] = useState(config.countdowns);
  const [workdaysInput, setWorkdaysInput] = useState(String(config.salary.workdaysPerMonth));
  const [dailyGoalInput, setDailyGoalInput] = useState(String(config.water.dailyGoal));
  const [cupMlInput, setCupMlInput] = useState(String(config.water.cupMl));
  const [sidebarLimitInput, setSidebarLimitInput] = useState(String(config.countdowns.sidebarLimit));
  const [showAmountText, setShowAmountText] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!widgetId) return;
    return registerOverlayEscape(() => {
      if (!saving) onClose();
    });
  }, [widgetId, saving, onClose]);

  if (!widgetId) return null;

  const meta = WIDGET_META[widgetId];

  const handleSubmit = async () => {
    setSaving(true);
    try {
      if (widgetId === 'salary') {
        const workdaysPerMonth = clampNumber(workdaysInput, 1, 31, 21.75);
        await onSave({ salary: { ...salaryDraft, workdaysPerMonth } });
      } else if (widgetId === 'water') {
        const dailyGoal = clampNumber(dailyGoalInput, 1, 30, 8, true);
        const cupMl = clampNumber(cupMlInput, 50, 2000, 250, true);
        await onSave({ water: { ...waterDraft, dailyGoal, cupMl } });
      } else if (widgetId === 'time_progress') {
        await onSave({ timeProgress: timeDraft });
      } else if (widgetId === 'countdowns') {
        const sidebarLimit = clampNumber(sidebarLimitInput, 1, 10, 4, true);
        await onSave({ countdowns: { ...countdownDraft, sidebarLimit } });
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/28 backdrop-blur-sm p-4 animate-apple-backdrop"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`设置「${meta.title}」`}
        className="apple-sheet animate-apple-sheet w-full max-w-md max-h-[90vh] overflow-y-auto p-5 flex flex-col gap-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              设置「{meta.title}」
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">{meta.subtitle}</p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              if (!saving) onClose();
            }}
            className="p-1 rounded-lg text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)] disabled:opacity-50"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {widgetId === 'salary' && (
          <div className="space-y-4">
            <div>
              <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                计薪方式
              </label>
              <div className="apple-segment w-full grid grid-cols-3">
                {(
                  [
                    { key: 'monthly', label: '月薪' },
                    { key: 'daily', label: '日薪' },
                    { key: 'hourly', label: '时薪' },
                  ] as { key: SalaryMode; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setSalaryDraft((prev) => ({ ...prev, mode: opt.key }))}
                    className={`rounded-[8px] py-1.5 text-[12px] font-medium transition-all ${
                      salaryDraft.mode === opt.key
                        ? 'apple-segment-active'
                        : 'text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-2.5">
              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                  {salaryDraft.mode === 'monthly'
                    ? '月薪'
                    : salaryDraft.mode === 'daily'
                    ? '日薪'
                    : '时薪'}
                </label>
                <div className="relative">
                  <input
                    type={showAmountText ? 'number' : 'password'}
                    min={0}
                    step="any"
                    value={salaryDraft.amount === 0 ? '' : String(salaryDraft.amount)}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setSalaryDraft((prev) => ({
                        ...prev,
                        amount: Number.isFinite(val) && val >= 0 ? val : 0,
                      }));
                    }}
                    placeholder="输入金额"
                    className="apple-input pr-9 tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAmountText((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-gray-400 hover:text-gray-800"
                    title={showAmountText ? '隐藏金额' : '查看金额'}
                  >
                    {showAmountText ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">币种</label>
                <select
                  value={salaryDraft.currencySymbol}
                  onChange={(e) =>
                    setSalaryDraft((prev) => ({ ...prev, currencySymbol: e.target.value }))
                  }
                  className="apple-input"
                >
                  <option value="¥">¥ RMB</option>
                  <option value="$">$ USD</option>
                  <option value="HK$">HK$</option>
                  <option value="€">€ EUR</option>
                </select>
              </div>
            </div>

            {salaryDraft.mode === 'monthly' && (
              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                  每月工作天数
                </label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  step="0.25"
                  value={workdaysInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setWorkdaysInput(raw);
                    const val = Number(raw);
                    if (raw.trim() && Number.isFinite(val) && val > 0) {
                      setSalaryDraft((prev) => ({ ...prev, workdaysPerMonth: val }));
                    }
                  }}
                  onBlur={() => {
                    const clamped = clampNumber(workdaysInput, 1, 31, 21.75);
                    setWorkdaysInput(String(clamped));
                    setSalaryDraft((prev) => ({ ...prev, workdaysPerMonth: clamped }));
                  }}
                  className="apple-input tabular-nums"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                  上班时间
                </label>
                <input
                  type="time"
                  value={salaryDraft.workStart}
                  onChange={(e) =>
                    setSalaryDraft((prev) => ({ ...prev, workStart: e.target.value }))
                  }
                  className="apple-input tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                  下班时间
                </label>
                <input
                  type="time"
                  value={salaryDraft.workEnd}
                  onChange={(e) =>
                    setSalaryDraft((prev) => ({ ...prev, workEnd: e.target.value }))
                  }
                  className="apple-input tabular-nums"
                />
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
              <div
                onClick={() =>
                  setSalaryDraft((prev) => ({ ...prev, hasLunchBreak: !prev.hasLunchBreak }))
                }
                className="flex items-center gap-2 text-[12.5px] font-medium text-gray-700 cursor-pointer select-none"
              >
                <AppleCheckbox
                  checked={salaryDraft.hasLunchBreak}
                  onChange={(checked) =>
                    setSalaryDraft((prev) => ({ ...prev, hasLunchBreak: checked }))
                  }
                  size="sm"
                  stopPropagation
                  ariaLabel="扣除午休时间"
                />
                <span>扣除午休时间</span>
              </div>

              {salaryDraft.hasLunchBreak && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-gray-400 mb-1">午休开始</label>
                    <input
                      type="time"
                      value={salaryDraft.lunchStart}
                      onChange={(e) =>
                        setSalaryDraft((prev) => ({ ...prev, lunchStart: e.target.value }))
                      }
                      className="apple-input !bg-[var(--surface-elevated)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-gray-400 mb-1">午休结束</label>
                    <input
                      type="time"
                      value={salaryDraft.lunchEnd}
                      onChange={(e) =>
                        setSalaryDraft((prev) => ({ ...prev, lunchEnd: e.target.value }))
                      }
                      className="apple-input !bg-[var(--surface-elevated)] tabular-nums"
                    />
                  </div>
                </div>
              )}
            </div>

            <div
              onClick={() =>
                setSalaryDraft((prev) => ({ ...prev, respectHolidays: !prev.respectHolidays }))
              }
              className="flex items-center gap-2 text-[12.5px] text-gray-700 cursor-pointer select-none"
            >
              <AppleCheckbox
                checked={salaryDraft.respectHolidays}
                onChange={(checked) =>
                  setSalaryDraft((prev) => ({ ...prev, respectHolidays: checked }))
                }
                size="sm"
                stopPropagation
                ariaLabel="自动识别周末与法定节假日"
              />
              <span>自动识别周末与法定节假日</span>
            </div>
          </div>
        )}

        {widgetId === 'water' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                  每日目标（杯）
                </label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={dailyGoalInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDailyGoalInput(raw);
                    const n = Math.trunc(Number(raw));
                    if (raw.trim() && Number.isFinite(n) && n >= 1) {
                      setWaterDraft((prev) => ({ ...prev, dailyGoal: Math.min(30, n) }));
                    }
                  }}
                  onBlur={() => {
                    const clamped = clampNumber(dailyGoalInput, 1, 30, 8, true);
                    setDailyGoalInput(String(clamped));
                    setWaterDraft((prev) => ({ ...prev, dailyGoal: clamped }));
                  }}
                  className="apple-input tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                  单杯容量（ml）
                </label>
                <input
                  type="number"
                  min={50}
                  max={2000}
                  step={50}
                  value={cupMlInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setCupMlInput(raw);
                    const n = Math.trunc(Number(raw));
                    if (raw.trim() && Number.isFinite(n) && n >= 1) {
                      setWaterDraft((prev) => ({ ...prev, cupMl: Math.min(2000, n) }));
                    }
                  }}
                  onBlur={() => {
                    const clamped = clampNumber(cupMlInput, 50, 2000, 250, true);
                    setCupMlInput(String(clamped));
                    setWaterDraft((prev) => ({ ...prev, cupMl: clamped }));
                  }}
                  className="apple-input tabular-nums"
                />
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-[12px] text-gray-500 tabular-nums">
              每日饮水总目标：{clampNumber(dailyGoalInput, 1, 30, waterDraft.dailyGoal, true) * clampNumber(cupMlInput, 50, 2000, waterDraft.cupMl, true)} ml
            </div>
          </div>
        )}

        {widgetId === 'time_progress' && (
          <div className="space-y-2.5">
            <label className="block text-[12px] font-medium text-gray-500 mb-1">
              选择要显示的进度
            </label>
            {(
              [
                { key: 'showYear', label: '今年进度' },
                { key: 'showMonth', label: '本月进度' },
                { key: 'showWeek', label: '本周进度' },
                { key: 'showDay', label: '今日进度' },
              ] as const
            ).map((opt) => (
              <div
                key={opt.key}
                onClick={() =>
                  setTimeDraft((prev) => ({ ...prev, [opt.key]: !prev[opt.key] }))
                }
                className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-[13px] text-gray-700 cursor-pointer select-none"
              >
                <AppleCheckbox
                  checked={timeDraft[opt.key]}
                  onChange={(checked) =>
                    setTimeDraft((prev) => ({ ...prev, [opt.key]: checked }))
                  }
                  size="sm"
                  stopPropagation
                  ariaLabel={opt.label}
                />
                <span>{opt.label}</span>
              </div>
            ))}
          </div>
        )}

        {widgetId === 'countdowns' && (
          <div className="space-y-3">
            <div>
              <label className="block text-[12px] font-medium text-gray-500 mb-1.5">
                首页右侧栏最多显示条数
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={sidebarLimitInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  setSidebarLimitInput(raw);
                  const n = Math.trunc(Number(raw));
                  if (raw.trim() && Number.isFinite(n) && n >= 1) {
                    setCountdownDraft((prev) => ({ ...prev, sidebarLimit: Math.min(10, n) }));
                  }
                }}
                onBlur={() => {
                  const clamped = clampNumber(sidebarLimitInput, 1, 10, 4, true);
                  setSidebarLimitInput(String(clamped));
                  setCountdownDraft((prev) => ({ ...prev, sidebarLimit: clamped }));
                }}
                className="apple-input tabular-nums"
              />
            </div>
            <p className="text-[11.5px] text-gray-400">
              可在顶部切换到「倒计时管理」添加或编辑倒计时。
            </p>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="apple-btn-secondary px-3.5 py-1.5 text-[12.5px]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSubmit()}
            className="apple-btn-primary px-4 py-1.5 text-[12.5px]"
          >
            <Check className="w-3.5 h-3.5" />
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
