'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Clock3,
  Droplets,
  Eye,
  EyeOff,
  GripHorizontal,
  Plus,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { useNow } from '@/hooks/useNow';
import { useWidgetsConfig } from '@/hooks/useWidgetsConfig';
import {
  calculateSalaryStats,
  calculateTimeProgress,
  formatLocalYmd,
  type WidgetId,
} from '@/lib/widgets';
import CountdownCalendarList from '@/components/CountdownCalendarList';

type DropTarget = {
  id: WidgetId;
  position: 'before' | 'after';
};

export default function RightSidebarWidgets() {
  const now = useNow('second');
  const { config, updateConfig } = useWidgetsConfig();
  const [draggingId, setDraggingId] = useState<WidgetId | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const salaryStats = calculateSalaryStats(config.salary, now);
  const timeProgressItems = calculateTimeProgress(config.timeProgress, now);

  const todayYmd = formatLocalYmd(now);
  const waterCount = config.water.dateYmd === todayYmd ? config.water.count : 0;
  const waterPercent = Math.min(100, Math.round((waterCount / Math.max(1, config.water.dailyGoal)) * 100));

  const toggleSalaryMask = () => {
    void updateConfig({ salary: { masked: !config.salary.masked } });
  };

  const addWaterCup = () => {
    void updateConfig({
      water: {
        dateYmd: todayYmd,
        count: Math.min(99, waterCount + 1),
      },
    });
  };

  const canReorder = config.pinnedOrder.length > 1;

  const handleDragStart = (e: React.DragEvent, id: WidgetId) => {
    if (!canReorder) return;
    setDraggingId(id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `widget:${id}`);
  };

  const handleDragOver = (e: React.DragEvent, targetId: WidgetId) => {
    if (!draggingId || draggingId === targetId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (dropTarget?.id !== targetId || dropTarget.position !== position) {
      setDropTarget({ id: targetId, position });
    }
  };

  const handleDrop = (e: React.DragEvent, targetId: WidgetId) => {
    if (!draggingId || draggingId === targetId) {
      setDraggingId(null);
      setDropTarget(null);
      return;
    }
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';

    const withoutDragged = config.pinnedOrder.filter((item) => item !== draggingId);
    const targetIdx = withoutDragged.indexOf(targetId);
    if (targetIdx !== -1) {
      const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
      withoutDragged.splice(insertIdx, 0, draggingId);
      const changed = withoutDragged.some((item, idx) => item !== config.pinnedOrder[idx]);
      if (changed) {
        void updateConfig({ pinnedOrder: withoutDragged });
      }
    }

    setDraggingId(null);
    setDropTarget(null);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDropTarget(null);
  };

  const renderWidgetContent = (id: WidgetId) => {
    if (id === 'salary') {
      const displayMoney = config.salary.masked
        ? `${config.salary.currencySymbol} ••••`
        : `${config.salary.currencySymbol} ${salaryStats.earnedToday.toLocaleString('zh-CN', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`;

      return (
        <div className="apple-card p-3.5">
          <div className="flex items-center justify-between gap-2">
            <Link
              href="/widgets"
              draggable={false}
              className="flex items-center gap-1.5 text-[12px] font-medium text-gray-500 hover:text-gray-900 transition-colors"
            >
              <Wallet className="w-3.5 h-3.5 text-[var(--apple-green)]" />
              <span>今日已赚</span>
              {salaryStats.status === 'working' && (
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--apple-green)] animate-pulse" />
              )}
            </Link>
            <button
              type="button"
              onClick={toggleSalaryMask}
              className="p-1 rounded-[var(--radius-xs)] text-gray-400 hover:text-gray-800 hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer"
              title={config.salary.masked ? '显示金额' : '隐藏金额'}
              aria-label={config.salary.masked ? '显示金额' : '隐藏金额'}
            >
              {config.salary.masked ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-[20px] font-semibold tracking-[-0.022em] tabular-nums text-gray-900">
              {displayMoney}
            </span>
            <span className="text-[11px] font-medium tabular-nums text-gray-400">
              {salaryStats.progressPercent.toFixed(0)}%
            </span>
          </div>

          <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
            <div
              className="h-full rounded-full bg-gray-900 transition-all duration-500"
              style={{ width: `${salaryStats.progressPercent}%` }}
            />
          </div>

          <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-gray-400">
            <span className="truncate tabular-nums">{salaryStats.subLabel}</span>
          </div>
        </div>
      );
    }

    if (id === 'water') {
      const r = 14;
      const circumference = 2 * Math.PI * r;
      const dashOffset = circumference * (1 - waterPercent / 100);

      return (
        <div className="apple-card p-3.5">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
                <svg className="h-9 w-9 -rotate-90" viewBox="0 0 36 36">
                  <circle
                    cx="18"
                    cy="18"
                    r={r}
                    fill="none"
                    stroke="var(--surface-subtle)"
                    strokeWidth="3.5"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r={r}
                    fill="none"
                    stroke="var(--apple-blue)"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                    className="transition-all duration-300"
                  />
                </svg>
                <Droplets className="absolute h-3.5 w-3.5 text-[var(--apple-blue)]" />
              </div>

              <Link href="/widgets" draggable={false} className="min-w-0">
                <div className="text-[13px] font-semibold text-gray-900 leading-tight">
                  每日喝水
                </div>
                <div className="text-[12px] text-gray-400 tabular-nums mt-0.5">
                  {waterCount}/{config.water.dailyGoal} 杯 · {waterCount * config.water.cupMl} ml
                </div>
              </Link>
            </div>

            <button
              type="button"
              onClick={addWaterCup}
              className="apple-btn-primary h-7 px-2.5 text-[12px] shrink-0 cursor-pointer"
              title="喝了一杯水"
            >
              <Plus className="w-3 h-3" />1 杯
            </button>
          </div>
        </div>
      );
    }

    if (id === 'time_progress') {
      return (
        <Link
          href="/widgets"
          draggable={false}
          className="apple-card block p-3.5 hover:border-[var(--border-control)]"
        >
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-gray-500 mb-2.5">
            <Clock3 className="w-3.5 h-3.5 text-gray-400" />
            <span>时间进度</span>
          </div>
          {timeProgressItems.length === 0 ? (
            <div className="text-[12px] text-gray-400">未选择显示项</div>
          ) : (
            <div className="space-y-2.5">
              {timeProgressItems.map((item) => (
                <div key={item.key}>
                  <div className="flex items-center justify-between text-[12px] mb-1">
                    <span className="font-medium text-gray-700">{item.label}</span>
                    <span className="text-[11px] text-gray-400 tabular-nums">
                      {item.percent.toFixed(1)}% · {item.detail}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gray-900 transition-all duration-500"
                      style={{ width: `${item.percent}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Link>
      );
    }

    if (id === 'countdowns') {
      return (
        <CountdownCalendarList
          limit={config.countdowns.sidebarLimit}
          embedded
        />
      );
    }

    return null;
  };

  return (
    <section className="mt-5 pt-4 border-t border-[var(--border-hairline)]">
      <div className="mb-2.5 flex items-center justify-between px-0.5">
        <span className="text-[12px] font-semibold text-gray-500">小组件</span>
        <Link
          href="/widgets"
          className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-400 hover:text-gray-900 transition-colors"
        >
          <SlidersHorizontal className="w-3 h-3" />
          管理
        </Link>
      </div>

      {config.pinnedOrder.length === 0 ? (
        <Link
          href="/widgets"
          className="block rounded-xl border border-dashed border-[var(--border-control)] px-3 py-4 text-center text-[12px] text-gray-400 hover:text-gray-700 hover:border-gray-400 transition-colors"
        >
          暂无固定小组件，点击前往添加
        </Link>
      ) : (
        <div className="space-y-2.5">
          {config.pinnedOrder.map((id) => {
            const isDragging = draggingId === id;
            const showBefore = dropTarget?.id === id && dropTarget.position === 'before';
            const showAfter = dropTarget?.id === id && dropTarget.position === 'after';

            return (
              <div
                key={id}
                draggable={canReorder}
                onDragStart={(e) => handleDragStart(e, id)}
                onDragOver={(e) => handleDragOver(e, id)}
                onDrop={(e) => handleDrop(e, id)}
                onDragEnd={handleDragEnd}
                className={`group/widget relative transition-all ${
                  canReorder ? 'cursor-grab active:cursor-grabbing' : ''
                } ${isDragging ? 'opacity-40 scale-[0.98]' : ''}`}
              >
                {showBefore && (
                  <div className="pointer-events-none absolute -top-[6px] left-1 right-1 h-[2px] rounded-full bg-gray-900 z-10" />
                )}

                {canReorder && (
                  <div
                    className="pointer-events-none absolute top-0.5 left-1/2 -translate-x-1/2 z-10 flex items-center justify-center rounded-full px-1.5 text-gray-300 opacity-0 group-hover/widget:opacity-100 transition-opacity"
                    aria-hidden="true"
                  >
                    <GripHorizontal className="w-3.5 h-3.5" />
                  </div>
                )}

                {renderWidgetContent(id)}

                {showAfter && (
                  <div className="pointer-events-none absolute -bottom-[6px] left-1 right-1 h-[2px] rounded-full bg-gray-900 z-10" />
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
