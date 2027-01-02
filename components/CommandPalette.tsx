'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Check,
  LayoutList,
  Layers,
  Library,
  Lightbulb,
  Loader2,
  NotebookText,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
} from 'lucide-react';
import type { BrainLayer, RecallResultItem } from '@/lib/brain/types';
import { openContextConnectModal } from '@/components/context/ContextConnectModal';
import { openSettingsModal } from '@/components/settings/SettingsModal';
import { openAppUpdater } from '@/lib/updater';
import { formatTaskGroupDate } from '@/lib/taskDates';
import { notifyTasksChanged } from '@/lib/notifications';
import { isImeComposing } from '@/lib/ime';
import { registerOverlayEscape } from '@/lib/overlay-stack';
import { usePomodoroActions } from '@/components/PomodoroProvider';

export const OPEN_COMMAND_PALETTE_EVENT = 'newmind:open-command-palette';

export function openCommandPalette() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT));
}

type QuickAction = {
  id: string;
  label: string;
  hint: string;
  icon: typeof Sparkles;
  keywords: string;
  run: () => void | Promise<void>;
};

const LAYER_BADGE: Record<BrainLayer, string> = {
  notes: '笔记',
  ideas: '灵感',
  kb: '知识库',
  tasks: '待办',
  sessions: '对话',
};

function layerToRoute(item: RecallResultItem): string {
  if (item.open_url) {
    try {
      const u = new URL(item.open_url, 'http://127.0.0.1');
      return `${u.pathname}${u.search}`;
    } catch {
      if (item.open_url.startsWith('/')) return item.open_url;
    }
  }
  switch (item.layer) {
    case 'notes':
      return `/notes?noteId=${encodeURIComponent(item.id)}`;
    case 'ideas':
      return `/ideas?mode=${item.kind === 'diagram' ? 'diagram' : 'sketch'}&id=${encodeURIComponent(item.id)}`;
    case 'kb':
      return `/knowledge?docId=${encodeURIComponent(item.id)}`;
    case 'tasks':
      return `/?taskId=${encodeURIComponent(item.id)}`;
    case 'sessions':
      return `/context?sessions=1&sessionId=${encodeURIComponent(item.id)}`;
  }
}

export const OPEN_NOTE_EVENT = 'newmind:open-note';

const QUERY_CACHE_TTL_MS = 15_000;
const QUERY_CACHE_MAX = 30;
const commandPaletteQueryCache = new Map<string, { items: RecallResultItem[]; cachedAt: number }>();

function getCachedRecallHits(queryKey: string): RecallResultItem[] | null {
  const entry = commandPaletteQueryCache.get(queryKey);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > QUERY_CACHE_TTL_MS) {
    commandPaletteQueryCache.delete(queryKey);
    return null;
  }
  commandPaletteQueryCache.delete(queryKey);
  commandPaletteQueryCache.set(queryKey, entry);
  return entry.items;
}

function setCachedRecallHits(queryKey: string, items: RecallResultItem[]): void {
  commandPaletteQueryCache.delete(queryKey);
  commandPaletteQueryCache.set(queryKey, { items, cachedAt: Date.now() });
  if (commandPaletteQueryCache.size > QUERY_CACHE_MAX) {
    const oldest = commandPaletteQueryCache.keys().next().value;
    if (oldest !== undefined) commandPaletteQueryCache.delete(oldest);
  }
}

