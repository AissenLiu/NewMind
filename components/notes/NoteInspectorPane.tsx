'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckSquare,
  Copy,
  FilePlus2,
  GitBranch,
  Link2,
  ListChecks,
  ListTree,
  Loader2,
  Plus,
  Sparkles,
  Wand2,
} from 'lucide-react';
import {
  extractOutline,
  formatLocalDateYmd,
  type NoteDetail,
  type NoteGraphData,
  type NoteGraphNode,
} from '@/lib/notes';
import { formatTaskGroupDate, parseTaskGroupDate } from '@/lib/taskDates';
import NoteGraphView from '@/components/notes/NoteGraphView';

export type InspectorTab = 'outline' | 'links' | 'tasks' | 'ai';

type FocusflowTask = {
  id: string;
  text: string;
  completed: boolean;
  date: string;
  tag_text?: string | null;
};

type ExtractedTask = {
  text: string;
  dateValue: string;
  dateLabel: string;
  tag_text: string;
  subtasks: string[];
};

type NoteInspectorPaneProps = {
  note: NoteDetail | null;
  draftContent: string;
  selectedText: string;
  localGraph: NoteGraphData;
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  onJumpToLine: (line: number) => void;
  onOpenNoteById: (id: string) => void;
  onOpenOrCreateTitle: (title: string) => void;
  onInsertIntoNote: (markdown: string) => void;
  onReplaceSelectionOrContent?: (markdown: string) => void;
};

