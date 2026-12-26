'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Check,
  LayoutList,
  Library,
  Loader2,
  NotebookText,
  Plug,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
} from 'lucide-react';
import type { BrainLayer, RecallResultItem } from '@/lib/brain/types';
import { openContextConnectModal } from '@/components/context/ContextConnectModal';
import { openSettingsModal } from '@/components/settings/SettingsModal';
import { openAppUpdater } from '@/lib/updater';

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
  brain: '记忆',
  notes: '笔记',
  kb: '知识库',
  tasks: '待办',
  sessions: '对话',
};

function layerToRoute(item: RecallResultItem): string {
  switch (item.layer) {
    case 'brain':
      return '/context';
    case 'notes':
      return `/notes?noteId=${encodeURIComponent(item.id)}`;
    case 'kb':
      return '/knowledge';
    case 'tasks':
      return '/';
    case 'sessions':
      return `/context?sessions=1&sessionId=${encodeURIComponent(item.id)}`;
  }
}

export const OPEN_NOTE_EVENT = 'newmind:open-note';

export default function CommandPalette() {
  const router = useRouter();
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
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (k === 'k' || k === 'o')) {
        e.preventDefault();
        setOpen((prev) => {
          const next = !prev;
          if (!next) {
            setMode('search');
            setQuery('');
            setFeedback(null);
          }
          return next;
        });
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== 'search') return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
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
          setHits(Array.isArray(data.items) ? data.items : []);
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
        hint: '直接写入今天的待办清单',
        icon: Plus,
        keywords: '待办 task todo 新建',
        run: () => setMode('quick_task'),
      },
      {
        id: 'go_tasks',
        label: '前往今日待办',
        hint: '管理今天的任务与专注计时',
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
        hint: '沉浸式白纸写作空间',
        icon: NotebookText,
        keywords: '笔记 notes markdown 写作',
        run: () => {
          router.push('/notes');
          close();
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
          close();
        },
      },
      {
        id: 'go_context',
        label: '前往 AI 连接',
        hint: '查看外部 AI 连接状态与权限',
        icon: Radar,
        keywords: 'ai 连接 上下文 context mcp',
        run: () => {
          router.push('/context');
          close();
        },
      },
      {
        id: 'go_sessions',
        label: '浏览本机 AI 对话',
        hint: '回顾整理好的历史 AI 聊天记录',
        icon: Sparkles,
        keywords: '对话 会话 sessions ai 历史',
        run: () => {
          router.push('/context?sessions=1');
          close();
        },
      },
      {
        id: 'go_connect',
        label: '接入外部 AI',
        hint: '复制一句话连接 Claude Code / Cursor / Codex',
        icon: Plug,
        keywords: '接入 mcp connect 连接',
        run: () => {
          close();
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
          close();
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
          close();
          openAppUpdater(true);
        },
      },
    ],
    [router, close]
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
      close();
    },
    [router, close]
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
      const today = new Date().toISOString().slice(0, 10);
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: val, date: today }),
      });
      if (!res.ok) throw new Error('新增待办失败');
      setFeedback('已添加至今日待办');
      setQuickInput('');
      window.setTimeout(close, 900);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/35 backdrop-blur-[2px] pt-[12vh] px-4"
      onClick={close}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-2xl overflow-hidden flex flex-col max-h-[70vh]"
      >
        {mode === 'search' ? (
          <>
            <div className="flex items-center gap-2.5 px-4 h-12 border-b border-[var(--border-hairline)] shrink-0">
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
                placeholder="搜索待办、笔记、知识库、AI 对话，或选择快捷操作..."
                className="flex-1 bg-transparent text-[13.5px] text-gray-900 placeholder:text-gray-400 focus:outline-none"
              />
              <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-gray-400">
                ESC
              </kbd>
            </div>

            {feedback && (
              <div className="px-4 py-2 bg-emerald-500/10 text-[12px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 shrink-0">
                <Check className="h-3.5 w-3.5" />
                {feedback}
              </div>
            )}

            <div className="flex-1 overflow-y-auto py-1.5">
              {hits.length > 0 && (
                <div className="pb-1">
                  <div className="px-4 py-1 text-[10.5px] font-medium text-gray-400">
                    搜索结果 ({hits.length})
                  </div>
                  {hits.map((item, idx) => {
                    const active = selectedIdx === idx;
                    return (
                      <button
                        key={`${item.layer}-${item.id}`}
                        type="button"
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={() => openHit(item)}
                        className={`w-full text-left px-4 py-2 flex items-start justify-between gap-3 transition-colors ${
                          active ? 'bg-[var(--surface-sidebar-active)]' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-gray-500 shrink-0">
                              {LAYER_BADGE[item.layer]}
                            </span>
                            <span className="text-[12.5px] font-medium text-gray-900 truncate">
                              {item.title}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11.5px] text-gray-400 truncate">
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
                <div>
                  <div className="px-4 py-1 text-[10.5px] font-medium text-gray-400">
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
                        disabled={submitting}
                        onMouseEnter={() => setSelectedIdx(flatIdx)}
                        onClick={() => void act.run()}
                        className={`w-full text-left px-4 py-2 flex items-center justify-between gap-3 transition-colors ${
                          active ? 'bg-[var(--surface-sidebar-active)]' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon className="h-4 w-4 text-gray-400 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-gray-900 truncate">
                              {act.label}
                            </div>
                            <div className="text-[11px] text-gray-400 truncate">{act.hint}</div>
                          </div>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-gray-300 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="px-4 py-2 border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 flex items-center justify-between text-[10.5px] font-mono text-gray-400 shrink-0">
              <span>↑/↓ 选择 · Enter 执行</span>
              <span>⌘K 随时呼出</span>
            </div>
          </>
        ) : (
          <form onSubmit={handleQuickSubmit} className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-gray-900">
                快速新增今日待办
              </span>
              <button
                type="button"
                onClick={() => setMode('search')}
                className="text-[11.5px] text-gray-400 hover:text-gray-900"
              >
                返回搜索
              </button>
            </div>
            <input
              ref={inputRef}
              value={quickInput}
              onChange={(e) => setQuickInput(e.target.value)}
              placeholder="输入今天要完成的事..."
              className="apple-input h-10 text-[13px]"
            />
            {feedback && (
              <div className="text-[12px] text-emerald-600 dark:text-emerald-400">{feedback}</div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                className="apple-btn-secondary h-8 px-3 text-[12px]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting || !quickInput.trim()}
                className="apple-btn-primary h-8 px-4 text-[12px]"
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
