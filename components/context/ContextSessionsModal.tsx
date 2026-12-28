'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Loader2,
  MessageSquare,
  Radar,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  AGENT_SOURCE_META,
  type AgentSessionRecord,
  type AgentSourceType,
  type BrainProjectSummary,
  type BrainSettingsRecord,
} from '@/lib/brain/types';
import { openContextAccessModal } from '@/components/context/ContextAccessModal';

export type ContextOverlayMode = 'sessions' | 'import' | null;

type SessionDetail = {
  session: AgentSessionRecord | null;
  totalTurns: number;
  turns: Array<{
    index?: number;
    role: string;
    text?: string;
    content?: string;
    timestamp?: string;
  }>;
};

const LOCAL_AGENTS: Array<Exclude<AgentSourceType, 'web_import'>> = [
  'codex',
  'antigravity',
  'antigravity_cli',
  'claude_code',
  'claude_desktop',
  'workbuddy',
  'workbuddy_ai',
  'codebuddy',
  'zcode',
  't3_code',
  'deepseek_harness',
  'kimi',
  'qoder',
  'qoder_cn',
  'pi',
  'droid',
  'cursor',
  'opencode',
  'cline',
];

type Props = {
  mode: ContextOverlayMode;
  initialSessionId?: string | null;
  onClose: () => void;
  onDataChanged?: () => void;
};