export default function NoteInspectorPane({
  note,
  draftContent,
  selectedText,
  localGraph,
  activeTab,
  onChangeTab,
  onJumpToLine,
  onOpenNoteById,
  onOpenOrCreateTitle,
  onInsertIntoNote,
}: NoteInspectorPaneProps) {
  const outline = useMemo(() => extractOutline(draftContent), [draftContent]);

  // Focusflow daily tasks state
  const targetDateYmd = note?.daily_date || formatLocalDateYmd(new Date());
  const targetDateLabel = useMemo(() => {
    const parsed = parseTaskGroupDate(targetDateYmd) ?? new Date();
    return formatTaskGroupDate(parsed);
  }, [targetDateYmd]);

  const [tasks, setTasks] = useState<FocusflowTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);

  const loadTasks = useCallback(async () => {
    try {
      setTasksLoading(true);
      const res = await fetch('/api/tasks');
      if (!res.ok) return;
      const groups = (await res.json()) as Array<{ date?: string; tasks?: FocusflowTask[] }>;
      if (Array.isArray(groups)) {
        const flat = groups.flatMap((g) => (Array.isArray(g?.tasks) ? g.tasks : []));
        const seen = new Set<string>();
        const matching: FocusflowTask[] = [];
        for (const t of flat) {
          if (!t?.id || seen.has(t.id)) continue;
          if (t.date === targetDateLabel) {
            seen.add(t.id);
            matching.push(t);
          }
        }
        setTasks(matching);
      }
    } catch {
      // ignore
    } finally {
      setTasksLoading(false);
    }
  }, [targetDateLabel]);

  useEffect(() => {
    if (activeTab === 'tasks') {
      void loadTasks();
    }
  }, [activeTab, loadTasks]);

  const toggleTask = async (task: FocusflowTask) => {
    const nextCompleted = !task.completed;
    setTasks((prev) =>
      prev.map((t) => (t.id === task.id ? { ...t, completed: nextCompleted } : t))
    );
    try {
      await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: nextCompleted }),
      });
    } catch {
      void loadTasks();
    }
  };

  const insertTasksSnapshot = () => {
    if (tasks.length === 0) return;
    const lines = [
      `\n### ${targetDateYmd} 待办清单`,
      ...tasks.map((t) => `- [${t.completed ? 'x' : ' '}] ${t.text}`),
      '',
    ].join('\n');
    onInsertIntoNote(lines);
  };

  // AI Assistant state
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [aiError, setAiError] = useState('');
  const [aiOutput, setAiOutput] = useState('');
  const [copiedAi, setCopiedAi] = useState(false);
  const [extractedTasks, setExtractedTasks] = useState<ExtractedTask[]>([]);
  const [selectedExtracted, setSelectedExtracted] = useState<Set<number>>(new Set());
  const [importingTasks, setImportingTasks] = useState(false);
  const [importedBanner, setImportedBanner] = useState('');

  const runNoteAi = async (action: 'summarize' | 'polish' | 'continue' | 'outline') => {
    if (!note) return;
    try {
      setAiBusy(action);
      setAiError('');
      setAiOutput('');
      setExtractedTasks([]);
      setImportedBanner('');

      const res = await fetch('/api/notes/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          title: note.title,
          content: draftContent,
          selection: selectedText,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'AI 处理失败');
      setAiOutput(String(data.result || ''));
    } catch (e) {
      setAiError(e instanceof Error ? e.message : 'AI 处理失败');
    } finally {
      setAiBusy(null);
    }
  };

  const runExtractTasks = async () => {
    if (!note) return;
    try {
      setAiBusy('extract');
      setAiError('');
      setAiOutput('');
      setExtractedTasks([]);
      setImportedBanner('');

      const rawText = (selectedText || draftContent).trim();
      if (!rawText) throw new Error('笔记正文为空，无法提取待办');

      const res = await fetch('/api/ai/extract-tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText: `笔记标题：${note.title}\n\n${rawText}`,
          todayDate: formatLocalDateYmd(new Date()),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '提取待办失败');
      const items = (Array.isArray(data?.tasks) ? data.tasks : []) as ExtractedTask[];
      if (items.length === 0) {
        setAiError('未从当前笔记中识别出明确的待办事项');
        return;
      }
      setExtractedTasks(items);
      setSelectedExtracted(new Set(items.map((_, i) => i)));
    } catch (e) {
      setAiError(e instanceof Error ? e.message : '提取待办失败');
    } finally {
      setAiBusy(null);
    }
  };

  const commitExtractedTasks = async () => {
    const picked = extractedTasks.filter((_, idx) => selectedExtracted.has(idx));
    if (picked.length === 0) return;
    try {
      setImportingTasks(true);
      for (const item of picked) {
        const newId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await fetch('/api/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: newId,
            text: item.text,
            date: item.dateLabel,
            tag_text: item.tag_text || null,
            subtasks: item.subtasks.map((st, idx) => ({
              id: `${newId}-sub-${idx}`,
              text: st,
              completed: false,
            })),
          }),
        });
      }
      setImportedBanner(`已成功添加 ${picked.length} 条待办到「我的任务」`);
      setExtractedTasks([]);
      setSelectedExtracted(new Set());
      void loadTasks();
    } catch {
      setAiError('写入待办失败，请重试');
    } finally {
      setImportingTasks(false);
    }
  };

  const handleOpenGraphNode = (node: NoteGraphNode) => {
    if (node.exists) {
      onOpenNoteById(node.id);
    } else {
      onOpenOrCreateTitle(node.title);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--surface-inspector)]">
      {/* 顶部标签切换 */}
      <div className="flex h-11 shrink-0 items-center border-b border-[var(--border-hairline)] px-2">
        <div className="apple-segment grid w-full grid-cols-4 text-[11px]">
          {(
            [
              { key: 'outline', label: '大纲', icon: ListTree },
              { key: 'links', label: '双链', icon: Link2 },
              { key: 'tasks', label: '待办', icon: ListChecks },
              { key: 'ai', label: 'AI', icon: Sparkles },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onChangeTab(item.key)}
                className={`inline-flex items-center justify-center gap-1 rounded-[8px] py-1 font-medium transition-all ${
                  activeTab === item.key
                    ? 'apple-segment-active'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!note ? (
          <div className="py-10 text-center text-[12px] text-gray-400">打开一篇笔记以查看检视信息</div>
        ) : activeTab === 'outline' ? (
          <div className="space-y-1">
            <div className="px-1 pb-1.5 text-[11px] font-medium text-gray-400">
              文档大纲（{outline.length}）
            </div>
            {outline.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-hairline)] p-4 text-center text-[12px] text-gray-400">
                使用 <code className="rounded bg-[var(--surface-subtle)] px-1">## 标题</code> 即可自动生成结构目录
              </div>
            ) : (
              outline.map((item, idx) => (
                <button
                  key={`${item.line}-${idx}`}
                  type="button"
                  onClick={() => onJumpToLine(item.line)}
                  style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                  className="flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-[12.5px] text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors"
                >
                  <span className="text-[10px] font-mono text-gray-400">H{item.level}</span>
                  <span className="min-w-0 flex-1 truncate">{item.text}</span>
                </button>
              ))
            )}
          </div>
        ) : activeTab === 'links' ? (
          <div className="space-y-4">
            {/* 局部关系图谱 */}
            <div>
              <div className="mb-1.5 flex items-center justify-between px-0.5 text-[11px] font-medium text-gray-400">
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="h-3 w-3" />
                  局部关系图谱
                </span>
                <span className="tabular-nums">{localGraph.nodes.length} 节点</span>
              </div>
              <div className="h-44 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
                <NoteGraphView
                  data={localGraph}
                  activeNoteId={note.id}
                  compact
                  onOpenNote={handleOpenGraphNode}
                />
              </div>
            </div>

            {/* 反向链接 */}
            <div className="space-y-1.5">
              <div className="px-0.5 text-[11px] font-medium text-gray-400">
                反向链接（{note.backlinks.length}）
              </div>
              {note.backlinks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-4 text-center text-[11.5px] text-gray-400">
                  暂无其他笔记引用「{note.title}」
                </div>
              ) : (
                note.backlinks.map((bl) => (
                  <button
                    key={bl.source_id}
                    type="button"
                    onClick={() => onOpenNoteById(bl.source_id)}
                    className="flex w-full flex-col gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-2.5 text-left transition-colors hover:border-[var(--border-control)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-gray-900">
                        {bl.source_title}
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                    </div>
                    {bl.context_snippet && (
                      <p className="line-clamp-2 text-[11px] leading-4 text-gray-500">
                        {bl.context_snippet}
                      </p>
                    )}
                  </button>
                ))
              )}
            </div>

            {/* 出链 */}
            <div className="space-y-1.5">
              <div className="px-0.5 text-[11px] font-medium text-gray-400">
                出链引用（{note.outgoing_links.length}）
              </div>
              {note.outgoing_links.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-4 text-center text-[11.5px] text-gray-400">
                  输入 <code className="rounded bg-[var(--surface-subtle)] px-1">[[笔记名]]</code> 建立双向链接
                </div>
              ) : (
                <div className="space-y-1">
                  {note.outgoing_links.map((ol) => (
                    <button
                      key={ol.target_title}
                      type="button"
                      onClick={() =>
                        ol.target_id
                          ? onOpenNoteById(ol.target_id)
                          : onOpenOrCreateTitle(ol.target_title)
                      }
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] hover:bg-[var(--surface-sidebar-hover)] transition-colors"
                    >
                      <span
                        className={`truncate ${
                          ol.exists
                            ? 'font-medium text-indigo-600 dark:text-indigo-400'
                            : 'text-gray-400'
                        }`}
                      >
                        {ol.target_title}
                      </span>
                      {ol.exists ? (
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-gray-400" />
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500">
                          <FilePlus2 className="h-2.5 w-2.5" />
                          新建
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : activeTab === 'tasks' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[12px] font-semibold text-gray-900">
                  {note.is_daily ? `${targetDateYmd} 当日待办` : '今日待办联动'}
                </div>
                <div className="text-[11px] text-gray-400">{targetDateLabel}</div>
              </div>
              {tasks.length > 0 && (
                <button
                  type="button"
                  onClick={insertTasksSnapshot}
                  className="apple-btn-secondary h-7 px-2 text-[11px]"
                  title="以 Markdown 列表插入到当前笔记末尾"
                >
                  <Plus className="h-3 w-3" />
                  插入笔记
                </button>
              )}
            </div>

            {tasksLoading ? (
              <div className="py-8 text-center text-[12px] text-gray-400">加载待办中...</div>
            ) : tasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-hairline)] p-4 text-center text-[12px] text-gray-400">
                {targetDateLabel} 暂无待办任务
              </div>
            ) : (
              <div className="space-y-1.5">
                {tasks.map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => void toggleTask(task)}
                    className="flex w-full items-start gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2.5 py-2 text-left transition-colors hover:border-[var(--border-control)]"
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        task.completed
                          ? 'border-gray-900 bg-gray-900 text-white'
                          : 'border-gray-300 bg-transparent'
                      }`}
                    >
                      {task.completed && <Check className="h-2.5 w-2.5" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-[12.5px] leading-snug ${
                          task.completed ? 'line-through text-gray-400' : 'text-gray-800'
                        }`}
                      >
                        {task.text}
                      </div>
                      {task.tag_text && (
                        <span className="mt-1 inline-block rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500">
                          {task.tag_text}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-2.5">
              <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-gray-700">
                <span className="inline-flex items-center gap-1.5">
                  <Wand2 className="h-3.5 w-3.5 text-indigo-500" />
                  AI 笔记助手
                </span>
                {selectedText && (
                  <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-600 dark:text-indigo-400">
                    针对选中文本
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={Boolean(aiBusy)}
                  onClick={() => void runExtractTasks()}
                  className="apple-btn-primary col-span-2 h-8 text-[12px]"
                >
                  {aiBusy === 'extract' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckSquare className="h-3.5 w-3.5" />
                  )}
                  从笔记提取为待办
                </button>
                <button
                  type="button"
                  disabled={Boolean(aiBusy)}
                  onClick={() => void runNoteAi('summarize')}
                  className="apple-btn-secondary h-8 text-[11.5px]"
                >
                  {aiBusy === 'summarize' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                  提炼摘要
                </button>
                <button
                  type="button"
                  disabled={Boolean(aiBusy)}
                  onClick={() => void runNoteAi('polish')}
                  className="apple-btn-secondary h-8 text-[11.5px]"
                >
                  {aiBusy === 'polish' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                  润色表达
                </button>
                <button
                  type="button"
                  disabled={Boolean(aiBusy)}
                  onClick={() => void runNoteAi('continue')}
                  className="apple-btn-secondary h-8 text-[11.5px]"
                >
                  {aiBusy === 'continue' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                  灵感续写
                </button>
                <button
                  type="button"
                  disabled={Boolean(aiBusy)}
                  onClick={() => void runNoteAi('outline')}
                  className="apple-btn-secondary h-8 text-[11.5px]"
                >
                  {aiBusy === 'outline' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                  扩展大纲
                </button>
              </div>
            </div>

            {aiError && (
              <div className="rounded-xl border border-red-200/70 bg-red-50 px-3 py-2 text-[11.5px] text-red-600">
                {aiError}
              </div>
            )}

            {importedBanner && (
              <div className="rounded-xl border border-emerald-200/70 bg-emerald-50 px-3 py-2 text-[11.5px] text-emerald-700">
                {importedBanner}
              </div>
            )}

            {extractedTasks.length > 0 && (
              <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-2.5">
                <div className="text-[11.5px] font-medium text-gray-700">
                  识别到 {extractedTasks.length} 条待办
                </div>
                <div className="space-y-1.5">
                  {extractedTasks.map((item, idx) => {
                    const checked = selectedExtracted.has(idx);
                    return (
                      <label
                        key={idx}
                        className="flex cursor-pointer items-start gap-2 rounded-lg p-1.5 hover:bg-[var(--surface-hover)]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setSelectedExtracted((prev) => {
                              const next = new Set(prev);
                              if (next.has(idx)) next.delete(idx);
                              else next.add(idx);
                              return next;
                            });
                          }}
                          className="mt-0.5 accent-gray-900"
                        />
                        <div className="min-w-0 flex-1 text-[12px]">
                          <div className="text-gray-900">{item.text}</div>
                          <div className="mt-0.5 text-[10.5px] text-gray-400">
                            {item.dateLabel}
                            {item.tag_text ? ` · #${item.tag_text}` : ''}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
                <button
                  type="button"
                  disabled={importingTasks || selectedExtracted.size === 0}
                  onClick={() => void commitExtractedTasks()}
                  className="apple-btn-primary h-8 w-full text-[12px]"
                >
                  {importingTasks ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  添加所选 {selectedExtracted.size} 条到我的任务
                </button>
              </div>
            )}

            {aiOutput && (
              <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3">
                <div className="max-h-72 overflow-y-auto whitespace-pre-wrap text-[12px] leading-relaxed text-gray-700">
                  {aiOutput}
                </div>
                <div className="flex items-center gap-1.5 pt-1 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    onClick={() => onInsertIntoNote(`\n\n${aiOutput}\n`)}
                    className="apple-btn-primary h-7 flex-1 text-[11.5px]"
                  >
                    <Plus className="h-3 w-3" />
                    追加到文末
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(aiOutput);
                      setCopiedAi(true);
                      setTimeout(() => setCopiedAi(false), 1500);
                    }}
                    className="apple-btn-secondary h-7 px-2.5 text-[11.5px]"
                  >
                    {copiedAi ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedAi ? '已复制' : '复制'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
