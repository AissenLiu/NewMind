'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Plus,
  Edit2,
  Trash2,
  Bell,
  Monitor,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  ListChecks,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Pin,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Timer,
  X,
} from 'lucide-react';
import { useNow } from '@/hooks/useNow';
import { usePomodoroActions, usePomodoroStatus } from '@/components/PomodoroProvider';
import dynamic from 'next/dynamic';
import RightSidebar from '@/components/RightSidebar';
import TaskAccordionDetail from '@/components/TaskAccordionDetail';
import OverdueRolloverBanner from '@/components/OverdueRolloverBanner';
import AppleCheckbox from '@/components/AppleCheckbox';
import type { TaskReminderData } from '@/components/ReminderModal';

const ReminderModal = dynamic(() => import('@/components/ReminderModal'), { ssr: false });
const AiExtractModal = dynamic(() => import('@/components/AiExtractModal'), { ssr: false });
import {
  compareTaskGroupDateDesc,
  formatTaskGroupDate,
  parseTaskGroupDate,
  toDateInputValue,
} from '@/lib/taskDates';
import {
  formatClockTime,
  formatFriendlyGroupDate,
  formatShortMonthDay,
  getTaskCompletedDate,
  getTaskCompletedDateLabel,
  type TaskGroup,
  type TaskItem,
} from '@/lib/taskTypes';
import { notifyTasksChanged, TASKS_CHANGED_EVENT } from '@/lib/notifications';
import { isImeComposing } from '@/lib/ime';

type CompletionFilter = 'today' | 'active' | 'all' | 'completed';

const TAG_COLORS = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#84cc16',
  '#10b981',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#d946ef',
  '#f43f5e',
  '#64748b',
];

const RIGHT_PANEL_STORAGE_KEY = 'newmind-right-panel-collapsed';