export default function CommandPalette() {
  const router = useRouter();
  const { closeFocusOverlay } = usePomodoroActions();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'search' | 'quick_task'>('search');
  const [quickInput, setQuickInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<RecallResultItem[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setMode('search');
    setQuery('');
    setQuickInput('');
    setHits([]);
    setFeedback(null);
  }, []);

  const closeAndMinimizeFocus = useCallback(() => {
    close();
    closeFocusOverlay();
  }, [close, closeFocusOverlay]);

  useEffect(() => {
    const onOpenEvent = () => {
      setOpen(true);
      setMode('search');
      setSelectedIdx(0);
    };
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpenEvent);
    return () => window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpenEvent);
  }, []);

  // 全局 ⌘K / Ctrl+K（兼容 ⌘O）统一呼出
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (k === 'k' || k === 'o')) {
        e.preventDefault();
        setOpen((prev) => {
          const next = !prev;
          if (!next) {
            setMode('search');
            setQuery('');
            setQuickInput('');
            setHits([]);
            setFeedback(null);
          }
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    return registerOverlayEscape(() => {
      close();
    });
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== 'search') return;
    const activeEl = document.querySelector('[data-cp-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [open, mode, selectedIdx]);

  useEffect(() => {
    if (!open || mode !== 'search') return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setSearching(false);
      return;
    }

    const cacheKey = trimmed.toLowerCase();
    const cached = getCachedRecallHits(cacheKey);
    if (cached) {
      setHits(cached);
      setSelectedIdx(0);
      setSearching(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setSearching(true);
        const res = await fetch('/api/brain/recall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: trimmed, mode: 'fast', limit: 8 }),
          signal: controller.signal,
        });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) {
          const items = Array.isArray(data.items) ? (data.items as RecallResultItem[]) : [];
          setCachedRecallHits(cacheKey, items);
          setHits(items);
          setSelectedIdx(0);
        }
      } catch {
        // ignore abort
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 60);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, mode, query]);

  const actions: QuickAction[] = useMemo(
    () => [
      {
        id: 'new_task',
        label: '快速新增今日待办',
        hint: '直接添加到今日待办',
        icon: Plus,
        keywords: '待办 task todo 新建',
        run: () => setMode('quick_task'),
      },
      {
        id: 'go_tasks',
        label: '前往今日待办',
        hint: '管理今日待办与专注计时',
        icon: LayoutList,
        keywords: '今日 待办 tasks home',
        run: () => {
          router.push('/');
          close();
        },
      },
      {
        id: 'go_notes',
        label: '前往笔记',
        hint: '记录与整理笔记',
        icon: NotebookText,
        keywords: '笔记 notes markdown 写作',
        run: () => {
          router.push('/notes');
          close();
        },
      },
      {
        id: 'go_ideas',
        label: '前往灵感',
        hint: '手绘白板与思维图表',
        icon: Lightbulb,
        keywords: '灵感 白板 手绘 思维 流程图 架构图 草图 画布 ideas',
        run: () => {
          router.push('/ideas');
          closeAndMinimizeFocus();
        },
      },
      {
        id: 'go_kb',
        label: '前往知识库',
        hint: '本地资料阅读与智能问答',
        icon: Library,
        keywords: '知识库 kb pdf 文档 资料',
        run: () => {
          router.push('/knowledge');
          closeAndMinimizeFocus();
        },
      },
      {
        id: 'go_context',
        label: '前往上下文',
        hint: '查看本地上下文与外部 AI 权限',
        icon: Layers,
        keywords: '上下文 context ai 连接 mcp',
        run: () => {
          router.push('/context');
          closeAndMinimizeFocus();
        },
      },
      {
        id: 'go_sessions',
        label: '查看 AI 对话记录',
        hint: '回顾已整理的历史 AI 对话',
        icon: Sparkles,
        keywords: '对话 会话 sessions ai 历史',
        run: () => {
          router.push('/context?sessions=1');
          closeAndMinimizeFocus();
        },
      },
      {
        id: 'go_connect',
        label: '接入外部 AI',
        hint: '连接 Claude Code、Cursor、Codex 等外部 AI',
        icon: Plug,
        keywords: '接入 mcp connect 连接',
        run: () => {
          closeAndMinimizeFocus();
          openContextConnectModal();
        },
      },
      {
        id: 'go_settings',
        label: '打开设置',
        hint: 'AI 模型、授权、数据备份与软件更新',
        icon: Settings,
        keywords: '设置 settings 模型 backup 授权',
        run: () => {
          closeAndMinimizeFocus();
          openSettingsModal('models');
        },
      },
      {
        id: 'check_update',
        label: '检查软件更新',
        hint: '检测 NewMind 桌面端新版本',
        icon: RefreshCw,
        keywords: '更新 update upgrade 版本 version',
        run: () => {
          closeAndMinimizeFocus();
          openAppUpdater(true);
        },
      },
    ],
    [router, closeAndMinimizeFocus]
  );

  const filteredActions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) =>
      `${a.label} ${a.hint} ${a.keywords}`.toLowerCase().includes(q)
    );
  }, [actions, query]);

  const combinedCount = hits.length + filteredActions.length;

  const openHit = useCallback(
    (hit: RecallResultItem) => {
      if (hit.layer === 'notes') {
        window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT, { detail: { noteId: hit.id } }));
      }
      router.push(layerToRoute(hit));
      closeAndMinimizeFocus();
    },
    [router, closeAndMinimizeFocus]
  );

  const executeSelected = () => {
    if (selectedIdx < hits.length) {
      const hit = hits[selectedIdx];
      if (hit) {
        openHit(hit);
      }
      return;
    }
    const act = filteredActions[selectedIdx - hits.length];
    if (act) void act.run();
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = quickInput.trim();
    if (!val) return;
    setSubmitting(true);
    try {
      const todayLabel = formatTaskGroupDate(new Date());
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: val, date: todayLabel }),
      });
      if (!res.ok) throw new Error('添加待办失败，请稍后重试');
      notifyTasksChanged();
      setFeedback('已添加到今日待办');
      setQuickInput('');
      window.setTimeout(close, 900);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '添加失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/28 backdrop-blur-[3px] pt-[12vh] px-4 animate-apple-backdrop"
      onClick={close}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="apple-popover animate-apple-sheet w-full max-w-[580px] rounded-[var(--radius-xl)] overflow-hidden flex flex-col max-h-[70vh]"
      >
        {mode === 'search' ? (
          <>
            <div className="flex items-center gap-3 px-4 h-[52px] border-b border-[var(--border-hairline)] shrink-0">
              {searching ? (
                <Loader2 className="h-4 w-4 text-gray-400 animate-spin shrink-0" />
              ) : (
                <Search className="h-4 w-4 text-gray-400 shrink-0" />
              )}
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIdx(0);
                }}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSelectedIdx((i) => (combinedCount > 0 ? (i + 1) % combinedCount : 0));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSelectedIdx((i) =>
                      combinedCount > 0 ? (i - 1 + combinedCount) % combinedCount : 0
                    );
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    executeSelected();
                  }
                }}
                placeholder="搜索待办、笔记、灵感、知识库，或输入操作..."
                className="flex-1 bg-transparent text-[14px] text-gray-900 placeholder:text-gray-400 focus:outline-none"
              />
              <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-gray-400">
                ESC
              </kbd>
            </div>

            {feedback && (
              <div
                className={`px-4 py-2 text-[12px] flex items-center gap-1.5 shrink-0 ${
                  /(失败|错误|无法|未|超时|请先)/.test(feedback)
                    ? 'bg-[var(--apple-red-soft)] text-[var(--apple-red)]'
                    : 'bg-[var(--apple-green-soft)] text-[var(--apple-green)]'
                }`}
              >
                <Check className="h-3.5 w-3.5" />
                {feedback}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {hits.length > 0 && (
                <div className="space-y-0.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-gray-400 tracking-[0.01em]">
                    搜索结果 ({hits.length})
                  </div>
                  {hits.map((item, idx) => {
                    const active = selectedIdx === idx;
                    return (
                      <button
                        key={`${item.layer}-${item.id}`}
                        type="button"
                        data-cp-active={active ? 'true' : undefined}
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={() => openHit(item)}
                        className={`w-full text-left px-2.5 py-2 rounded-[var(--radius-sm)] flex items-start justify-between gap-3 transition-colors cursor-pointer ${
                          active ? 'bg-[var(--surface-sidebar-active)]' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-gray-500 shrink-0">
                              {LAYER_BADGE[item.layer]}
                            </span>
                            <span className="text-[13px] font-medium text-gray-900 truncate">
                              {item.title}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12px] text-gray-400 truncate">
                            {item.snippet}
                          </p>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-gray-400 shrink-0 mt-1" />
                      </button>
                    );
                  })}
                </div>
              )}

              {filteredActions.length > 0 && (
                <div className="space-y-0.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-gray-400 tracking-[0.01em]">
                    快捷操作
                  </div>
                  {filteredActions.map((act, idx) => {
                    const flatIdx = hits.length + idx;
                    const active = selectedIdx === flatIdx;
                    const Icon = act.icon;
                    return (
                      <button
                        key={act.id}
                        type="button"
                        data-cp-active={active ? 'true' : undefined}
                        disabled={submitting}
                        onMouseEnter={() => setSelectedIdx(flatIdx)}
                        onClick={() => void act.run()}
                        className={`w-full text-left px-2.5 py-2 rounded-[var(--radius-sm)] flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                          active ? 'bg-[var(--surface-sidebar-active)]' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              active ? 'text-gray-900 icon-active' : 'text-gray-400'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-gray-900 truncate">
                              {act.label}
                            </div>
                            <div className="text-[12px] text-gray-400 truncate">{act.hint}</div>
                          </div>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-gray-300 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 flex items-center justify-between text-[11px] font-mono text-gray-400 shrink-0">
              <span>↑/↓ 选择 · 回车确认</span>
              <span>⌘K 随时呼出</span>
            </div>
          </>
        ) : (
          <form onSubmit={handleQuickSubmit} className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
                快速新增今日待办
              </span>
              <button
                type="button"
                onClick={() => setMode('search')}
                className="text-[12px] text-gray-400 hover:text-gray-900 transition-colors cursor-pointer"
              >
                返回搜索
              </button>
            </div>
            <input
              ref={inputRef}
              value={quickInput}
              onChange={(e) => setQuickInput(e.target.value)}
              placeholder="输入今天要完成的事..."
              className="apple-input h-10 text-[14px]"
            />
            {feedback && (
              <div className="text-[12px] text-[var(--apple-green)]">{feedback}</div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                className="apple-btn-secondary h-8 px-3 text-[13px]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting || !quickInput.trim()}
                className="apple-btn-primary h-8 px-4 text-[13px]"
              >
                {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