export default function ContextSessionsModal({
  mode,
  initialSessionId,
  onClose,
  onDataChanged,
}: Props) {
  const [sessions, setSessions] = useState<AgentSessionRecord[]>([]);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);
  const [settings, setSettings] = useState<BrainSettingsRecord | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const [subDrawer, setSubDrawer] = useState<'import' | 'sources' | null>(null);

  const [agentFilter, setAgentFilter] = useState<AgentSourceType | 'all'>('all');
  const [searchText, setSearchText] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(initialSessionId ?? null);
  const [sessionDetail, setSessionDetail] = useState<SessionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [expandedTurns, setExpandedTurns] = useState<Record<number, boolean>>({});

  const [scanning, setScanning] = useState(false);

  // Import web conversation drawer
  const [webTitle, setWebTitle] = useState('');
  const [webProjectKey, setWebProjectKey] = useState('global');
  const [webRawText, setWebRawText] = useState('');
  const [importingWeb, setImportingWeb] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  }, []);

  useEffect(() => {
    if (initialSessionId) {
      setSelectedSessionId(initialSessionId);
    }
  }, [initialSessionId]);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetch('/api/brain/sessions?limit=400');
      if (res.ok) {
        const s = await res.json();
        setSessions(s.sessions || []);
      }
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadMeta = useCallback(async () => {
    const [ovRes, setRes] = await Promise.all([
      fetch('/api/brain/overview'),
      fetch('/api/brain/settings'),
    ]);
    if (ovRes.ok) {
      const ov = await ovRes.json();
      setProjects(ov.projects || []);
    }
    if (setRes.ok) {
      const st = (await setRes.json()) as BrainSettingsRecord;
      setSettings(st);
    }
  }, []);

  useEffect(() => {
    if (!mode) return;
    void loadMeta();
    if (mode === 'sessions') {
      void loadSessions();
    }
  }, [mode, loadMeta, loadSessions]);

  // Esc 逐层关闭
  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (subDrawer) {
        setSubDrawer(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, subDrawer, onClose]);

  useEffect(() => {
    setExpandedTurns({});
    if (!selectedSessionId || mode !== 'sessions') {
      setSessionDetail(null);
      return;
    }
    let active = true;
    setLoadingDetail(true);
    fetch(`/api/brain/sessions?sessionId=${encodeURIComponent(selectedSessionId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d) setSessionDetail(d as SessionDetail);
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [selectedSessionId, mode]);

  const sessionCountsByAgent = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of sessions) {
      map[s.agent_type] = (map[s.agent_type] || 0) + 1;
    }
    return map;
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (agentFilter !== 'all' && s.agent_type !== agentFilter) return false;
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        const hay = `${s.title} ${s.project_key} ${s.project_name} ${s.project_cwd} ${s.agent_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, agentFilter, searchText]);

  const handleScan = async () => {
    try {
      setScanning(true);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'scan' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '扫描失败');
      await loadSessions();
      onDataChanged?.();
      notify(
        `已扫描 ${json.discovered} 段对话（新增 ${json.created}，更新 ${json.updated}${
          json.blocked ? `，已屏蔽 ${json.blocked}` : ''
        }）`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '扫描失败');
    } finally {
      setScanning(false);
    }
  };

  const handleImportWeb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webRawText.trim()) return;
    try {
      setImportingWeb(true);
      const res = await fetch('/api/brain/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_web',
          title: webTitle.trim() || undefined,
          projectKey: webProjectKey,
          rawText: webRawText,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '导入失败');
      setWebTitle('');
      setWebRawText('');
      if (subDrawer === 'import') setSubDrawer(null);
      else onClose();
      await loadSessions();
      onDataChanged?.();
      notify(`已导入 ${json.imported} 段对话`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingWeb(false);
    }
  };

  const enabledAgentCount = settings
    ? LOCAL_AGENTS.filter((a) => Boolean(settings.enabled_agents[a])).length
    : 0;

  const patchSettingsInstant = async (patch: Record<string, unknown>, msg?: string) => {
    const res = await fetch('/api/brain/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setSettings((await res.json()) as BrainSettingsRecord);
      onDataChanged?.();
      if (msg) notify(msg);
    }
  };

  const toggleAgentEnabled = async (agent: Exclude<AgentSourceType, 'web_import'>) => {
    if (!settings) return;
    await patchSettingsInstant(
      { enabled_agents: { [agent]: !settings.enabled_agents[agent] } },
      '已更新对话来源'
    );
  };

  if (!mode) return null;

  const showSessionsModal = mode === 'sessions';
  const showImportDrawer = mode === 'import' || subDrawer === 'import';
  const showSourcesDrawer = subDrawer === 'sources';

  return (
    <>
      {showSessionsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/28 backdrop-blur-sm p-4 sm:p-6 animate-apple-backdrop"
          onClick={onClose}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="context-sessions-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-5xl h-[min(86vh,720px)] overflow-hidden bg-[var(--surface-canvas)]"
          >
            <header className="h-14 px-6 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex items-center justify-between gap-4 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900 shrink-0">
                  <MessageSquare className="h-3.5 w-3.5" />
                </span>
                <h2
                  id="context-sessions-modal-title"
                  className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900 shrink-0"
                >
                  AI 对话
                </h2>
                <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-gray-500 tabular-nums shrink-0">
                  {sessions.length}
                </span>
                <span className="hidden sm:inline text-[11.5px] text-gray-400 truncate">
                  · 自动整理本机历史对话，随时可查
                </span>
                {toast && (
                  <span className="text-[11.5px] text-emerald-600 dark:text-emerald-400 truncate">
                    · {toast}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSubDrawer('sources')}
                  className="apple-btn-secondary h-8 px-2.5 text-[12px]"
                  title="选择要收集的本机 AI 工具"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>对话来源</span>
                  {settings && (
                    <span className="font-mono text-[10.5px] opacity-65 tabular-nums">
                      {enabledAgentCount}/{LOCAL_AGENTS.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSubDrawer('import')}
                  className="apple-btn-secondary h-8 px-2.5 text-[12px]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  导入对话
                </button>
                <button
                  type="button"
                  onClick={handleScan}
                  disabled={scanning}
                  className="apple-btn-primary h-8 px-3 text-[12px]"
                >
                  {scanning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Radar className="h-3.5 w-3.5" />
                  )}
                  {scanning ? '扫描中…' : '扫描新对话'}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭 AI 对话弹窗"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </header>

            <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
              <div className="lg:col-span-5 flex flex-col min-h-0 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/40 space-y-2 shrink-0">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                    <input
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      placeholder="筛选对话标题、项目或 AI 工具..."
                      className="apple-input h-8 pl-8 pr-2.5 text-[12px]"
                    />
                  </div>

                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setAgentFilter('all')}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        agentFilter === 'all'
                          ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                          : 'text-gray-500 hover:text-gray-900'
                      }`}
                    >
                      全部 <span className="font-mono text-[10px] opacity-70">{sessions.length}</span>
                    </button>
                    {Object.entries(sessionCountsByAgent)
                      .sort((a, b) => b[1] - a[1])
                      .map(([agent, cnt]) => {
                        const active = agentFilter === agent;
                        return (
                          <button
                            key={agent}
                            type="button"
                            onClick={() =>
                              setAgentFilter(active ? 'all' : (agent as AgentSourceType))
                            }
                            className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                              active
                                ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                                : 'text-gray-500 hover:text-gray-900'
                            }`}
                          >
                            {AGENT_SOURCE_META[agent as AgentSourceType]?.label || agent}{' '}
                            <span className="font-mono text-[10px] opacity-70">{cnt}</span>
                          </button>
                        );
                      })}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
                  {loadingSessions && sessions.length === 0 ? (
                    <div className="flex h-48 items-center justify-center text-gray-400">
                      <Loader2 className="h-4 w-4 animate-spin" />
                    </div>
                  ) : filteredSessions.length === 0 ? (
                    <div className="flex h-48 flex-col items-center justify-center gap-2 text-[12.5px] text-gray-400">
                      <span>暂无匹配的对话记录</span>
                      <button
                        type="button"
                        onClick={handleScan}
                        className="apple-btn-secondary h-7.5 px-3 text-[11.5px]"
                      >
                        立即扫描本机对话
                      </button>
                    </div>
                  ) : (
                    filteredSessions.map((s) => {
                      const isSelected = selectedSessionId === s.id;
                      return (
                        <div
                          key={s.id}
                          onClick={() => setSelectedSessionId(isSelected ? null : s.id)}
                          className={`group px-4 py-3 cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[var(--surface-sidebar-active)]'
                              : 'hover:bg-[var(--surface-inspector)]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80 shrink-0" />
                            <span className="text-[12.5px] font-medium text-gray-900 truncate">
                              {s.title || s.external_id}
                            </span>
                          </div>
                          <div className="mt-1 pl-3.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-gray-400">
                            <span className="text-gray-500">
                              {AGENT_SOURCE_META[s.agent_type]?.label || s.agent_type}
                            </span>
                            <span>·</span>
                            <span className="truncate max-w-[150px]">
                              {s.project_key === 'global' || !s.project_key
                                ? '通用'
                                : s.project_name || s.project_key}
                            </span>
                            <span>·</span>
                            <span className="tabular-nums">{s.message_count} 轮</span>
                            <span>·</span>
                            <span>
                              {new Date(s.session_updated_at).toLocaleDateString('zh-CN')}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="lg:col-span-7 flex flex-col min-h-0 overflow-y-auto bg-[var(--surface-inspector)]/40 p-5 space-y-4">
                {!selectedSessionId ? (
                  <div className="flex h-full flex-col items-center justify-center text-center px-6 space-y-2 text-gray-400">
                    <MessageSquare className="h-6 w-6 opacity-40" />
                    <p className="text-[12.5px] leading-relaxed">
                      选择左侧任意一段 AI 对话，预览已自动隐藏敏感信息的完整记录
                    </p>
                  </div>
                ) : loadingDetail ? (
                  <div className="flex h-48 items-center justify-center text-gray-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2 pb-3 border-b border-[var(--border-hairline)]">
                      <div className="min-w-0">
                        <div className="text-[14px] font-semibold text-gray-900">
                          {sessionDetail?.session?.title || '对话内容'}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono text-gray-400 break-all">
                          {sessionDetail?.session?.project_cwd ||
                            sessionDetail?.session?.project_name ||
                            '通用'}
                          {' · '}共 {sessionDetail?.totalTurns ?? 0} 轮对话（已自动隐藏敏感信息）
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedSessionId(null)}
                        className="text-gray-400 hover:text-gray-900 shrink-0"
                        title="取消选中"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    {!sessionDetail || sessionDetail.turns.length === 0 ? (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3.5 py-3 text-[12px] text-gray-400">
                        无法读取原文片段（源文件可能已移动或清空）
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {sessionDetail.turns.map((turn, idx) => {
                          const body = (turn.text ?? turn.content ?? '').trim();
                          const isLong = body.length > 320 || body.split('\n').length > 7;
                          const expanded = Boolean(expandedTurns[idx]);
                          const isUser = turn.role === 'user';
                          return (
                            <div
                              key={`${turn.index ?? idx}-${idx}`}
                              className={`rounded-xl border px-3.5 py-2.5 space-y-1 ${
                                isUser
                                  ? 'border-gray-900/15 dark:border-white/15 bg-[var(--surface-canvas)]'
                                  : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-gray-400">
                                <span
                                  className={
                                    isUser ? 'font-semibold text-gray-700 dark:text-gray-200' : ''
                                  }
                                >
                                  {isUser ? '我' : 'AI'} · 第 {(turn.index ?? idx) + 1} 条
                                </span>
                                {turn.timestamp && (
                                  <span>
                                    {new Date(turn.timestamp).toLocaleTimeString('zh-CN', {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                  </span>
                                )}
                              </div>
                              <p
                                className={`text-[12.5px] text-gray-700 dark:text-gray-200 whitespace-pre-wrap break-words leading-relaxed ${
                                  !expanded && isLong ? 'line-clamp-6' : ''
                                }`}
                              >
                                {body || '（空消息）'}
                              </p>
                              {isLong && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedTurns((prev) => ({
                                      ...prev,
                                      [idx]: !prev[idx],
                                    }))
                                  }
                                  className="text-[11px] font-medium text-gray-500 hover:text-gray-900 pt-0.5"
                                >
                                  {expanded ? '收起' : '展开全部'}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showImportDrawer && (
        <div
          className="fixed inset-0 z-[60] flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => (subDrawer === 'import' ? setSubDrawer(null) : onClose())}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <span className="text-[13.5px] font-semibold text-gray-900">导入外部对话</span>
              <button
                type="button"
                onClick={() => (subDrawer === 'import' ? setSubDrawer(null) : onClose())}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              <form onSubmit={handleImportWeb} className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-gray-500">
                    支持 ChatGPT / Claude 导出 JSON、Markdown 或纯文本
                  </span>
                  <label className="text-[11.5px] font-medium text-gray-800 hover:underline cursor-pointer shrink-0">
                    选择文件
                    <input
                      type="file"
                      accept=".json,.md,.txt"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        setWebRawText(await file.text());
                        if (!webTitle) setWebTitle(file.name.replace(/\.[^.]+$/, ''));
                      }}
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={webTitle}
                    onChange={(e) => setWebTitle(e.target.value)}
                    placeholder="标题（可选）"
                    className="apple-input h-8.5 text-[12px]"
                  />
                  <select
                    value={webProjectKey}
                    onChange={(e) => setWebProjectKey(e.target.value)}
                    className="apple-input h-8.5 text-[12px]"
                  >
                    <option value="global">通用</option>
                    {projects
                      .filter((p) => p.project_key !== 'global')
                      .map((p) => (
                        <option key={p.project_key} value={p.project_key}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </div>
                <textarea
                  value={webRawText}
                  onChange={(e) => setWebRawText(e.target.value)}
                  rows={12}
                  placeholder="粘贴导出 JSON 或对话内容，导入后即可在本地搜索与回顾..."
                  className="apple-input w-full py-2 text-[11.5px] font-mono"
                />
                <button
                  type="submit"
                  disabled={importingWeb || !webRawText.trim()}
                  className="apple-btn-primary w-full h-9 text-[12.5px]"
                >
                  {importingWeb ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  导入对话
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {showSourcesDrawer && (
        <div
          className="fixed inset-0 z-[60] flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setSubDrawer(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="本机 AI 对话来源"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13.5px] font-semibold text-gray-900">
                  本机 AI 对话来源
                </span>
                <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] text-gray-500 tabular-nums">
                  已开启 {enabledAgentCount} / {LOCAL_AGENTS.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSubDrawer(null)}
                aria-label="关闭对话来源"
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!settings ? (
              <div className="flex flex-1 items-center justify-center text-gray-400">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                <p className="text-[12px] text-gray-500 leading-relaxed">
                  只读整理你开启的本机 AI 工具聊天记录，绝不修改原文件。
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {LOCAL_AGENTS.map((agent) => {
                    const enabled = Boolean(settings.enabled_agents[agent]);
                    const meta = AGENT_SOURCE_META[agent];
                    return (
                      <div
                        key={agent}
                        title={meta.description}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3 py-2.5"
                      >
                        <span className="text-[12px] font-medium text-gray-800 truncate">
                          {meta.label}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          onClick={() => void toggleAgentEnabled(agent)}
                          className={`relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            enabled
                              ? 'bg-gray-900 dark:bg-white'
                              : 'bg-gray-300 dark:bg-gray-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white dark:bg-gray-900 transition-transform ${
                              enabled ? 'translate-x-[17px]' : 'translate-x-[3px]'
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3.5 py-2.5 text-[11.5px] text-gray-500">
                  如需屏蔽特定目录永不收录，可前往「
                  <button
                    type="button"
                    onClick={() => {
                      setSubDrawer(null);
                      onClose();
                      openContextAccessModal('privacy');
                    }}
                    className="text-gray-800 dark:text-gray-200 font-medium hover:underline cursor-pointer"
                  >
                    访问权限 → 隐私与屏蔽
                  </button>
                  」设置。
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
