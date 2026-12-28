'use client';

import { memo, useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Solar, Lunar, HolidayUtil } from 'lunar-typescript';
import { useNow } from '@/hooks/useNow';
import { useResizablePane } from '@/hooks/useResizablePane';
import RightSidebarWidgets from '@/components/RightSidebarWidgets';

const RIGHT_SIDEBAR_WIDTH_KEY = 'newmind-right-sidebar-width';
const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const EMPTY_DATE_SET = new Set<string>();

type CalendarCellData = {
  date: number;
  month: 'prev' | 'current' | 'next';
  fullDate: Date;
  dateString: string;
  lunarText: string;
  lunarColor: string;
  holidayBadge: '班' | '休' | null;
  holidayIsWork: boolean;
};

function RightSidebarInner({
  selectedDate,
  onSelectDate,
  highlightedDates,
  modeLabel,
}: {
  selectedDate?: Date | null;
  onSelectDate?: (d: Date | null) => void;
  /** 实时同步有任务的日期集合（Date.prototype.toDateString()） */
  highlightedDates?: Set<string>;
  /** 当处于「已完成」按完成日查看模式时，提示当前日历筛选语义 */
  modeLabel?: string;
}) {
  const now = useNow();
  const { width, isResizing, handlePointerDown, resetWidth } = useResizablePane({
    storageKey: RIGHT_SIDEBAR_WIDTH_KEY,
    defaultWidth: 288,
    minWidth: 256,
    maxWidth: 440,
    direction: 'left',
  });
  const [manualCalendarDate, setManualCalendarDate] = useState<Date | null>(null);

  const todayYear = now.getFullYear();
  const todayMonth = now.getMonth();
  const todayDateString = now.toDateString();

  const viewYear = manualCalendarDate ? manualCalendarDate.getFullYear() : todayYear;
  const viewMonth = manualCalendarDate ? manualCalendarDate.getMonth() : todayMonth;

  const datesWithDots = highlightedDates ?? EMPTY_DATE_SET;
  const selectedDateString = selectedDate ? selectedDate.toDateString() : null;

  const calendarCells = useMemo<CalendarCellData[]>(() => {
    const jsFirstDay = new Date(viewYear, viewMonth, 1).getDay();
    const firstDay = jsFirstDay === 0 ? 6 : jsFirstDay - 1;

    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const daysInPrevMonth = new Date(viewYear, viewMonth, 0).getDate();

    const rawCells: { date: number; month: 'prev' | 'current' | 'next'; fullDate: Date }[] = [];

    for (let i = firstDay - 1; i >= 0; i--) {
      const d = daysInPrevMonth - i;
      rawCells.push({ date: d, month: 'prev', fullDate: new Date(viewYear, viewMonth - 1, d) });
    }
    for (let i = 1; i <= daysInMonth; i++) {
      rawCells.push({ date: i, month: 'current', fullDate: new Date(viewYear, viewMonth, i) });
    }
    let next = 1;
    while (rawCells.length < 42) {
      rawCells.push({
        date: next++,
        month: 'next',
        fullDate: new Date(viewYear, viewMonth + 1, next - 1),
      });
    }

    return rawCells.map((cell) => {
      const isCurrentMonth = cell.month === 'current';
      const solar = Solar.fromYmd(
        cell.fullDate.getFullYear(),
        cell.fullDate.getMonth() + 1,
        cell.fullDate.getDate()
      );
      const lunar = Lunar.fromSolar(solar);
      const holiday = HolidayUtil.getHoliday(solar.getYear(), solar.getMonth(), solar.getDay());

      let lunarText = lunar.getDayInChinese();
      let lunarColor = isCurrentMonth ? 'text-gray-400' : 'text-gray-300/60';

      const jieQi = lunar.getJieQi();
      const festivals = [...solar.getFestivals(), ...lunar.getFestivals()];
      const mainFestival = festivals[0];

      if (mainFestival) {
        lunarText = mainFestival.length > 3 ? mainFestival.substring(0, 3) : mainFestival;
        lunarColor = isCurrentMonth ? 'text-[var(--apple-blue)]' : 'text-[var(--apple-blue)]/45';
      } else if (jieQi) {
        lunarText = jieQi;
        lunarColor = isCurrentMonth ? 'text-[var(--apple-green)]' : 'text-[var(--apple-green)]/45';
      } else if (lunar.getDay() === 1) {
        lunarText = lunar.getMonthInChinese() + '月';
      }

      return {
        ...cell,
        dateString: cell.fullDate.toDateString(),
        lunarText,
        lunarColor,
        holidayBadge: holiday ? (holiday.isWork() ? '班' : '休') : null,
        holidayIsWork: Boolean(holiday?.isWork()),
      };
    });
  }, [viewYear, viewMonth]);

  const prevMonth = () => setManualCalendarDate(new Date(viewYear, viewMonth - 1, 1));
  const nextMonth = () => setManualCalendarDate(new Date(viewYear, viewMonth + 1, 1));

  const monthLabel = `${viewYear}年${viewMonth + 1}月`;

  return (
    <div style={{ width }} className="relative shrink-0 h-full flex">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整右侧栏宽度"
        title="拖拽调整宽度，双击恢复默认"
        onPointerDown={handlePointerDown}
        onDoubleClick={resetWidth}
        className="group/resize absolute left-0 top-0 bottom-0 w-[6px] -translate-x-1/2 z-20 cursor-col-resize flex items-center justify-center"
      >
        <span
          className={`h-full w-[2px] rounded-full transition-colors ${
            isResizing
              ? 'bg-gray-400/80'
              : 'bg-transparent group-hover/resize:bg-gray-300/80'
          }`}
        />
      </div>

      <aside className="flex-1 min-w-0 border-l border-[var(--border-hairline)] bg-[var(--surface-inspector)] flex flex-col h-full p-4 overflow-y-auto">
      {/* 月历 Header */}
      <div className="flex items-center justify-between mb-3 px-0.5">
        <div>
          <h2 className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900 tabular-nums">
            {monthLabel}
          </h2>
          {modeLabel && (
            <p className="text-[11px] text-[var(--apple-green)] mt-0.5">{modeLabel}</p>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={prevMonth}
            className="flex h-7 w-7 items-center justify-center text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)] rounded-[var(--radius-sm)] transition-colors cursor-pointer"
            aria-label="上个月"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setManualCalendarDate(null);
              onSelectDate?.(null);
            }}
            className="h-7 px-2 text-[12px] font-medium text-gray-500 hover:text-gray-900 hover:bg-[var(--surface-subtle)] rounded-[var(--radius-sm)] transition-colors cursor-pointer"
          >
            今天
          </button>
          <button
            type="button"
            onClick={nextMonth}
            className="flex h-7 w-7 items-center justify-center text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)] rounded-[var(--radius-sm)] transition-colors cursor-pointer"
            aria-label="下个月"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 清晰无缩放模糊的月历网格 */}
      <div className="grid grid-cols-7 gap-y-1 gap-x-0.5 text-center">
        {WEEKDAY_LABELS.map((day) => (
          <div key={day} className="text-[11px] text-gray-400 font-medium pb-1.5">
            {day}
          </div>
        ))}
        {calendarCells.map((cell, i) => {
          const isToday = cell.dateString === todayDateString;
          const isCurrentMonth = cell.month === 'current';
          const hasTask = datesWithDots.has(cell.dateString) && isCurrentMonth;
          const isSelected = selectedDateString === cell.dateString;

          return (
            <button
              type="button"
              key={i}
              onClick={() => {
                if (!onSelectDate) return;
                if (!isCurrentMonth) {
                  setManualCalendarDate(
                    new Date(cell.fullDate.getFullYear(), cell.fullDate.getMonth(), 1)
                  );
                  onSelectDate(cell.fullDate);
                } else {
                  onSelectDate(isSelected ? null : cell.fullDate);
                }
              }}
              className={`flex flex-col items-center justify-start h-12 w-full relative pt-1 rounded-[var(--radius-md)] transition-all cursor-pointer ${
                isCurrentMonth
                  ? 'hover:bg-[var(--surface-elevated)]'
                  : 'opacity-70 hover:bg-[var(--surface-elevated)]/60'
              } ${
                isSelected
                  ? 'bg-[var(--surface-elevated)] ring-1 ring-[var(--border-control)] shadow-[var(--shadow-card)]'
                  : ''
              }`}
            >
              <span
                className={`flex items-center justify-center w-6 h-6 rounded-full text-[12px] tabular-nums leading-none ${
                  isToday
                    ? 'bg-gray-900 text-white font-semibold'
                    : isSelected
                    ? 'text-gray-900 font-semibold'
                    : isCurrentMonth
                    ? 'text-gray-800 font-medium'
                    : 'text-gray-300'
                }`}
              >
                {cell.date}
              </span>

              <span className={`text-[10.5px] mt-0.5 leading-none truncate max-w-full px-0.5 ${cell.lunarColor}`}>
                {cell.lunarText}
              </span>

              {cell.holidayBadge && isCurrentMonth && (
                <span
                  className={`absolute top-0.5 right-0.5 text-[10px] font-medium leading-none ${
                    cell.holidayIsWork ? 'text-gray-400' : 'text-[var(--apple-red)]'
                  }`}
                >
                  {cell.holidayBadge}
                </span>
              )}

              {hasTask && (
                <span
                  className={`absolute bottom-[3px] w-1 h-1 rounded-full ${
                    modeLabel
                      ? 'bg-[var(--apple-green)]'
                      : isToday
                      ? 'bg-gray-900'
                      : 'bg-gray-400'
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      <RightSidebarWidgets />
    </aside>
    </div>
  );
}

const RightSidebar = memo(RightSidebarInner);
export default RightSidebar;
