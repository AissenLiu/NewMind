'use client';

import { useEffect, useState } from 'react';
import { X, Check } from 'lucide-react';
import { toLocalInputDateTime } from '@/lib/countdowns';
import { registerOverlayEscape } from '@/lib/overlay-stack';

export type ReminderType = 'popup' | 'none';

export interface TaskReminderData {
  reminder_time?: string | null;
  reminder_type?: ReminderType | null;
}

interface ReminderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (data: TaskReminderData) => void;
  initialData?: TaskReminderData;
}

function getOffsetLocalDateTime(minutes: number) {
  const target = new Date(Date.now() + minutes * 60 * 1000);
  return toLocalInputDateTime(target.toISOString());
}

export default function ReminderModal({ isOpen, onClose, onSave, initialData }: ReminderModalProps) {
  const [reminderType, setReminderType] = useState<ReminderType>(
    initialData?.reminder_type && initialData.reminder_type !== 'none' ? 'popup' : 'none'
  );
  const [reminderTime, setReminderTime] = useState(
    toLocalInputDateTime(initialData?.reminder_time ?? null)
  );
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    return registerOverlayEscape(() => {
      onClose();
    });
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const setQuickOffset = (minutes: number) => {
    setReminderType('popup');
    setReminderTime(getOffsetLocalDateTime(minutes));
    setErrorMsg('');
  };

  const handleSave = () => {
    if (reminderType !== 'none' && !reminderTime) {
      setErrorMsg('请选择提醒时间');
      return;
    }

    const parsedDate = reminderType === 'none' ? null : new Date(reminderTime);
    if (reminderType !== 'none' && (!parsedDate || Number.isNaN(parsedDate.getTime()))) {
      setErrorMsg('请重新选择有效的提醒时间');
      return;
    }

    onSave({
      reminder_type: reminderType === 'none' ? null : 'popup',
      reminder_time: reminderType === 'none' || !parsedDate ? null : parsedDate.toISOString(),
    });
  };

  return (
    <div
      className="fixed inset-0 bg-black/28 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-apple-backdrop"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置提醒"
        className="apple-sheet animate-apple-sheet w-full max-w-sm max-h-[90vh] overflow-y-auto p-5 flex flex-col gap-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">设置提醒</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)] transition-colors"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-[12px] font-medium text-gray-500 mb-1.5">桌面提醒</label>
            <div className="apple-segment w-full grid grid-cols-2">
              {(
                [
                  { key: 'none', label: '关闭提醒' },
                  { key: 'popup', label: '开启提醒' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setReminderType(opt.key);
                    if (opt.key === 'popup' && !reminderTime) {
                      setReminderTime(getOffsetLocalDateTime(30));
                    }
                    setErrorMsg('');
                  }}
                  className={`rounded-[8px] py-1.5 text-[12px] font-medium transition-all ${
                    reminderType === opt.key
                      ? 'apple-segment-active'
                      : 'text-gray-500 hover:text-gray-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {reminderType === 'popup' && (
            <div className="space-y-2">
              <label className="block text-[12px] font-medium text-gray-500">提醒时间</label>
              <input
                type="datetime-local"
                value={reminderTime}
                onChange={(e) => {
                  setReminderTime(e.target.value);
                  setErrorMsg('');
                }}
                className="apple-input"
              />
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: '15分钟后', mins: 15 },
                  { label: '1小时后', mins: 60 },
                  { label: '3小时后', mins: 180 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setQuickOffset(opt.mins)}
                    className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-[var(--surface-subtle)] text-gray-600 hover:text-gray-900 active:scale-[0.98] transition-all"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="text-[12px] text-red-600 bg-red-50 border border-red-100 px-3 py-2 rounded-xl">
              {errorMsg}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            onClick={onClose}
            className="apple-btn-secondary px-3.5 py-1.5 text-[12.5px]"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            className="apple-btn-primary px-4 py-1.5 text-[12.5px]"
          >
            <Check className="w-3.5 h-3.5" />
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
