'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity,
  ArrowRight,
  Check,
  Database,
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
  Shield,
  Sparkles,
} from 'lucide-react';
import type { BrainLayer, RecallResultItem } from '@/lib/brain/types';
import { openContextConnectModal } from '@/components/context/ContextConnectModal';
import { openAppUpdater } from '@/lib/updater';
import { openContextAccessModal } from '@/components/context/ContextAccessModal';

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
  sessions: '会话',
};

function layerToRoute(item: RecallResultItem): string {
  switch (item.layer) {
    case 'brain':
      return '/context';
    case 'notes':
      return '/notes';
    case 'kb':
      return '/knowledge';
    case 'tasks':
      return '/';
    case 'sessions':
      return `/context?sessions=1&sessionId=${encodeURIComponent(item.id)}`;
  }
}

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

  // 全局 ⌘K / Ctrl+K 呼出（保留 ⌘⇧K 给工作台/Context 切换）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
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

  // 防抖全脑 FTS5 极速检索（fast 模式亚毫秒本地倒排 + AbortController 取消过期请求）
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
        hint: '直接写入今日待办列表',
        icon: Plus,
        keywords: '待办 task todo 新建',
        run: () => setMode('quick_task'),
      },
      {
        id: 'scan_sessions',
        label: '扫描本机 AI 对话',
        hint: '扫描 14 端本机对话并刷新 FTS5 全文索引',
        icon: Database,
        keywords: '扫描 对话 会话 sessions scan sync',
        run: async () => {
          setSubmitting(true);
          try {
            const res = await fetch('/api/brain/sessions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'scan' }),
            });
            const j = await res.json().catch(() => null);
            setFeedback(
              res.ok
                ? `扫描完成：共 ${j?.discovered ?? 0} 段对话`
                : '请先激活 Pro 或开启 14 天试用'
            );
          } finally {
            setSubmitting(false);
          }
        },
      },
      {
        id: 'go_sessions',
        label: '浏览本机 AI 会话',
        hint: '查看 14 端本机 AI 聊天记录',
        icon: Sparkles,
        keywords: '对话 会话 sessions ai',
        run: () => {
          router.push('/context?sessions=1');
          close();
        },
      },
      {
        id: 'go_tasks',
        label: '前往今日待办',
        hint: '工作台首页',
        icon: LayoutList,
        keywords: '今日 待办 tasks home',
        run: () => {
          router.push('/');
          close();
        },
      },
      {
        id: 'go_notes',
        label: '前往双链笔记',
        hint: 'Obsidian 风格写作',
        icon: NotebookText,
        keywords: '笔记 notes markdown',
        run: () => {
          router.push('/notes');
          close();
        },
      },
      {
        id: 'go_kb',
        label: '前往知识库',
        hint: '外部资料解析与查询',
        icon: Library,
        keywords: '知识库 kb pdf 文档',
        run: () => {
          router.push('/knowledge');
          close();
        },
      },
      {
        id: 'go_context',
        label: '前往上下文网关',
        hint: '四源实时全文索引与统一 MCP 出口',
        icon: Activity,
        keywords: '上下文 网关 context lake gateway mcp 概览',
        run: () => {
          router.push('/context');
          close();
        },
      },
      {
        id: 'go_connect',
        label: '接入外部 AI（MCP）',
        hint: 'Claude Code / Cursor / Antigravity / Codex',
        icon: Plug,
        keywords: '接入 mcp hook connect',
        run: () => {
          close();
          openContextConnectModal();
        },
      },
      {
        id: 'go_access_policy',
        label: 'MCP 权限管控与熔断设置',
        hint: '全局只读 / 数据源与项目隔离 / 出站脱敏',
        icon: Shield,
        keywords: '权限 管控 安全 熔断 只读 脱敏 access policy mcp',
        run: () => {
          close();
          openContextAccessModal();
        },
      },
      {
        id: 'go_observe',
        label: '查看 MCP 调用记录',
        hint: '查看外部 AI 检索追踪与后台状态',
        icon: Radar,
        keywords: '记录 观测 observe daemon 调用',
        run: () => {
          router.push('/context?observe=1');
          close();
        },
      },
      {
        id: 'go_settings',
        label: '前往设置与模型池',
        hint: '供应商池、14 天试用与快照备份',
        icon: Settings,
        keywords: '设置 settings 模型 pool backup',
        run: () => {
          router.push('/settings');
          close();
        },
      },
      {
        id: 'check_update',
        label: '检查软件更新',
        hint: '检测 NewMind 桌面端新版本并自动升级',
        icon: RefreshCw,
        keywords: '更新 update upgrade 版本 version 自动更新',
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
    if (!q) return actions.slice(0, 8);
    return actions.filter((a) =>
      `${a.label} ${a.hint} ${a.keywords}`.toLowerCase().includes(q)
    );
  }, [actions, query]);

  const combinedCount = hits.length + filteredActions.length;

  const executeSelected = () => {
    if (selectedIdx < hits.length) {
      const hit = hits[selectedIdx];
      if (hit) {
        router.push(layerToRoute(hit));
        close();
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
                placeholder="搜上下文（AI 会话 / 笔记 / 知识库 / 待办）或输入快捷动作..."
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
                  <div className="px-4 py-1 text-[10.5px] font-medium uppercase tracking-[0.05em] text-gray-400">
                    全脑命中 ({hits.length})
                  </div>
                  {hits.map((item, idx) => {
                    const active = selectedIdx === idx;
                    return (
                      <button
                        key={`${item.layer}-${item.id}`}
                        type="button"
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={() => {
                          router.push(layerToRoute(item));
                          close();
                        }}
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
                  <div className="px-4 py-1 text-[10.5px] font-medium uppercase tracking-[0.05em] text-gray-400">
                    快捷动作与跳转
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
              <span>⌘K 呼出命令面板</span>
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