export default function Home() {
  const now = useNow();
  const { focusedTask, timerStatus } = usePomodoroStatus();
  const { startFocusForTask } = usePomodoroActions();
  const todayDateInput = useMemo(() => toDateInputValue(now), [now]);
  const todayDate = useMemo(() => {
    const [y, m, d] = todayDateInput.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }, [todayDateInput]);
  const pendingDeepLinkTaskIdRef = useRef<string | null>(null);
  const [newTaskText, setNewTaskText] = useState('');
  const inputContainerRef = useRef<HTMLDivElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const newTaskInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const [taskGroups, setTaskGroups] = useState<TaskGroup[]>([]);
  const [selectedDateInput, setSelectedDateInput] = useState(() => toDateInputValue(new Date()));
  const [followTodayForNewTask, setFollowTodayForNewTask] = useState(true);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTagFilterMenu, setShowTagFilterMenu] = useState(false);

  // Filters & layout state
  const [filterDate, setFilterDate] = useState<Date | null>(null);
  const [completionFilter, setCompletionFilter] = useState<CompletionFilter>('today');
  const [filterTag, setFilterTag] = useState<string>('');
  const [groupToggleOverrides, setGroupToggleOverrides] = useState<Record<string, boolean>>({});
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(false);

  // Scroll UI state
  const [isScrolled, setIsScrolled] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);

  // Inline accordion expanded task ID (subtasks only)
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  // Drag and drop state
  const [draggedItem, setDraggedItem] = useState<{ groupDate: string; taskId: string } | null>(
    null
  );
  const [dragOverGroupDate, setDragOverGroupDate] = useState<string | null>(null);
  const dragDidMoveRef = useRef(false);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    taskId: string;
  } | null>(null);

  // Inline title edit state
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTaskText, setEditTaskText] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  // Inline lightweight popovers (no full-screen dark overlay!)
  const [inlinePopover, setInlinePopover] = useState<{
    kind: 'date' | 'tag' | 'more';
    taskId: string;
  } | null>(null);
  const [tagDraftText, setTagDraftText] = useState('');
  const [tagDraftColor, setTagDraftColor] = useState('#3b82f6');

  const [activeReminderTaskId, setActiveReminderTaskId] = useState<string | null>(null);
  const [isAiExtractOpen, setIsAiExtractOpen] = useState(false);

  // Undo delete toast
  const [undoSnapshot, setUndoSnapshot] = useState<TaskItem | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  // Highlight target group after rescheduling/rollover
  const [highlightGroupDate, setHighlightGroupDate] = useState<string | null>(null);

  const taskGroupsRef = useRef(taskGroups);
  const dragTargetRef = useRef<{ groupDate: string; taskId: string } | null>(null);

  useEffect(() => {
    taskGroupsRef.current = taskGroups;
  }, [taskGroups]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      try {
        const saved = localStorage.getItem(RIGHT_PANEL_STORAGE_KEY);
        if (saved === '1') setRightPanelCollapsed(true);
      } catch {}
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get('date')?.trim();
    const taskIdParam = params.get('taskId')?.trim();
    let highlightTimer: number | null = null;

    if (dateParam) {
      const parsed = parseTaskGroupDate(dateParam);
      if (parsed) {
        const label = formatTaskGroupDate(parsed);
        setFilterDate(parsed);
        setCompletionFilter('all');
        setGroupToggleOverrides((prev) => ({ ...prev, [label]: false }));
        setHighlightGroupDate(label);
        highlightTimer = window.setTimeout(() => {
          setHighlightGroupDate((curr) => (curr === label ? null : curr));
        }, 2400);
      }
    }
    if (taskIdParam) {
      pendingDeepLinkTaskIdRef.current = taskIdParam;
    }

    return () => {
      if (highlightTimer) window.clearTimeout(highlightTimer);
    };
  }, []);

  const toggleRightPanel = () => {
    setRightPanelCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RIGHT_PANEL_STORAGE_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  const fetchTasks = useCallback(async () => {
    try {
      const res = await fetch('/api/tasks', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || '加载待办失败');
      }
      setTaskGroups(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      void fetchTasks();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fetchTasks]);

  useEffect(() => {
    const onChanged = () => void fetchTasks();
    window.addEventListener(TASKS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, onChanged);
  }, [fetchTasks]);

  useEffect(() => {
    if (followTodayForNewTask) {
      const raf = window.requestAnimationFrame(() => {
        setSelectedDateInput(todayDateInput);
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [followTodayForNewTask, todayDateInput]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      setContextMenu(null);
      setInlinePopover(null);
      if (inputContainerRef.current && !inputContainerRef.current.contains(e.target as Node)) {
        setShowDatePicker(false);
      }
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setShowTagFilterMenu(false);
      }
    };
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  useEffect(() => {
    if (editingTaskId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingTaskId]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  const handleListScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    setIsScrolled(el.scrollTop > 10);
    setShowBackToTop(el.scrollTop > 320);
  };

  const scrollToTop = () => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(() => {
      newTaskInputRef.current?.focus();
    }, 260);
  };

  const allTasksFlat = useMemo(() => {
    const list: TaskItem[] = [];
    for (const group of taskGroups) {
      for (const task of group.tasks) {
        list.push(task);
      }
    }
    return list;
  }, [taskGroups]);

  const findTaskById = useCallback(
    (taskId: string) => allTasksFlat.find((t) => t.id === taskId) || null,
    [allTasksFlat]
  );

  const availableTags = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of allTasksFlat) {
      if (task.tag_text && task.tag_text.trim()) {
        if (!map.has(task.tag_text)) {
          map.set(task.tag_text, task.tag_color || '#94a3b8');
        }
      }
    }
    return Array.from(map.entries()).map(([text, color]) => ({ text, color }));
  }, [allTasksFlat]);

  const overdueTasks = useMemo(() => {
    const todayStart = todayDate.getTime();
    return allTasksFlat.filter((task) => {
      if (task.completed || task.is_pinned) return false;
      const parsed = parseTaskGroupDate(task.date, todayDate);
      if (!parsed) return false;
      return parsed.getTime() < todayStart;
    });
  }, [allTasksFlat, todayDate]);

  const calendarHighlightedDates = useMemo(() => {
    const set = new Set<string>();
    if (completionFilter === 'completed') {
      for (const task of allTasksFlat) {
        if (!task.completed) continue;
        const completedDate = getTaskCompletedDate(task, todayDate);
        if (completedDate) set.add(completedDate.toDateString());
      }
    } else {
      for (const task of allTasksFlat) {
        if (completionFilter === 'active' && task.completed) continue;
        if (task.is_pinned) continue;
        const d = parseTaskGroupDate(task.date, todayDate);
        if (d) set.add(d.toDateString());
      }
    }
    return set;
  }, [allTasksFlat, completionFilter, todayDate]);

  const selectedTaskDate = useMemo(() => {
    return (
      parseTaskGroupDate(selectedDateInput, todayDate) ||
      new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate())
    );
  }, [selectedDateInput, todayDate]);

  const selectedTaskDateLabel = useMemo(
    () => formatTaskGroupDate(selectedTaskDate),
    [selectedTaskDate]
  );

  const quickDateOptions = useMemo(() => {
    const base = todayDate;
    const offset = (days: number) =>
      toDateInputValue(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days));
    return [
      { label: '今天', value: offset(0) },
      { label: '明天', value: offset(1) },
      { label: '后天', value: offset(2) },
      { label: '下周', value: offset(7) },
    ];
  }, [todayDate]);

  const sortGroupsForDisplay = (groups: TaskGroup[]) => {
    const pinnedGroups = groups.filter((group) => group.date === '置顶待办');
    const normalGroups = groups
      .filter((group) => group.date !== '置顶待办')
      .sort((a, b) => compareTaskGroupDateDesc(a.date, b.date));
    return [...pinnedGroups, ...normalGroups];
  };

  const todayGroupLabel = useMemo(() => formatTaskGroupDate(todayDate), [todayDate]);

  const isPastDateGroup = useCallback(
    (groupDate: string) => {
      if (groupDate === '置顶待办' || groupDate === todayGroupLabel) return false;
      const parsed = parseTaskGroupDate(groupDate, todayDate);
      if (!parsed) return false;
      const todayStart = todayDate.getTime();
      return parsed.getTime() < todayStart;
    },
    [todayDate, todayGroupLabel]
  );

  useEffect(() => {
    const targetTaskId = pendingDeepLinkTaskIdRef.current;
    if (!targetTaskId || allTasksFlat.length === 0) return;
    const found = allTasksFlat.find((t) => t.id === targetTaskId);
    if (!found) return;
    pendingDeepLinkTaskIdRef.current = null;

    const groupDate = found.is_pinned ? '置顶待办' : found.date;
    setCompletionFilter('all');
    if (groupDate !== '置顶待办') {
      const parsed = parseTaskGroupDate(groupDate, todayDate);
      if (parsed) setFilterDate(parsed);
    } else {
      setFilterDate(null);
    }
    setGroupToggleOverrides((prev) => ({ ...prev, [groupDate]: false }));
    setExpandedTaskId(found.id);
    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-task-id="${CSS.escape(found.id)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [allTasksFlat, todayDate]);

  const revealTaskGroup = (groupDate: string, task?: TaskItem) => {
    setFilterDate((prev) => {
      if (!prev) return prev;
      const targetStr = formatTaskGroupDate(prev);
      if (targetStr === groupDate || groupDate === '置顶待办') return prev;
      return null;
    });

    setCompletionFilter((prev) => {
      if (prev === 'today' && groupDate !== todayGroupLabel && groupDate !== '置顶待办') {
        return 'all';
      }
      if (prev === 'active' && task && task.completed) {
        return 'all';
      }
      if (prev === 'completed' && task && !task.completed) {
        return groupDate === todayGroupLabel || groupDate === '置顶待办' ? 'today' : 'all';
      }
      return prev;
    });

    setGroupToggleOverrides((prev) => ({ ...prev, [groupDate]: false }));

    setHighlightGroupDate(groupDate);
    window.setTimeout(() => {
      setHighlightGroupDate((cur) => (cur === groupDate ? null : cur));
    }, 2200);

    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-group-date="${CSS.escape(groupDate)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  };

  const handleNewTaskDateChange = (value: string) => {
    if (!value) {
      setFollowTodayForNewTask(true);
      setSelectedDateInput(todayDateInput);
      setShowDatePicker(false);
      return;
    }
    setSelectedDateInput(value);
    setFollowTodayForNewTask(value === todayDateInput);
    setShowDatePicker(false);
  };

  const patchTaskLocalAndRemote = useCallback(
    async (taskId: string, patch: Partial<TaskItem>, refetchAfter = false) => {
      setTaskGroups((prev) =>
        prev.map((group) => ({
          ...group,
          tasks: group.tasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task)),
        }))
      );

      try {
        const res = await fetch(`/api/tasks/${taskId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error('更新失败');
        if (refetchAfter) {
          await fetchTasks();
        }
        notifyTasksChanged();
      } catch (e) {
        console.error(e);
        await fetchTasks();
      }
    },
    [fetchTasks]
  );

  const toggleTask = async (taskId: string) => {
    const task = findTaskById(taskId);
    if (!task) return;
    const nextCompleted = !task.completed;
    const nextCompletedAt = nextCompleted ? new Date().toISOString() : null;
    await patchTaskLocalAndRemote(taskId, {
      completed: nextCompleted,
      completed_at: nextCompletedAt,
    });
  };

  const handleRollover = async (taskIds: string[]) => {
    if (taskIds.length === 0) return;
    const todayLabel = formatTaskGroupDate(now);
    try {
      const res = await fetch('/api/tasks/rollover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskIds, targetDate: todayLabel }),
      });
      if (res.ok) {
        await fetchTasks();
        revealTaskGroup(todayLabel);
        notifyTasksChanged();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const findGroupIdx = (groups: TaskGroup[], groupDate: string) =>
    groups.findIndex((g) => g.date === groupDate);

  const handleDragStart = (e: React.DragEvent, groupDate: string, taskId: string) => {
    if (completionFilter === 'completed') return;
    setDraggedItem({ groupDate, taskId });
    dragTargetRef.current = { groupDate, taskId };
    dragDidMoveRef.current = false;
    setDragOverGroupDate(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', taskId);
  };

  const handleDragOver = (e: React.DragEvent, targetGroupDate: string, targetTaskId: string) => {
    if (completionFilter === 'completed') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!dragTargetRef.current) return;

    const cur = dragTargetRef.current;
    if (cur.groupDate !== targetGroupDate) {
      if (dragOverGroupDate !== targetGroupDate) setDragOverGroupDate(targetGroupDate);
      return;
    }

    const groups = taskGroupsRef.current;
    const gi = findGroupIdx(groups, cur.groupDate);
    if (gi === -1) return;

    const srcTi = groups[gi].tasks.findIndex((t) => t.id === cur.taskId);
    const targetTi = groups[gi].tasks.findIndex((t) => t.id === targetTaskId);
    if (srcTi === -1 || targetTi === -1 || srcTi === targetTi) return;

    const newGroups = groups.map((g) => ({ ...g, tasks: [...g.tasks] }));
    const [movedTask] = newGroups[gi].tasks.splice(srcTi, 1);
    newGroups[gi].tasks.splice(targetTi, 0, movedTask);

    dragDidMoveRef.current = true;
    taskGroupsRef.current = newGroups;
    setTaskGroups(newGroups);
  };

  const handleGroupDrop = async (e: React.DragEvent, targetGroupDate: string) => {
    if (completionFilter === 'completed') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverGroupDate(null);
    if (!dragTargetRef.current) return;

    const cur = dragTargetRef.current;
    if (cur.groupDate === targetGroupDate) return;

    const groups = taskGroupsRef.current;
    const srcGi = findGroupIdx(groups, cur.groupDate);
    if (srcGi === -1) return;

    const srcTi = groups[srcGi].tasks.findIndex((t) => t.id === cur.taskId);
    if (srcTi === -1) return;

    const tgtGi = findGroupIdx(groups, targetGroupDate);
    if (tgtGi === -1) return;

    const newGroups = groups.map((g) => ({ ...g, tasks: [...g.tasks] }));
    const [movedTask] = newGroups[srcGi].tasks.splice(srcTi, 1);
    newGroups[tgtGi].tasks.push(movedTask);

    if (newGroups[srcGi].tasks.length === 0 && newGroups[srcGi].date !== '置顶待办') {
      newGroups.splice(srcGi, 1);
    }

    dragTargetRef.current = null;
    dragDidMoveRef.current = false;
    taskGroupsRef.current = newGroups;
    setDraggedItem(null);
    setTaskGroups(newGroups);

    const isPinning = targetGroupDate === '置顶待办';
    const tgtGiNew = newGroups.findIndex((g) => g.date === targetGroupDate);
    const reorderUpdates =
      tgtGiNew >= 0
        ? newGroups[tgtGiNew].tasks.map((t, idx) => ({
            id: t.id,
            date: isPinning ? t.date : targetGroupDate,
            sort_order: idx,
          }))
        : [];

    try {
      await Promise.all([
        fetch(`/api/tasks/${cur.taskId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_pinned: isPinning }),
        }),
        reorderUpdates.length > 0
          ? fetch('/api/tasks/reorder', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ updates: reorderUpdates }),
            })
          : Promise.resolve(),
      ]);
      await fetchTasks();
    } catch {
      await fetchTasks();
    }
  };

  const handleDragEnd = async () => {
    setDragOverGroupDate(null);
    if (!dragTargetRef.current) {
      setDraggedItem(null);
      dragDidMoveRef.current = false;
      return;
    }

    const cur = dragTargetRef.current;
    const didMove = dragDidMoveRef.current;
    const groups = taskGroupsRef.current;
    const tgtGi = findGroupIdx(groups, cur.groupDate);

    dragTargetRef.current = null;
    dragDidMoveRef.current = false;
    setDraggedItem(null);

    if (!didMove) return;

    if (tgtGi === -1) {
      await fetchTasks();
      return;
    }

    const targetGroup = groups[tgtGi];
    const isPinnedGroup = targetGroup.date === '置顶待办';
    const updates = targetGroup.tasks.map((t, idx) => ({
      id: t.id,
      date: isPinnedGroup ? t.date : targetGroup.date,
      sort_order: idx,
    }));

    try {
      await fetch('/api/tasks/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates }),
      });
      await fetchTasks();
    } catch {
      await fetchTasks();
    }
  };

  const handleContextMenu = (e: React.MouseEvent, taskId: string) => {
    e.preventDefault();
    const menuWidth = 176;
    const menuHeight = 230;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
    setContextMenu({
      x: Math.max(8, x),
      y: Math.max(8, y),
      taskId,
    });
  };

  const handleDeleteTask = async (taskId: string) => {
    const target = findTaskById(taskId);
    if (!target) return;

    if (expandedTaskId === taskId) setExpandedTaskId(null);

    setTaskGroups((prev) =>
      prev
        .map((g) => ({ ...g, tasks: g.tasks.filter((t) => t.id !== taskId) }))
        .filter((g) => g.tasks.length > 0)
    );

    setUndoSnapshot(target);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setUndoSnapshot(null);
    }, 5000);

    try {
      await fetch(`/api/tasks/${taskId}`, { method: 'DELETE' });
      notifyTasksChanged();
    } catch (e) {
      console.error(e);
      await fetchTasks();
    }
  };

  const handleUndoDelete = async () => {
    if (!undoSnapshot) return;
    const restored = undoSnapshot;
    setUndoSnapshot(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);

    try {
      await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restored),
      });
      await fetchTasks();
      notifyTasksChanged();
    } catch (e) {
      console.error(e);
    }
  };

  const startEditing = (taskId: string, currentText: string) => {
    setEditingTaskId(taskId);
    setEditTaskText(currentText);
  };

  const saveEdit = async (taskId: string) => {
    const trimmed = editTaskText.trim();
    setEditingTaskId(null);
    if (!trimmed) return;
    const task = findTaskById(taskId);
    if (task && task.text !== trimmed) {
      await patchTaskLocalAndRemote(taskId, { text: trimmed });
    }
  };

  const togglePin = async (taskId: string) => {
    const task = findTaskById(taskId);
    if (!task) return;
    await patchTaskLocalAndRemote(taskId, { is_pinned: !task.is_pinned }, true);
  };

  const openInlineTagPopover = (task: TaskItem) => {
    setTagDraftText(task.tag_text || '');
    setTagDraftColor(task.tag_color || '#3b82f6');
    setInlinePopover((cur) =>
      cur?.kind === 'tag' && cur.taskId === task.id ? null : { kind: 'tag', taskId: task.id }
    );
  };

  const openInlineDatePopover = (taskId: string) => {
    setInlinePopover((cur) =>
      cur?.kind === 'date' && cur.taskId === taskId ? null : { kind: 'date', taskId }
    );
  };

  const handleSaveTag = async (taskId: string, tagText: string, tagColor: string) => {
    setInlinePopover(null);
    await patchTaskLocalAndRemote(taskId, {
      tag_text: tagText.trim() || null,
      tag_color: tagText.trim() ? tagColor || null : null,
    });
  };

  const handleSaveTaskDate = async (taskId: string, dateValue: string) => {
    const parsed = parseTaskGroupDate(dateValue, now);
    if (!parsed) return;
    setInlinePopover(null);

    const nextDateLabel = formatTaskGroupDate(parsed);
    const task = findTaskById(taskId);
    if (!task) return;

    const wasPinned = Boolean(task.is_pinned);
    if (!wasPinned && task.date === nextDateLabel) {
      revealTaskGroup(nextDateLabel, task);
      return;
    }

    const targetGroup = taskGroups.find((g) => g.date === nextDateLabel);
    const nextSortOrder =
      targetGroup && targetGroup.tasks.length > 0
        ? Math.max(...targetGroup.tasks.map((t) => t.sort_order ?? 0)) + 1
        : 0;

    setTaskGroups((prev) => {
      const movedTask: TaskItem = {
        ...task,
        date: nextDateLabel,
        sort_order: nextSortOrder,
        is_pinned: false,
      };
      const next: TaskGroup[] = prev
        .map((g) => ({ ...g, tasks: g.tasks.filter((t) => t.id !== taskId) }))
        .filter((g) => g.tasks.length > 0);
      const target = next.find((g) => g.date === nextDateLabel);
      if (target) {
        target.tasks = [...target.tasks, movedTask];
      } else {
        next.push({ date: nextDateLabel, tasks: [movedTask] });
      }
      return sortGroupsForDisplay(next);
    });

    revealTaskGroup(nextDateLabel, { ...task, is_pinned: false });

    try {
      await fetch(`/api/tasks/${taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          wasPinned
            ? { date: nextDateLabel, sort_order: nextSortOrder, is_pinned: false }
            : { date: nextDateLabel, sort_order: nextSortOrder }
        ),
      });
      await fetchTasks();
      notifyTasksChanged();
    } catch (e) {
      console.error(e);
      await fetchTasks();
    }
  };

  const handleSaveReminder = async (taskId: string, data: TaskReminderData) => {
    setActiveReminderTaskId(null);
    await patchTaskLocalAndRemote(taskId, {
      reminder_time: data.reminder_time,
      reminder_type: data.reminder_type,
      is_reminded: false,
    });
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setNewTaskText(e.target.value);
  };

  const createTask = async (
    id: string,
    text: string,
    completed = false,
    createdAtOverride?: string,
    groupDateOverride?: string
  ) => {
    const groupDate = groupDateOverride || selectedTaskDateLabel;
    try {
      await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          text,
          completed,
          date: groupDate,
          sort_order: 0,
          created_at: createdAtOverride,
        }),
      });
      return { id, text, completed };
    } catch (e) {
      console.error(e);
      return null;
    }
  };

  const handleInputKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter' && newTaskText.trim()) {
      const text = newTaskText.trim();
      const groupDate = selectedTaskDateLabel;

      const newGroups = taskGroups.map((g) => ({ ...g, tasks: [...g.tasks] }));
      let todayGroupIdx = newGroups.findIndex((g) => g.date === groupDate);
      if (todayGroupIdx === -1) {
        newGroups.push({ date: groupDate, tasks: [] });
        const sortedGroups = sortGroupsForDisplay(newGroups);
        todayGroupIdx = sortedGroups.findIndex((g) => g.date === groupDate);
        newGroups.splice(0, newGroups.length, ...sortedGroups);
      }

      setNewTaskText('');

      const tempId = Date.now().toString();
      newGroups[todayGroupIdx].tasks.unshift({
        id: tempId,
        text,
        completed: false,
        date: groupDate,
        subtasks: [],
      });
      setTaskGroups(sortGroupsForDisplay(newGroups));
      if (completionFilter === 'today' && groupDate !== todayGroupLabel) {
        revealTaskGroup(groupDate);
      }
      await createTask(tempId, text, false, undefined, groupDate);
      notifyTasksChanged();
    }
  };

  const displayedTaskGroups = useMemo(() => {
    const matchesCommon = (task: TaskItem) => {
      if (filterTag && task.tag_text !== filterTag) return false;
      return true;
    };

    if (completionFilter === 'completed') {
      const byCompletedDay = new Map<string, TaskItem[]>();
      const filterTargetLabel = filterDate ? formatTaskGroupDate(filterDate) : null;

      for (const task of allTasksFlat) {
        if (!task.completed) continue;
        if (!matchesCommon(task)) continue;

        const completedLabel = getTaskCompletedDateLabel(task, todayDate);
        if (filterTargetLabel && completedLabel !== filterTargetLabel) continue;

        const list = byCompletedDay.get(completedLabel) ?? [];
        list.push(task);
        byCompletedDay.set(completedLabel, list);
      }

      return Array.from(byCompletedDay.entries())
        .map(([date, tasks]) => ({
          date,
          tasks: [...tasks].sort((a, b) => {
            const ta = a.completed_at || a.created_at || '';
            const tb = b.completed_at || b.created_at || '';
            if (ta === tb) return 0;
            return ta < tb ? 1 : -1;
          }),
        }))
        .sort((a, b) => compareTaskGroupDateDesc(a.date, b.date, todayDate));
    }

    let baseGroups = taskGroups;
    if (filterDate) {
      const targetStr = formatTaskGroupDate(filterDate);
      baseGroups = baseGroups.filter((g) => g.date === targetStr || g.date === '置顶待办');
    } else if (completionFilter === 'today' && !filterTag) {
      baseGroups = baseGroups.filter((g) => g.date === todayGroupLabel || g.date === '置顶待办');
    }

    const result: TaskGroup[] = [];
    for (const group of baseGroups) {
      const matchedTasks = group.tasks.filter((task) => {
        if (completionFilter === 'active' && task.completed) return false;
        return matchesCommon(task);
      });
      if (matchedTasks.length > 0) {
        result.push({ date: group.date, tasks: matchedTasks });
      }
    }
    return result;
  }, [allTasksFlat, taskGroups, filterDate, completionFilter, filterTag, todayDate, todayGroupLabel]);

  const hasActiveFilters = Boolean(filterDate || filterTag);

  const isGroupCollapsed = useCallback(
    (groupDate: string) => {
      if (groupDate in groupToggleOverrides) {
        return groupToggleOverrides[groupDate];
      }
      return completionFilter === 'all' && !hasActiveFilters && isPastDateGroup(groupDate);
    },
    [groupToggleOverrides, completionFilter, hasActiveFilters, isPastDateGroup]
  );

  const hasCollapsedDisplayedGroup = useMemo(
    () => displayedTaskGroups.some((g) => isGroupCollapsed(g.date)),
    [displayedTaskGroups, isGroupCollapsed]
  );

  const handleToggleAllGroups = () => {
    const nextCollapsed = !hasCollapsedDisplayedGroup;
    setGroupToggleOverrides((prev) => {
      const next = { ...prev };
      for (const g of displayedTaskGroups) {
        next[g.date] = nextCollapsed;
      }
      return next;
    });
  };

  const clearAllFilters = () => {
    setFilterDate(null);
    setFilterTag('');
  };

  const completionFilterOptions: { key: CompletionFilter; label: string }[] = [
    { key: 'today', label: '今日' },
    { key: 'active', label: '未完成' },
    { key: 'all', label: '全部' },
    { key: 'completed', label: '已完成' },
  ];

  const activeReminderTask = activeReminderTaskId ? findTaskById(activeReminderTaskId) : null;
  const contextTask = contextMenu ? findTaskById(contextMenu.taskId) : null;

  return (
    <div className="flex-1 flex flex-col w-full h-full min-w-0 min-h-0 bg-[var(--surface-canvas)] relative">
      {/* 52px 统一顶栏（与全站 PageShell & Sidebar 严格齐平） */}
      <header
        data-tauri-drag-region
        className="h-[52px] shrink-0 flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6"
      >
        <div className="flex items-center gap-4 min-w-0">
          <h1 className="text-[16px] font-semibold tracking-[-0.018em] text-gray-900 shrink-0">
            今日待办
          </h1>

          <div className="apple-segment">
            {completionFilterOptions.map((option) => (
              <button
                key={option.key}
                type="button"
                onClick={() => setCompletionFilter(option.key)}
                className={`rounded-[var(--radius-sm)] px-3 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                  completionFilter === option.key
                    ? 'apple-segment-active'
                    : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* 一键展开 / 折叠全部日期分组（仅在多分组时展示，零视觉噪音） */}
          {displayedTaskGroups.length > 1 && (
            <button
              type="button"
              onClick={handleToggleAllGroups}
              className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 active:scale-95 transition-all cursor-pointer"
              title={hasCollapsedDisplayedGroup ? '展开全部分组' : '折叠全部分组'}
              aria-label={hasCollapsedDisplayedGroup ? '展开全部分组' : '折叠全部分组'}
            >
              {hasCollapsedDisplayedGroup ? (
                <ChevronsUpDown className="w-4 h-4" />
              ) : (
                <ChevronsDownUp className="w-4 h-4" />
              )}
            </button>
          )}

          {/* 轻量标签筛选图标弹出层 */}
          {(availableTags.length > 0 || filterTag) && (
            <div className="relative" ref={filterMenuRef}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTagFilterMenu((prev) => !prev);
                }}
                className={`relative flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-all active:scale-95 cursor-pointer ${
                  filterTag
                    ? 'bg-[var(--apple-green-soft)] text-[var(--apple-green)]'
                    : 'text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                }`}
                title={filterTag ? `当前标签筛选：#${filterTag}` : '按标签筛选'}
                aria-label="按标签筛选"
              >
                <SlidersHorizontal className="w-4 h-4" />
                {filterTag && (
                  <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[var(--apple-green)]" />
                )}
              </button>

              {showTagFilterMenu && (
                <div
                  className="apple-popover animate-apple-pop absolute right-0 top-full mt-2 z-30 w-44 p-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="px-2.5 py-1 text-[11px] font-medium text-gray-400">
                    按标签筛选
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterTag('');
                      setShowTagFilterMenu(false);
                    }}
                    className={`w-full flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer ${
                      !filterTag
                        ? 'bg-[var(--surface-subtle)] font-medium text-gray-900'
                        : 'text-gray-600 hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span>全部标签</span>
                  </button>
                  {availableTags.map((tag) => (
                    <button
                      key={tag.text}
                      type="button"
                      onClick={() => {
                        setFilterTag(filterTag === tag.text ? '' : tag.text);
                        setShowTagFilterMenu(false);
                      }}
                      className={`w-full flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer ${
                        filterTag === tag.text
                          ? 'bg-[var(--surface-subtle)] font-medium text-gray-900'
                          : 'text-gray-600 hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span className="truncate">{tag.text}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={toggleRightPanel}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 active:scale-95 transition-all cursor-pointer"
            title={rightPanelCollapsed ? '展开右侧栏' : '收起右侧栏'}
            aria-label={rightPanelCollapsed ? '展开右侧栏' : '收起右侧栏'}
          >
            {rightPanelCollapsed ? (
              <PanelRightOpen className="w-4 h-4" />
            ) : (
              <PanelRightClose className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* 主体两栏：任务画布 + 可折叠右侧 Inspector */}
      <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden relative">
        <div className="flex-1 flex flex-col min-w-0 min-h-0 relative">
          <div
            ref={scrollContainerRef}
            onScroll={handleListScroll}
            className="flex-1 overflow-y-auto min-h-0"
          >
            <div className="w-full max-w-[720px] mx-auto px-6 sm:px-8 pb-16 flex flex-col min-h-full">
              {/* Sticky 吸顶 Spotlight 质感输入条 */}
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
                    onChange={handleInputChange}
                    onKeyDown={handleInputKeyDown}
                  />

                  <div className="w-px h-4 bg-[var(--border-hairline)] shrink-0" />

                  <button
                    type="button"
                    onClick={() => setIsAiExtractOpen(true)}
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
                        setShowDatePicker((prev) => !prev);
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
                        <div className="mb-2 text-[13px] font-semibold text-gray-900">
                          选择新增日期
                        </div>
                        <input
                          type="date"
                          value={selectedDateInput}
                          onChange={(e) => handleNewTaskDateChange(e.target.value)}
                          className="apple-input h-8 py-0 text-[13px]"
                          aria-label="新增待办日期"
                        />
                        <div className="mt-2 text-[12px] text-gray-400">
                          将添加到：{selectedTaskDateLabel}
                        </div>
                        <div className="mt-3 flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => handleNewTaskDateChange(todayDateInput)}
                            className="text-[12px] font-medium text-[var(--apple-green)] hover:opacity-80 cursor-pointer"
                          >
                            回到今天
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowDatePicker(false)}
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

              {/* 历史未完成任务顺延条（支持展开勾选部分顺延） */}
              {completionFilter !== 'completed' && !hasActiveFilters && (
                <OverdueRolloverBanner overdueTasks={overdueTasks} onRollover={handleRollover} />
              )}

              {/* 激活中的筛选条件 Chips */}
              {hasActiveFilters && (
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[12px]">
                  <div className="flex flex-wrap items-center gap-1.5 text-gray-600">
                    <span className="text-gray-400">当前筛选：</span>
                    {filterDate && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-elevated)] border border-[var(--border-hairline)] px-2.5 py-0.5 text-[12px] text-gray-800">
                        {completionFilter === 'completed' ? '完成于 ' : ''}
                        {formatTaskGroupDate(filterDate)}
                        <button
                          onClick={() => setFilterDate(null)}
                          className="text-gray-400 hover:text-gray-800 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                    {filterTag && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-elevated)] border border-[var(--border-hairline)] px-2.5 py-0.5 text-[12px] text-gray-800">
                        #{filterTag}
                        <button
                          onClick={() => setFilterTag('')}
                          className="text-gray-400 hover:text-gray-800 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="text-[12px] font-medium text-[var(--apple-green)] hover:opacity-80 shrink-0 cursor-pointer"
                  >
                    清空筛选
                  </button>
                </div>
              )}

              {/* 任务分组列表 */}
              <div className="flex-1 space-y-6 mt-1">
                {displayedTaskGroups.length === 0 ? (
                  <div className="text-center py-20 space-y-2.5">
                    <p className="text-gray-400 text-[14px]">
                      {hasActiveFilters
                        ? '没有符合条件的待办'
                        : completionFilter === 'today'
                        ? '今天还没有待办，在上方添加一条吧'
                        : completionFilter === 'active'
                        ? '当前没有未完成的待办'
                        : completionFilter === 'completed'
                        ? '暂无已完成的待办'
                        : '还没有待办，在上方添加第一条吧'}
                    </p>
                    {completionFilter === 'today' && !hasActiveFilters && allTasksFlat.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCompletionFilter('all')}
                        className="text-[13px] text-gray-500 hover:text-gray-900 underline underline-offset-4 cursor-pointer"
                      >
                        查看全部待办
                      </button>
                    )}
                  </div>
                ) : (
                  displayedTaskGroups.map((group) => {
                    const isPinnedGroup = group.date === '置顶待办';
                    const isCompletedView = completionFilter === 'completed';
                    const isCollapsed = isGroupCollapsed(group.date);

                    return (
                      <div
                        key={group.date}
                        data-group-date={group.date}
                        onDragOver={(e) => {
                          if (!isCompletedView) {
                            e.preventDefault();
                            if (dragOverGroupDate !== group.date) {
                              setDragOverGroupDate(group.date);
                            }
                          }
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setDragOverGroupDate((prev) => (prev === group.date ? null : prev));
                          }
                        }}
                        onDrop={(e) => void handleGroupDrop(e, group.date)}
                        className={`rounded-[var(--radius-lg)] transition-colors duration-200 ${
                          dragOverGroupDate === group.date && dragInfoRef.current?.groupDate !== group.date
                            ? 'bg-[var(--surface-hover)] ring-1 ring-gray-900/20 px-3 py-2 -mx-3'
                            : highlightGroupDate === group.date
                            ? 'bg-[var(--apple-orange-soft)] ring-1 ring-[var(--apple-orange)]/30 px-3 py-2 -mx-3'
                            : ''
                        }`}
                      >
                        <div className="flex items-center justify-between pb-2 mb-1.5 border-b border-[var(--border-hairline)]">
                          <button
                            type="button"
                            onClick={() => {
                              setGroupToggleOverrides((prev) => ({
                                ...prev,
                                [group.date]: !isCollapsed,
                              }));
                            }}
                            className="flex items-center gap-1.5 group/grp cursor-pointer"
                          >
                            <ChevronDown
                              className={`w-3.5 h-3.5 text-gray-400 group-hover/grp:text-gray-700 transition-transform duration-150 ${
                                isCollapsed ? '-rotate-90' : 'rotate-0'
                              }`}
                            />
                            <h3
                              className={`text-[13px] font-semibold tracking-[-0.01em] ${
                                isPinnedGroup
                                  ? 'text-[var(--apple-orange)]'
                                  : isCompletedView
                                  ? 'text-[var(--apple-green)]'
                                  : 'text-gray-500'
                              }`}
                            >
                              {isPinnedGroup
                                ? '置顶待办'
                                : formatFriendlyGroupDate(group.date, now)}
                            </h3>
                          </button>
                          <span className="text-[12px] text-gray-400 tabular-nums">
                            {group.tasks.length} 项
                          </span>
                        </div>

                        {!isCollapsed && (
                          <div className="space-y-0.5 pt-0.5">
                            {group.tasks.map((task, taskIdx) => {
                              const isExpanded = expandedTaskId === task.id;
                              const subtasks = task.subtasks || [];
                              const completedSubs = subtasks.filter((s) => s.completed).length;
                              const completedClock = isCompletedView
                                ? formatClockTime(task.completed_at)
                                : '';
                              const showOriginalDate =
                                isCompletedView &&
                                !task.is_pinned &&
                                task.date &&
                                task.date !== group.date;
                              const hasOpenPopover = inlinePopover?.taskId === task.id;
                              const taskDateInput = toDateInputValue(
                                parseTaskGroupDate(task.date, now) ||
                                  new Date(now.getFullYear(), now.getMonth(), now.getDate())
                              );

                              return (
                                <div
                                  key={task.id}
                                  data-task-id={task.id}
                                  className={`relative transition-all ${
                                    isExpanded
                                      ? 'my-2.5 -mx-3 rounded-[var(--radius-lg)] border border-[var(--border-control)] bg-[var(--surface-elevated)] shadow-[var(--shadow-card-float)]'
                                      : ''
                                  } ${hasOpenPopover ? 'z-30' : ''}`}
                                >
                                  <div
                                    draggable={!isCompletedView && editingTaskId !== task.id}
                                    onDragStart={(e) => handleDragStart(e, group.date, task.id)}
                                    onDragOver={(e) => {
                                      if (isCompletedView) return;
                                      e.preventDefault();
                                      e.stopPropagation();
                                      handleDragOver(e, group.date, task.id);
                                    }}
                                    onDragEnd={() => void handleDragEnd()}
                                    onContextMenu={(e) => handleContextMenu(e, task.id)}
                                    className={`relative flex items-center justify-between gap-3 group transition-colors ${
                                      isExpanded
                                        ? 'px-4 py-3 rounded-t-[var(--radius-lg)]'
                                        : 'rounded-[var(--radius-md)] py-2.5 px-3 -mx-3 hover:bg-[var(--surface-hover)]'
                                    } ${
                                      draggedItem?.groupDate === group.date &&
                                      draggedItem?.taskId === task.id
                                        ? 'opacity-45'
                                        : ''
                                    }`}
                                  >
                                    <div className="flex items-center gap-3 flex-1 min-w-0">
                                      <AppleCheckbox
                                        checked={task.completed}
                                        onChange={() => void toggleTask(task.id)}
                                        shape="circle"
                                        tone="muted"
                                        stopPropagation
                                        ariaLabel={task.completed ? '标记为未完成' : '标记为已完成'}
                                      />

                                      {task.tag_text && editingTaskId !== task.id && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            openInlineTagPopover(task);
                                          }}
                                          title="点击更改标签"
                                          className="inline-flex items-center gap-1.5 px-2 py-[3px] text-[11px] font-medium rounded-full whitespace-nowrap shrink-0 leading-none text-gray-700 hover:opacity-80 transition-opacity cursor-pointer"
                                          style={{
                                            backgroundColor: `color-mix(in oklab, ${
                                              task.tag_color || '#64748b'
                                            } 14%, transparent)`,
                                          }}
                                        >
                                          <span
                                            className="h-1.5 w-1.5 rounded-full shrink-0"
                                            style={{
                                              backgroundColor: task.tag_color || '#64748b',
                                            }}
                                          />
                                          {task.tag_text}
                                        </button>
                                      )}

                                      {editingTaskId === task.id ? (
                                        <input
                                          ref={editInputRef}
                                          type="text"
                                          value={editTaskText}
                                          onClick={(e) => e.stopPropagation()}
                                          onChange={(e) => setEditTaskText(e.target.value)}
                                          onBlur={() => void saveEdit(task.id)}
                                          onKeyDown={(e) => {
                                            if (isImeComposing(e)) return;
                                            if (e.key === 'Enter') void saveEdit(task.id);
                                            if (e.key === 'Escape') setEditingTaskId(null);
                                          }}
                                          className="apple-input flex-1 py-1 px-2.5 text-[14px]"
                                        />
                                      ) : (
                                        <span
                                          onDoubleClick={(e) => {
                                            e.stopPropagation();
                                            startEditing(task.id, task.text);
                                          }}
                                          title="双击修改文字"
                                          className={`text-[14px] leading-[1.45] tracking-[-0.006em] transition-colors flex-1 min-w-0 truncate cursor-text ${
                                            task.completed
                                              ? 'text-gray-400 line-through'
                                              : isExpanded
                                              ? 'font-medium text-gray-900'
                                              : 'text-gray-800 group-hover:text-gray-900'
                                          }`}
                                        >
                                          {task.text}
                                        </span>
                                      )}
                                    </div>

                                    {/* 静止态右侧元信息：严格贴右对齐，不被隐藏按钮挤占空白 */}
                                    <div
                                      className={`flex items-center gap-1.5 shrink-0 transition-opacity duration-150 ${
                                        !isCompletedView
                                          ? hasOpenPopover
                                            ? 'opacity-0 pointer-events-none'
                                            : 'group-hover:opacity-0'
                                          : ''
                                      }`}
                                    >
                                      {focusedTask?.id === task.id && timerStatus !== 'idle' && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            startFocusForTask({ id: task.id, text: task.text });
                                          }}
                                          className="inline-flex items-center gap-1 rounded-full bg-[var(--apple-green-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--apple-green)] cursor-pointer"
                                          title="专注中，点击返回专注界面"
                                        >
                                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--apple-green)] animate-pulse" />
                                          专注中
                                        </button>
                                      )}

                                      {!isCompletedView &&
                                        task.reminder_time &&
                                        task.reminder_type &&
                                        task.reminder_type !== 'none' && (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setActiveReminderTaskId(task.id);
                                            }}
                                            className="inline-flex items-center gap-1 rounded-[var(--radius-xs)] bg-[var(--apple-blue-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--apple-blue)] tabular-nums cursor-pointer"
                                            title="点击修改提醒时间"
                                          >
                                            <Monitor className="w-3 h-3 shrink-0" />
                                            <span className="hidden sm:inline whitespace-nowrap">
                                              {new Date(task.reminder_time).toLocaleDateString([], {
                                                month: '2-digit',
                                                day: '2-digit',
                                              })}{' '}
                                              {new Date(task.reminder_time).toLocaleTimeString([], {
                                                hour: '2-digit',
                                                minute: '2-digit',
                                                hour12: false,
                                              })}
                                            </span>
                                          </button>
                                        )}

                                      {subtasks.length > 0 && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setExpandedTaskId((cur) =>
                                              cur === task.id ? null : task.id
                                            );
                                          }}
                                          className={`inline-flex items-center gap-1 rounded-[var(--radius-xs)] px-2 py-0.5 text-[11px] tabular-nums transition-colors cursor-pointer ${
                                            isExpanded
                                              ? 'bg-gray-900 text-white'
                                              : 'bg-[var(--surface-subtle)] text-gray-500 hover:text-gray-900'
                                          }`}
                                          title="展开 / 收起子任务"
                                        >
                                          <ListChecks className="w-3 h-3" />
                                          {completedSubs}/{subtasks.length}
                                        </button>
                                      )}

                                      {isCompletedView && task.is_pinned && (
                                        <span
                                          className="inline-flex items-center gap-0.5 text-[11px] text-[var(--apple-orange)]"
                                          title="来自置顶待办"
                                        >
                                          <Pin className="w-3 h-3" />
                                        </span>
                                      )}
                                      {showOriginalDate && (
                                        <span className="text-[11px] text-gray-400 bg-[var(--surface-subtle)] rounded-[var(--radius-xs)] px-1.5 py-0.5 tabular-nums">
                                          原定 {formatShortMonthDay(task.date, now)}
                                        </span>
                                      )}
                                      {completedClock && (
                                        <span
                                          className="text-[12px] font-medium text-[var(--apple-green)] tabular-nums"
                                          title={`完成时间：${new Date(task.completed_at!).toLocaleString('zh-CN', { hour12: false })}`}
                                        >
                                          {completedClock}
                                        </span>
                                      )}
                                    </div>

                                    {/* 悬浮态一体化毛玻璃操作胶囊：严格同心圆角 (10px - 4px = 6px) */}
                                    {!isCompletedView && editingTaskId !== task.id && (
                                      <div
                                        onClick={(e) => e.stopPropagation()}
                                        className={`absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-popover)] backdrop-blur-xl p-1 shadow-[var(--shadow-card)] transition-all duration-150 ${
                                          hasOpenPopover
                                            ? 'opacity-100 pointer-events-auto'
                                            : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'
                                        }`}
                                      >
                                        {!task.completed && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              startFocusForTask({ id: task.id, text: task.text })
                                            }
                                            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-xs)] transition-colors cursor-pointer ${
                                              focusedTask?.id === task.id && timerStatus !== 'idle'
                                                ? 'bg-[var(--apple-green-soft)] text-[var(--apple-green)]'
                                                : 'text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                                            }`}
                                            title="开始专注"
                                            aria-label="开始专注"
                                          >
                                            <Timer className="w-3.5 h-3.5" />
                                          </button>
                                        )}

                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedTaskId((cur) =>
                                              cur === task.id ? null : task.id
                                            )
                                          }
                                          className={`flex h-7 items-center justify-center gap-1 rounded-[var(--radius-xs)] px-1.5 transition-colors cursor-pointer ${
                                            isExpanded
                                              ? 'bg-gray-900 text-white'
                                              : 'text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                                          }`}
                                          title={
                                            subtasks.length > 0
                                              ? `子任务 (${completedSubs}/${subtasks.length})`
                                              : '拆分子任务'
                                          }
                                          aria-label="子任务"
                                        >
                                          <ListChecks className="w-3.5 h-3.5" />
                                          {subtasks.length > 0 && (
                                            <span className="text-[11px] font-medium tabular-nums">
                                              {completedSubs}/{subtasks.length}
                                            </span>
                                          )}
                                        </button>

                                        {/* 行内改日期轻气泡 */}
                                        <div className="relative">
                                          <button
                                            type="button"
                                            onClick={() => openInlineDatePopover(task.id)}
                                            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-xs)] transition-colors cursor-pointer ${
                                              inlinePopover?.kind === 'date' &&
                                              inlinePopover.taskId === task.id
                                                ? 'bg-[var(--surface-subtle)] text-gray-900'
                                                : 'text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                                            }`}
                                            title="更改日期"
                                            aria-label="更改日期"
                                          >
                                            <CalendarDays className="w-3.5 h-3.5" />
                                          </button>

                                          {inlinePopover?.kind === 'date' &&
                                            inlinePopover.taskId === task.id && (
                                              <div
                                                onClick={(e) => e.stopPropagation()}
                                                className="apple-popover animate-apple-pop absolute right-0 top-full mt-2 z-40 w-56 p-3 space-y-2.5"
                                              >
                                                <div className="text-[11px] font-medium text-gray-400">
                                                  移至日期
                                                </div>
                                                <div className="grid grid-cols-2 gap-1.5">
                                                  {quickDateOptions.map((option) => (
                                                    <button
                                                      key={option.label}
                                                      type="button"
                                                      onClick={() =>
                                                        void handleSaveTaskDate(
                                                          task.id,
                                                          option.value
                                                        )
                                                      }
                                                      className={`px-2.5 py-1.5 text-[12px] font-medium rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
                                                        taskDateInput === option.value &&
                                                        !task.is_pinned
                                                          ? 'bg-gray-900 text-white'
                                                          : 'bg-[var(--surface-subtle)] text-gray-700 hover:text-gray-900'
                                                      }`}
                                                    >
                                                      {option.label}
                                                    </button>
                                                  ))}
                                                </div>
                                                <input
                                                  type="date"
                                                  value={taskDateInput}
                                                  onChange={(e) => {
                                                    if (e.target.value) {
                                                      void handleSaveTaskDate(
                                                        task.id,
                                                        e.target.value
                                                      );
                                                    }
                                                  }}
                                                  className="apple-input h-8 py-0 text-[12px]"
                                                  aria-label="自定义日期"
                                                />
                                              </div>
                                            )}
                                        </div>

                                        {/* 行内贴标签轻气泡 */}
                                        <div className="relative">
                                          <button
                                            type="button"
                                            onClick={() => openInlineTagPopover(task)}
                                            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-xs)] transition-colors cursor-pointer ${
                                              inlinePopover?.kind === 'tag' &&
                                              inlinePopover.taskId === task.id
                                                ? 'bg-[var(--surface-subtle)] text-gray-900'
                                                : 'text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                                            }`}
                                            title="设置标签"
                                            aria-label="设置标签"
                                          >
                                            <Tag className="w-3.5 h-3.5" />
                                          </button>

                                          {inlinePopover?.kind === 'tag' &&
                                            inlinePopover.taskId === task.id && (
                                              <div
                                                onClick={(e) => e.stopPropagation()}
                                                className="apple-popover animate-apple-pop absolute right-0 top-full mt-2 z-40 w-60 p-3 space-y-2.5"
                                              >
                                                <div className="flex items-center justify-between">
                                                  <span className="text-[11px] font-medium text-gray-400">
                                                    标签
                                                  </span>
                                                  {task.tag_text && (
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        void handleSaveTag(task.id, '', '')
                                                      }
                                                      className="text-[11px] text-gray-400 hover:text-[var(--apple-red)] cursor-pointer"
                                                    >
                                                      清除标签
                                                    </button>
                                                  )}
                                                </div>

                                                {availableTags.length > 0 && (
                                                  <div className="flex flex-wrap gap-1.5">
                                                    {availableTags.slice(0, 8).map((t) => (
                                                      <button
                                                        key={t.text}
                                                        type="button"
                                                        onClick={() =>
                                                          void handleSaveTag(
                                                            task.id,
                                                            task.tag_text === t.text ? '' : t.text,
                                                            t.color
                                                          )
                                                        }
                                                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border transition-colors cursor-pointer ${
                                                          task.tag_text === t.text
                                                            ? 'border-gray-900 bg-gray-900 text-white'
                                                            : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-gray-700 hover:text-gray-900'
                                                        }`}
                                                      >
                                                        <span
                                                          className="h-1.5 w-1.5 rounded-full"
                                                          style={{ backgroundColor: t.color }}
                                                        />
                                                        {t.text}
                                                      </button>
                                                    ))}
                                                  </div>
                                                )}

                                                <div className="flex items-center gap-1.5">
                                                  <input
                                                    type="text"
                                                    value={tagDraftText}
                                                    onChange={(e) =>
                                                      setTagDraftText(e.target.value)
                                                    }
                                                    onKeyDown={(e) => {
                                                      if (isImeComposing(e)) return;
                                                      if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        void handleSaveTag(
                                                          task.id,
                                                          tagDraftText,
                                                          tagDraftColor
                                                        );
                                                      }
                                                    }}
                                                    placeholder="输入标签名，按回车保存"
                                                    className="apple-input h-8 flex-1 text-[12px]"
                                                  />
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      void handleSaveTag(
                                                        task.id,
                                                        tagDraftText,
                                                        tagDraftColor
                                                      )
                                                    }
                                                    className="apple-btn-primary h-8 px-2.5 text-[12px] shrink-0 cursor-pointer"
                                                  >
                                                    确定
                                                  </button>
                                                </div>

                                                <div className="flex flex-wrap gap-1.5 pt-0.5">
                                                  {TAG_COLORS.map((color) => (
                                                    <button
                                                      key={color}
                                                      type="button"
                                                      onClick={() => setTagDraftColor(color)}
                                                      className={`w-4 h-4 rounded-full transition-all cursor-pointer ${
                                                        tagDraftColor === color
                                                          ? 'ring-2 ring-offset-1 ring-gray-900 scale-110'
                                                          : 'hover:scale-110'
                                                      }`}
                                                      style={{ backgroundColor: color }}
                                                    />
                                                  ))}
                                                </div>
                                              </div>
                                            )}
                                        </div>

                                        {/* 行内更多轻菜单（提醒 / 置顶 / 编辑 / 删除） */}
                                        <div className="relative">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setInlinePopover((cur) =>
                                                cur?.kind === 'more' && cur.taskId === task.id
                                                  ? null
                                                  : { kind: 'more', taskId: task.id }
                                              )
                                            }
                                            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-xs)] transition-colors cursor-pointer ${
                                              inlinePopover?.kind === 'more' &&
                                              inlinePopover.taskId === task.id
                                                ? 'bg-[var(--surface-subtle)] text-gray-900'
                                                : 'text-gray-500 hover:bg-[var(--surface-subtle)] hover:text-gray-900'
                                            }`}
                                            title="更多操作"
                                            aria-label="更多操作"
                                          >
                                            <MoreHorizontal className="w-3.5 h-3.5" />
                                          </button>

                                          {inlinePopover?.kind === 'more' &&
                                            inlinePopover.taskId === task.id && (
                                              <div
                                                onClick={(e) => e.stopPropagation()}
                                                className="apple-popover animate-apple-pop absolute right-0 top-full mt-2 z-40 w-40 p-1.5"
                                              >
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setInlinePopover(null);
                                                    setActiveReminderTaskId(task.id);
                                                  }}
                                                  className="w-full flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                                                >
                                                  <Bell
                                                    className={`w-3.5 h-3.5 ${
                                                      task.reminder_type &&
                                                      task.reminder_type !== 'none'
                                                        ? 'text-[var(--apple-blue)]'
                                                        : 'text-gray-400'
                                                    }`}
                                                  />
                                                  <span className="text-gray-700">
                                                    {task.reminder_type &&
                                                    task.reminder_type !== 'none'
                                                      ? '修改提醒'
                                                      : '设置提醒'}
                                                  </span>
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    void togglePin(task.id);
                                                    setInlinePopover(null);
                                                  }}
                                                  className="w-full flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                                                >
                                                  <Pin
                                                    className={`w-3.5 h-3.5 ${
                                                      task.is_pinned
                                                        ? 'text-[var(--apple-orange)]'
                                                        : 'text-gray-400'
                                                    }`}
                                                  />
                                                  <span
                                                    className={
                                                      task.is_pinned
                                                        ? 'text-[var(--apple-orange)] font-medium'
                                                        : 'text-gray-700'
                                                    }
                                                  >
                                                    {task.is_pinned ? '取消置顶' : '置顶待办'}
                                                  </span>
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    startEditing(task.id, task.text);
                                                    setInlinePopover(null);
                                                  }}
                                                  className="w-full flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] text-gray-700 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                                                >
                                                  <Edit2 className="w-3.5 h-3.5 text-gray-400" />
                                                  修改文字
                                                </button>
                                                <div className="h-px bg-[var(--border-hairline)] my-1 mx-1" />
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    void handleDeleteTask(task.id);
                                                    setInlinePopover(null);
                                                  }}
                                                  className="w-full flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] transition-colors cursor-pointer"
                                                >
                                                  <Trash2 className="w-3.5 h-3.5" />
                                                  删除待办
                                                </button>
                                              </div>
                                            )}
                                        </div>
                                      </div>
                                    )}
                                  </div>

                                  {/* 融合在同一浮起卡片内的子任务区 */}
                                  {isExpanded && (
                                    <TaskAccordionDetail
                                      task={task}
                                      onPatchSubtasks={(id, nextSubtasks) =>
                                        patchTaskLocalAndRemote(id, { subtasks: nextSubtasks })
                                      }
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {showBackToTop && (
            <button
              type="button"
              onClick={scrollToTop}
              className="apple-popover animate-apple-pop absolute bottom-5 right-5 z-20 flex h-9 w-9 items-center justify-center !rounded-full text-gray-600 hover:bg-gray-900 hover:text-white active:scale-95 transition-all cursor-pointer"
              title="回到顶部"
              aria-label="回到顶部"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          )}

          {undoSnapshot && (
            <div className="animate-apple-toast absolute bottom-5 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 rounded-[var(--radius-lg)] bg-gray-900/95 backdrop-blur-xl text-white px-4 py-2.5 text-[13px] shadow-[var(--shadow-popover)]">
              <span className="max-w-[240px] truncate">已删除「{undoSnapshot.text}」</span>
              <button
                type="button"
                onClick={() => void handleUndoDelete()}
                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-white/15 hover:bg-white/25 px-2.5 py-1 text-[12px] font-medium text-white transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                撤销
              </button>
            </div>
          )}
        </div>

        {!rightPanelCollapsed && (
          <RightSidebar
            selectedDate={filterDate}
            onSelectDate={setFilterDate}
            highlightedDates={calendarHighlightedDates}
            modeLabel={completionFilter === 'completed' ? '按完成日期筛选' : undefined}
          />
        )}
      </div>

      {/* 右键快捷菜单（保留老习惯，改标签/日期直接唤起对应行内轻气泡） */}
      {contextMenu && contextTask && (
        <div
          className="apple-popover animate-apple-pop fixed p-1.5 w-44 z-50"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              void togglePin(contextTask.id);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <Pin
              className={`w-3.5 h-3.5 ${
                contextTask.is_pinned ? 'text-[var(--apple-orange)]' : 'text-gray-400'
              }`}
            />
            <span className={contextTask.is_pinned ? 'text-[var(--apple-orange)] font-medium' : 'text-gray-700'}>
              {contextTask.is_pinned ? '取消置顶' : '置顶待办'}
            </span>
          </button>

          <button
            onClick={() => {
              openInlineTagPopover(contextTask);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] text-gray-700 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <Tag className="w-3.5 h-3.5 text-gray-400" />
            更改标签
          </button>

          <button
            onClick={() => {
              openInlineDatePopover(contextTask.id);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] text-gray-700 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <CalendarDays className="w-3.5 h-3.5 text-gray-400" />
            更改日期
          </button>

          <div className="h-px bg-[var(--border-hairline)] my-1 mx-1.5" />

          <button
            onClick={() => {
              startEditing(contextTask.id, contextTask.text);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] text-gray-700 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <Edit2 className="w-3.5 h-3.5 text-gray-400" />
            修改文字
          </button>
          <button
            onClick={() => {
              void handleDeleteTask(contextTask.id);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除待办
          </button>
        </div>
      )}

      {/* AI Extract Modal */}
      <AiExtractModal
        isOpen={isAiExtractOpen}
        onClose={() => setIsAiExtractOpen(false)}
        existingTags={availableTags.map((t) => t.text)}
        todayDateInput={todayDateInput}
        onImported={async () => {
          await fetchTasks();
          notifyTasksChanged();
        }}
      />

      {/* Reminder Modal */}
      {activeReminderTask && (
        <ReminderModal
          key={activeReminderTask.id}
          isOpen={true}
          onClose={() => setActiveReminderTaskId(null)}
          initialData={activeReminderTask}
          onSave={(data) => void handleSaveReminder(activeReminderTask.id, data)}
        />
      )}
    </div>
  );
}
