'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Loader2,
  MessageSquare,
  Radar,
  Search,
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

export type ContextOverlayMode = 'sessions' | 'privacy' | 'import' | null;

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

  const [subDrawer, setSubDrawer] = useState<'import' | 'privacy' | null>(null);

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

  // Privacy rules
  const [blockedPathsText, setBlockedPathsText] = useState('');
  const [blockedTagsText, setBlockedTagsText] = useState('');
  const [customTermsText, setCustomTermsText] = useState('');
  const [redactPii, setRedactPii] = useState(true);
  const [savingPrivacy, setSavingPrivacy] = useState(false);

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
      setRedactPii(st.privacy_rules?.redactPii !== false);
      setBlockedPathsText((st.privacy_rules?.blockedPaths ?? []).join('\n'));
      setBlockedTagsText((st.privacy_rules?.blockedTags ?? ['private', '机密', 'no-ai']).join(', '));
      setCustomTermsText((st.privacy_rules?.customTerms ?? []).join(', '));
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
          json.blocked ? `，隐私屏蔽 ${json.blocked}` : ''
        }）并更新 FTS5 全文索引`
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
      notify(`已导入 ${json.imported} 段对话并建入全文检索`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingWeb(false);
    }
  };

  const handleSavePrivacy = async () => {
    try {
      setSavingPrivacy(true);
      const blockedPaths = blockedPathsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const blockedTags = blockedTagsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const customTerms = customTermsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch('/api/brain/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          privacy_redact_enabled: true,
          privacy_rules: { redactPii, blockedPaths, blockedTags, customTerms },
        }),
      });
      if (!res.ok) throw new Error('保存失败');
      const next = (await res.json()) as BrainSettingsRecord;
      setSettings(next);
      onDataChanged?.();
      notify('隐私与脱敏规则已保存');
      if (subDrawer === 'privacy') setSubDrawer(null);
      else onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPrivacy(false);
    }
  };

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
      '已更新本机扫描源'
    );
  };

  if (!mode) return null;

  const showSessionsModal = mode === 'sessions';
  const showImportDrawer = mode === 'import' || subDrawer === 'import';
  const showPrivacyDrawer = mode === 'privacy' || subDrawer === 'privacy';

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
                  本机 AI 会话
                </h2>
                <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-gray-500 tabular-nums shrink-0">
                  {sessions.length}
                </span>
                <span className="hidden sm:inline text-[11.5px] text-gray-400 truncate">
                  · 全文已建入本地 SQLite FTS5，实时可供外部 AI 检索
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
                  aria-label="关闭本机 AI 会话弹窗"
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
                      placeholder="筛选会话标题、项目或客户端..."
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
                      <span>暂无匹配的会话记录</span>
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
                      选择左侧任意一段本机 AI 会话，预览自动脱敏后的完整对话记录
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
                          {sessionDetail?.session?.title || '会话原文'}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono text-gray-400 break-all">
                          {sessionDetail?.session?.project_cwd ||
                            sessionDetail?.session?.project_name ||
                            '通用'}
                          {' · '}共 {sessionDetail?.totalTurns ?? 0} 轮对话（已自动脱敏）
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
                                  {isUser ? '用户' : 'AI'} · #{(turn.index ?? idx) + 1}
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
                  placeholder="粘贴导出 JSON 或对话内容，导入后立即建入本地 FTS5 全文索引..."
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
                  导入并建入全文检索
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {showPrivacyDrawer && settings && (
        <div
          className="fixed inset-0 z-[60] flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => (subDrawer === 'privacy' ? setSubDrawer(null) : onClose())}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] h-full bg-[var(--surface-elevated)] border-l border-[var(--border-hairline)] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <span className="text-[13.5px] font-semibold text-gray-900">隐私防线与本地采集源</span>
              <button
                type="button"
                onClick={() => (subDrawer === 'privacy' ? setSubDrawer(null) : onClose())}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              <div className="space-y-3">
                <div className="text-[11.5px] font-medium text-gray-400">隐私防线与屏蔽规则</div>

                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3 text-[11.5px] text-gray-600 leading-relaxed">
                  <strong className="text-gray-900">纯本地零模型消耗 + 密钥硬拦截</strong>：所有会话均在本地建入 SQLite FTS5 索引，API Key、私钥、数据库连接串、JWT 等凭证自动脱敏。
                </div>

                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    屏蔽目录或项目（每行一条路径或关键词，永不扫描）
                  </label>
                  <textarea
                    value={blockedPathsText}
                    onChange={(e) => setBlockedPathsText(e.target.value)}
                    rows={3}
                    placeholder={'~/company-secret-repo\nclient-confidential'}
                    className="apple-input w-full py-2 text-[11.5px] font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    隐私笔记标签（带这些标签的笔记绝不通过 MCP 暴露）
                  </label>
                  <input
                    value={blockedTagsText}
                    onChange={(e) => setBlockedTagsText(e.target.value)}
                    placeholder="private, 机密, no-ai"
                    className="apple-input h-8.5 text-[12px]"
                  />
                </div>

                <div>
                  <label className="block text-[11.5px] font-medium text-gray-600 mb-1">
                    自定义敏感词（逗号分隔，外发前自动替换脱敏）
                  </label>
                  <input
                    value={customTermsText}
                    onChange={(e) => setCustomTermsText(e.target.value)}
                    placeholder="内部项目代号, 客户全称"
                    className="apple-input h-8.5 text-[12px]"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleSavePrivacy}
                  disabled={savingPrivacy}
                  className="apple-btn-primary w-full h-8.5 text-[12px]"
                >
                  {savingPrivacy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存隐私规则'}
                </button>
              </div>

              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-gray-400">本机只读 AI 会话扫描源</span>
                  <span className="text-[10.5px] text-gray-400">每 5 分钟后台静默扫描 · 切换立即生效</span>
                </div>
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                  {LOCAL_AGENTS.map((agent) => {
                    const enabled = Boolean(settings.enabled_agents[agent]);
                    return (
                      <div key={agent} className="flex items-center justify-between px-3 py-2">
                        <div className="min-w-0 pr-2">
                          <div className="text-[12px] font-medium text-gray-900">
                            {AGENT_SOURCE_META[agent].label}
                          </div>
                          <div className="text-[10.5px] font-mono text-gray-400 truncate">
                            {AGENT_SOURCE_META[agent].defaultPathsHint}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void toggleAgentEnabled(agent)}
                          className={`shrink-0 h-6 px-2.5 rounded-md text-[11px] font-medium border ${
                            enabled
                              ? 'border-gray-900/20 bg-gray-900/5 text-gray-900 dark:border-white/20 dark:bg-white/10 dark:text-white'
                              : 'border-[var(--border-hairline)] text-gray-400'
                          }`}
                        >
                          {enabled ? '启用' : '关闭'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
