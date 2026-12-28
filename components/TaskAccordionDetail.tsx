'use client';

import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  ListChecks,
  Plus,
  X,
} from 'lucide-react';
import AppleCheckbox from '@/components/AppleCheckbox';
import { isImeComposing } from '@/lib/ime';
import type { SubtaskItem, TaskItem } from '@/lib/taskTypes';

type TaskAccordionDetailProps = {
  task: TaskItem;
  onPatchSubtasks: (taskId: string, subtasks: SubtaskItem[]) => Promise<void>;
};

/**
 * 融合在「聚焦浮起卡片」内部的子任务区：与父任务共处同一张精致白卡，中间仅以细线分隔。
 */
export default function TaskAccordionDetail({
  task,
  onPatchSubtasks,
}: TaskAccordionDetailProps) {
  const [newSubtaskText, setNewSubtaskText] = useState('');
  const [draggingSubId, setDraggingSubId] = useState<string | null>(null);
  const [dragOverSubId, setDragOverSubId] = useState<string | null>(null);

  const subtasks = task.subtasks || [];
  const completedSubCount = subtasks.filter((s) => s.completed).length;

  const handleAddSubtask = () => {
    const text = newSubtaskText.trim();
    if (!text) return;
    const next: SubtaskItem[] = [
      ...subtasks,
      { id: `sub-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, text, completed: false },
    ];
    setNewSubtaskText('');
    void onPatchSubtasks(task.id, next);
  };

  const handleToggleSubtask = (subId: string) => {
    const next = subtasks.map((s) => (s.id === subId ? { ...s, completed: !s.completed } : s));
    void onPatchSubtasks(task.id, next);
  };

  const handleDeleteSubtask = (subId: string) => {
    const next = subtasks.filter((s) => s.id !== subId);
    void onPatchSubtasks(task.id, next);
  };

  const reorderSubtasks = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= subtasks.length ||
      toIndex >= subtasks.length
    ) {
      return;
    }
    const next = [...subtasks];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    void onPatchSubtasks(task.id, next);
  };

  const handleSubDragStart = (e: React.DragEvent, subId: string) => {
    e.stopPropagation();
    setDraggingSubId(subId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `subtask:${subId}`);
  };

  const handleSubDragOver = (e: React.DragEvent, targetSubId: string) => {
    if (!draggingSubId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverSubId !== targetSubId) {
      setDragOverSubId(targetSubId);
    }
  };

  const handleSubDrop = (e: React.DragEvent, targetSubId: string) => {
    if (!draggingSubId) return;
    e.preventDefault();
    e.stopPropagation();
    const fromIndex = subtasks.findIndex((s) => s.id === draggingSubId);
    const toIndex = subtasks.findIndex((s) => s.id === targetSubId);
    setDraggingSubId(null);
    setDragOverSubId(null);
    reorderSubtasks(fromIndex, toIndex);
  };

  const handleSubDragEnd = (e: React.DragEvent) => {
    e.stopPropagation();
    setDraggingSubId(null);
    setDragOverSubId(null);
  };

  return (
    <div
      className="border-t border-[var(--border-hairline)] px-4 pt-3 pb-4 pl-[46px] space-y-2.5 animate-apple-expand"
      onClick={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        if (draggingSubId) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDrop={(e) => {
        if (draggingSubId) {
          e.preventDefault();
          e.stopPropagation();
          setDraggingSubId(null);
          setDragOverSubId(null);
        }
      }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-gray-400">
          <ListChecks className="w-3.5 h-3.5" />
          <span>子任务</span>
          {subtasks.length > 0 && (
            <span className="tabular-nums text-gray-400">
              {completedSubCount}/{subtasks.length}
            </span>
          )}
        </div>
        {subtasks.length > 1 && (
          <span className="text-[11px] text-gray-400">可拖拽排序</span>
        )}
      </div>

      {subtasks.length > 0 && (
        <div className="space-y-0.5 -ml-1.5">
          {subtasks.map((sub, idx) => {
            const isDragging = draggingSubId === sub.id;
            const isDragOver = dragOverSubId === sub.id && draggingSubId !== sub.id;
            return (
              <div
                key={sub.id}
                draggable
                onDragStart={(e) => handleSubDragStart(e, sub.id)}
                onDragOver={(e) => handleSubDragOver(e, sub.id)}
                onDrop={(e) => handleSubDrop(e, sub.id)}
                onDragEnd={handleSubDragEnd}
                className={`group/sub flex items-center gap-2 rounded-[var(--radius-sm)] px-1.5 py-1.5 transition-all ${
                  isDragging
                    ? 'opacity-45 bg-[var(--surface-subtle)]'
                    : isDragOver
                    ? 'bg-[var(--surface-subtle)] ring-1 ring-[var(--border-control)]'
                    : 'hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span
                  className="cursor-grab active:cursor-grabbing text-gray-300 opacity-60 group-hover/sub:opacity-100 hover:text-gray-500 shrink-0"
                  title="拖拽排序"
                >
                  <GripVertical className="w-3.5 h-3.5" />
                </span>

                <AppleCheckbox
                  checked={sub.completed}
                  onChange={() => handleToggleSubtask(sub.id)}
                  shape="circle"
                  size="sm"
                  tone="muted"
                  ariaLabel={sub.completed ? '标记子任务未完成' : '标记子任务已完成'}
                />

                <span
                  onClick={() => handleToggleSubtask(sub.id)}
                  className={`flex-1 min-w-0 text-[13px] cursor-pointer break-words leading-5 ${
                    sub.completed ? 'line-through text-gray-400' : 'text-gray-700'
                  }`}
                >
                  {sub.text}
                </span>

                <div className="flex items-center gap-0.5 opacity-0 group-hover/sub:opacity-100 transition-opacity shrink-0">
                  {subtasks.length > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => reorderSubtasks(idx, idx - 1)}
                        className="p-1 rounded-[var(--radius-xs)] text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)] disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
                        title="上移"
                        aria-label="上移子任务"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === subtasks.length - 1}
                        onClick={() => reorderSubtasks(idx, idx + 1)}
                        className="p-1 rounded-[var(--radius-xs)] text-gray-400 hover:text-gray-900 hover:bg-[var(--surface-subtle)] disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
                        title="下移"
                        aria-label="下移子任务"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDeleteSubtask(sub.id)}
                    className="p-1 rounded-[var(--radius-xs)] text-gray-400 hover:text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] cursor-pointer"
                    title="删除子任务"
                    aria-label="删除子任务"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2 pt-0.5">
        <input
          type="text"
          value={newSubtaskText}
          onChange={(e) => setNewSubtaskText(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAddSubtask();
            }
          }}
          placeholder="添加子任务，按回车确认..."
          className="apple-input h-8 py-0 text-[13px]"
        />
        <button
          type="button"
          onClick={handleAddSubtask}
          disabled={!newSubtaskText.trim()}
          className="apple-btn-secondary shrink-0 h-8 px-3 text-[12px] cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          添加
        </button>
      </div>
    </div>
  );
}
