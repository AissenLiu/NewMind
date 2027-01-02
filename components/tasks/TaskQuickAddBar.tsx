'use client';

import { memo, type ChangeEvent, type KeyboardEvent, type RefObject } from 'react';
import { CalendarDays, Plus, Sparkles } from 'lucide-react';
import { formatShortMonthDay } from '@/lib/taskTypes';

export interface TaskQuickAddBarProps {
  isScrolled: boolean;
  inputContainerRef: RefObject<HTMLDivElement | null>;
  newTaskInputRef: RefObject<HTMLInputElement | null>;
  newTaskText: string;
  onInputChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onInputKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
  onOpenAiExtract: () => void;
  showDatePicker: boolean;
  onToggleDatePicker: () => void;
  onCloseDatePicker: () => void;
  followTodayForNewTask: boolean;
  selectedDateInput: string;
  selectedTaskDateLabel: string;
  todayDateInput: string;
  now: Date;
  onNewTaskDateChange: (value: string) => void;
}

const TaskQuickAddBar = memo(function TaskQuickAddBar({
  isScrolled,
  inputContainerRef,
  newTaskInputRef,
  newTaskText,
  onInputChange,
  onInputKeyDown,
  onOpenAiExtract,
  showDatePicker,
  onToggleDatePicker,
  onCloseDatePicker,
  followTodayForNewTask,
  selectedDateInput,
  selectedTaskDateLabel,
  todayDateInput,
  now,
  onNewTaskDateChange,
}: TaskQuickAddBarProps) {
  return (
    <div
      className={`sticky top-0 z-20 pt-6 pb-4 -mx-3 px-3 transition-all ${
        isScrolled
          ? 'bg-[var(--surface-canvas)]/88 backdrop-blur-xl border-b border-[var(--border-hairline)]'
          : 'bg-[var(--surface-canvas)]'
      }`}
      ref={inputContainerRef}
    >
      <div
        className={`flex items-center gap-2.5 h-11 bg-[var(--surface-subtle)] border border-transparent hover:border-[var(--border-hairline)] px-4 focus-within:bg-[var(--surface-elevated)] focus-within:border-[var(--border-control)] focus-within:shadow-[var(--ring-focus)] transition-all rounded-[var(--radius-lg)] ${
          isScrolled ? 'shadow-[var(--shadow-card)]' : ''
        }`}
      >
        <Plus className="w-4 h-4 text-gray-400 shrink-0" />
        <input
          ref={newTaskInputRef}
          type="text"
          placeholder="需要做些什么？按回车添加"
          className="flex-1 min-w-0 text-[14px] bg-transparent focus:outline-none placeholder:text-gray-400 text-gray-900"
          value={newTaskText}
          onChange={onInputChange}
          onKeyDown={onInputKeyDown}
        />

        <div className="w-px h-4 bg-[var(--border-hairline)] shrink-0" />

        <button
          type="button"
          onClick={onOpenAiExtract}
          className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-elevated)] hover:text-[var(--apple-orange)] active:scale-95 transition-all shrink-0 cursor-pointer"
          title="AI 提取待办"
          aria-label="AI 提取待办"
        >
          <Sparkles className="w-4 h-4" />
        </button>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleDatePicker();
            }}
            className={`relative flex items-center gap-1.5 h-7 px-2.5 rounded-[var(--radius-sm)] text-[12px] font-medium border transition-all active:scale-95 cursor-pointer ${
              showDatePicker
                ? 'border-[var(--border-control)] bg-[var(--surface-elevated)] text-gray-900 shadow-2xs'
                : followTodayForNewTask
                ? 'border-transparent text-gray-500 hover:bg-[var(--surface-elevated)] hover:text-gray-900'
                : 'border-transparent bg-[var(--apple-green-soft)] text-[var(--apple-green)]'
            }`}
            title={`新增到 ${selectedTaskDateLabel}`}
            aria-label="选择新增待办日期"
          >
            <CalendarDays className="w-3.5 h-3.5" />
            <span className="hidden sm:inline tabular-nums">
              {followTodayForNewTask
                ? '今天'
                : formatShortMonthDay(selectedTaskDateLabel, now)}
            </span>
          </button>

          {showDatePicker && (
            <div
              className="apple-popover animate-apple-pop absolute right-0 top-full z-30 mt-2 w-60 p-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-2 text-[13px] font-semibold text-gray-900">选择新增日期</div>
              <input
                type="date"
                value={selectedDateInput}
                onChange={(e) => onNewTaskDateChange(e.target.value)}
                className="apple-input h-8 py-0 text-[13px]"
                aria-label="新增待办日期"
              />
              <div className="mt-2 text-[12px] text-gray-400">
                将添加到：{selectedTaskDateLabel}
              </div>
              <div className="mt-3 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => onNewTaskDateChange(todayDateInput)}
                  className="text-[12px] font-medium text-[var(--apple-green)] hover:opacity-80 cursor-pointer"
                >
                  回到今天
                </button>
                <button
                  type="button"
                  onClick={onCloseDatePicker}
                  className="text-[12px] text-gray-400 hover:text-gray-700 cursor-pointer"
                >
                  关闭
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

export default TaskQuickAddBar;
