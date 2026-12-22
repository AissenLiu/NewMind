'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BrainLayer,
  BrainProjectSummary,
  DigestTargetConfig,
  RecallContextResponse,
} from '@/lib/brain/types';
import type { ClientInstallStatus, InstallableClientId } from '@/lib/brain/client-installer';
import { MCP_CORE_TOOLS_CATALOG } from '@/lib/mcp/catalog';

const SOURCE_OPTIONS: Array<{ key: BrainLayer; label: string }> = [
  { key: 'brain', label: '记忆' },
  { key: 'notes', label: '笔记' },
  { key: 'kb', label: '知识库' },
  { key: 'tasks', label: '待办' },
  { key: 'sessions', label: '会话' },
];

const SOURCE_BADGE: Record<BrainLayer, string> = {
  brain: '记忆',
  notes: '笔记',
  kb: '知识库',
  tasks: '待办',
  sessions: '会话',
};

const CLIENT_PRESETS: Array<{ key: string; label: string; hint?: string }> = [
  { key: '', label: '通用 AI' },
  { key: 'claude_code', label: 'Claude Code', hint: '~/.claude.json' },
  { key: 'cursor', label: 'Cursor', hint: '~/.cursor/mcp.json' },
  { key: 'antigravity', label: 'Antigravity', hint: '~/.gemini/antigravity/mcp_config.json' },
  { key: 'codex', label: 'Codex CLI', hint: '~/.codex/config.toml' },
  { key: 'workbuddy', label: 'WorkBuddy' },
];

export default function ContextConnectView() {
  const [origin, setOrigin] = useState('');
  const [clientTag, setClientTag] = useState('');
  const [readonlyMode, setReadonlyMode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Prompt digest & optional auto-installer (inside collapsed Advanced section)
  const [loadingDigest, setLoadingDigest] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [digestDirty, setDigestDirty] = useState(false);
  const [digestText, setDigestText] = useState('');
  const [charCount, setCharCount] = useState(0);
  const [budgetChars, setBudgetChars] = useState(6000);
  const [includeWhy, setIncludeWhy] = useState(true);
  const [targets, setTargets] = useState<DigestTargetConfig[]>([]);
  const [showPreview, setShowPreview] = useState(false);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);

  const [installClients, setInstallClients] = useState<ClientInstallStatus[]>([]);
  const [diffModal, setDiffModal] = useState<{
    kind: 'mcp' | 'hook';
    clientId?: InstallableClientId;
    title: string;
    filePath: string;
    action: 'install' | 'uninstall';
    beforeContent: string;
    afterContent: string;
  } | null>(null);
  const [applyingInstall, setApplyingInstall] = useState(false);

  // Quick recall test
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [routeMode, setRouteMode] = useState<'auto' | 'explicit'>('auto');
  const [selectedSources, setSelectedSources] = useState<BrainLayer[]>(['brain', 'notes', 'kb']);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<RecallContextResponse | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };

  const loadClients = async (currentOrigin: string, ro: boolean) => {
    if (!currentOrigin) return;
    const res = await fetch(
      `/api/brain/install?origin=${encodeURIComponent(currentOrigin)}&readonly=${ro ? '1' : '0'}`
    );
    if (res.ok) {
      const data = await res.json();
      setInstallClients(data.clients || []);
    }
  };

  useEffect(() => {
    const orig = window.location.origin;
    setOrigin(orig);
    Promise.all([
      fetch('/api/brain/digest').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/brain/overview').then((r) => (r.ok ? r.json() : null)),
      loadClients(orig, false),
    ])
      .then(([dig, ov]) => {
        if (dig) {
          setDigestText(dig.digest?.markdown || '');
          setCharCount(dig.digest?.charCount || 0);
          setBudgetChars(dig.budgetChars || 6000);
          setIncludeWhy(Boolean(dig.includeWhy));
          setTargets(dig.targets || []);
        }
        if (ov?.projects) {
          setProjects(ov.projects as BrainProjectSummary[]);
        }
      })
      .finally(() => setLoadingDigest(false));
  }, []);

  const activeUrl = useMemo(() => {
    if (!origin) return '';
    const params = new URLSearchParams();
    if (readonlyMode) params.set('mode', 'readonly');
    if (clientTag) params.set('client', clientTag);
    const qs = params.toString();
    return `${origin}/api/mcp${qs ? `?${qs}` : ''}`;
  }, [origin, readonlyMode, clientTag]);

  const selectedPreset = useMemo(
    () => CLIENT_PRESETS.find((p) => p.key === clientTag) ?? CLIENT_PRESETS[0],
    [clientTag]
  );

  const connectPrompt = useMemo(() => {
    const url = activeUrl || 'http://127.0.0.1:38749/api/mcp';
    const targetName = selectedPreset.key ? `${selectedPreset.label} ` : '当前 AI 客户端';
    const pathTip = selectedPreset.hint ? `（配置文件通常位于 ${selectedPreset.hint}）` : '';
    const modeNote = readonlyMode
      ? '（只读模式：仅检索上下文，不会写入或修改数据）'
      : '';

    return [
      `请帮我把本地的 NewMind MCP 服务接入到${targetName}配置中${pathTip}：`,
      '',
      `- 服务名：newmind`,
      `- 类型：http（Streamable HTTP）`,
      `- 地址：${url}${modeNote}`,
      '',
      `要求：`,
      `1. 增量添加到已有 MCP 配置中，不要覆盖其他已配置的 MCP 服务。`,
      `2. 以后遇到需要了解我的习惯、项目背景、笔记、待办或知识库资料的问题时，优先调用 newmind 的 recall_context 检索上下文。`,
      `3. 配置完成后，请立刻调用一次 recall_context 验证连通性。`,
    ].join('\n');
  }, [activeUrl, selectedPreset, readonlyMode]);

  const mcpSnippet = JSON.stringify(
    { mcpServers: { newmind: { type: 'http', url: activeUrl } } },
    null,
    2
  );

  const copy = async (key: string, text: string, successToast?: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    if (successToast) notify(successToast);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
  };

  const toggleTarget = (id: string) => {
    setTargets((prev) => prev.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t)));
    setDigestDirty(true);
  };

  const handlePublish = async () => {
    try {
      setPublishing(true);
      const res = await fetch('/api/brain/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targets, budgetChars, includeWhy }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '同步失败');
      setDigestText(data.digest?.markdown || '');
      setCharCount(data.digest?.charCount || 0);
      setTargets(data.targets || targets);
      setDigestDirty(false);
      const synced = (data.results || []).filter(
        (r: { action: string }) => r.action === 'synced'
      ).length;
      notify(`已同步 ${synced} 个 AI 提示词文件`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步失败');
    } finally {
      setPublishing(false);
    }
  };

  const handlePreviewMcp = async (client: ClientInstallStatus, action: 'install' | 'uninstall') => {
    try {
      const res = await fetch('/api/brain/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview_mcp',
          clientId: client.id,
          origin,
          readonly: readonlyMode,
          op: action,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '生成配置预览失败');
      setDiffModal({
        kind: 'mcp',
        clientId: client.id,
        title: `${action === 'install' ? '写入' : '卸载'} ${client.label} MCP 配置`,
        filePath: client.configPath,
        action,
        beforeContent: data.beforeContent || '',
        afterContent: data.afterContent || '',
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : '预览失败');
    }
  };

  const handlePreviewHook = async (action: 'install' | 'uninstall') => {
    try {
      const res = await fetch('/api/brain/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview_hook', origin, op: action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '生成 Hook 预览失败');
      setDiffModal({
        kind: 'hook',
        title: `${action === 'install' ? '安装' : '卸载'} Claude Code 对话结束自动同步 Hook`,
        filePath: data.hookPath,
        action,
        beforeContent: data.beforeContent || '',
        afterContent: data.afterContent || '',
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : '预览失败');
    }
  };

  const handleConfirmApply = async () => {
    if (!diffModal) return;
    try {
      setApplyingInstall(true);
      const body =
        diffModal.kind === 'mcp'
          ? {
              action: diffModal.action === 'install' ? 'install_mcp' : 'uninstall_mcp',
              clientId: diffModal.clientId,
              origin,
              readonly: readonlyMode,
            }
          : {
              action: diffModal.action === 'install' ? 'install_hook' : 'uninstall_hook',
              origin,
            };
      const res = await fetch('/api/brain/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '写入失败');
      setDiffModal(null);
      await loadClients(origin, readonlyMode);
      notify(
        diffModal.action === 'install'
          ? '已写入配置（原文件已备份为 .newmind.bak）'
          : '已移除 NewMind 配置项'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败');
    } finally {
      setApplyingInstall(false);
    }
  };

  const toggleSource = (s: BrainLayer) => {
    setSelectedSources((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    try {
      setSearching(true);
      const res = await fetch('/api/brain/recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: query.trim(),
          project: project || undefined,
          layers: routeMode === 'explicit' ? selectedSources : undefined,
          mode: 'deep',
          limit: 12,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '检索失败');
      setResult(data as RecallContextResponse);
    } catch (err) {
      notify(err instanceof Error ? err.message : '检索失败');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      <header className="h-14 px-7 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900">接入外部 AI</h1>
          <span className="h-3.5 w-[1px] bg-[var(--border-hairline)]" />
          <span className="text-[12px] text-gray-400 truncate">
            复制一句话发给你的 AI，让它自己完成接入
          </span>
          {toast && <span className="text-[11.5px] text-emerald-600 dark:text-emerald-400 truncate">· {toast}</span>}
        </div>
      </header>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
        {/* 左主栏（7/12）：极简一句话接入提示词 + 可折叠高级选项 */}
        <div className="lg:col-span-7 overflow-y-auto p-6 space-y-6">
          {/* 主角卡片：一句话复制给 AI */}
          <section className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-5 space-y-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900">
                  <Sparkles className="h-3.5 w-3.5" />
                </span>
                <div>
                  <h2 className="text-[14px] font-semibold text-gray-900">复制这段话发给你的 AI</h2>
                  <p className="text-[11.5px] text-gray-400">
                    适用于 Claude Code、Cursor、Antigravity、Codex、WorkBuddy 等任意支持 MCP 的客户端
                  </p>
                </div>
              </div>

              <label className="flex items-center gap-1.5 text-[11.5px] text-gray-500 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={readonlyMode}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setReadonlyMode(next);
                    void loadClients(origin, next);
                  }}
                  className="rounded accent-gray-900"
                />
                仅允许读取（只读）
              </label>
            </div>

            {/* 客户端标签（可选，用于区分观测来源与路径提示） */}
            <div className="flex flex-wrap items-center gap-1.5">
              {CLIENT_PRESETS.map((preset) => {
                const active = clientTag === preset.key;
                return (
                  <button
                    key={preset.key || 'generic'}
                    type="button"
                    onClick={() => setClientTag(preset.key)}
                    className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      active
                        ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                        : 'bg-[var(--surface-subtle)] text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* 提示词预览框 */}
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-4">
              <pre className="text-[12.5px] text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-all font-sans leading-relaxed select-all">
                {connectPrompt}
              </pre>
            </div>

            {/* 唯一核心主按钮 + 纯 URL 快捷复制 */}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() =>
                  void copy('prompt', connectPrompt, '已复制接入提示词，直接粘贴发给你的 AI 即可')
                }
                className="apple-btn-primary h-9.5 px-5 text-[13px] flex-1 sm:flex-none justify-center"
              >
                {copiedKey === 'prompt' ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-400 dark:text-emerald-600" />
                    已复制，去粘贴给 AI
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    复制提示词发给 AI
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void copy('url', activeUrl, '已复制 MCP 服务地址')}
                className="apple-btn-secondary h-9.5 px-3.5 text-[12px]"
              >
                {copiedKey === 'url' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Terminal className="h-3.5 w-3.5" />
                )}
                {copiedKey === 'url' ? '已复制地址' : '仅复制 MCP 地址'}
              </button>
            </div>

            {/* 极简三步说明 */}
            <div className="pt-2 border-t border-[var(--border-hairline)] grid grid-cols-3 gap-2 text-[11px] text-gray-400">
              <div><span className="font-mono text-gray-600 mr-1">01</span>点击上方复制</div>
              <div><span className="font-mono text-gray-600 mr-1">02</span>粘贴发给你的 AI</div>
              <div><span className="font-mono text-gray-600 mr-1">03</span>AI 自动配置并测试</div>
            </div>
          </section>

          {/* 折叠高级选项（平时完全收起，不干扰主流程） */}
          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[var(--surface-inspector)]/50 transition-colors rounded-xl"
            >
              <span className="text-[12.5px] font-medium text-gray-600">
                高级选项（手动 JSON / 自动写入配置 / 全局提示词同步）
              </span>
              {showAdvanced ? (
                <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />
              )}
            </button>

            {showAdvanced && (
              <div className="px-4 pb-5 pt-2 border-t border-[var(--border-hairline)] space-y-6">
                {/* A. JSON 配置与开放工具 */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-[12px] font-medium text-gray-700">
                    <span>标准 JSON 配置片段</span>
                    <button
                      type="button"
                      onClick={() => void copy('json', mcpSnippet, '已复制 JSON 配置')}
                      className="text-[11px] text-gray-500 hover:text-gray-900"
                    >
                      {copiedKey === 'json' ? '已复制' : '复制 JSON'}
                    </button>
                  </div>
                  <pre className="rounded-lg bg-[var(--surface-subtle)] border border-[var(--border-hairline)] p-3 text-[11px] font-mono text-gray-600 overflow-x-auto">
                    {mcpSnippet}
                  </pre>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {MCP_CORE_TOOLS_CATALOG.map((tool) => (
                      <span
                        key={tool.name}
                        title={tool.description}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-2 py-0.5 text-[10.5px] font-mono text-gray-600"
                      >
                        {tool.name}
                        <span className="text-[9.5px] text-gray-400">
                          {tool.readOnly ? '只读' : '写入'}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* B. 本机配置文件自动写入（备用） */}
                {installClients.length > 0 && (
                  <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
                    <div className="text-[12px] font-medium text-gray-700">
                      自动修改本机客户端配置文件（修改前预览 Diff 并备份 .newmind.bak）
                    </div>
                    <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                      {installClients.map((client) => (
                        <div key={client.id} className="px-3.5 py-2.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                    client.installed
                                      ? 'bg-emerald-500'
                                      : client.detected
                                      ? 'bg-gray-900 dark:bg-white'
                                      : 'bg-gray-300'
                                  }`}
                                />
                                <span className="text-[12.5px] font-medium text-gray-900">
                                  {client.label}
                                </span>
                                {client.installed && (
                                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-400">
                                    已写入
                                  </span>
                                )}
                              </div>
                              <div className="pl-3.5 text-[10.5px] font-mono text-gray-400 truncate">
                                {client.configPath}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => void handlePreviewMcp(client, 'install')}
                                className="apple-btn-secondary h-7 px-2.5 text-[11px]"
                              >
                                {client.installed ? '更新' : '写入配置'}
                              </button>
                              {client.installed && (
                                <button
                                  type="button"
                                  onClick={() => void handlePreviewMcp(client, 'uninstall')}
                                  title="卸载"
                                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-gray-400 hover:text-red-600"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </div>
                          {client.supportsHook && (
                            <div className="pl-3.5 pt-1 flex items-center justify-between gap-2 text-[11px] border-t border-dashed border-[var(--border-hairline)]">
                              <span className="text-gray-400">
                                可选 Stop Hook（对话结束后自动触发同步）
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handlePreviewHook(client.hookInstalled ? 'uninstall' : 'install')
                                }
                                className="font-medium text-gray-700 hover:text-gray-900 shrink-0"
                              >
                                {client.hookInstalled ? '卸载 Hook' : '安装 Hook →'}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* C. 全局提示词文件同步 */}
                <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] font-medium text-gray-700">
                      <FileCode2 className="h-3.5 w-3.5 text-gray-400" />
                      同步置顶记忆到 CLAUDE.md / AGENTS.md
                      {digestDirty && (
                        <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-400">
                          未保存
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handlePublish}
                      disabled={publishing}
                      className="apple-btn-secondary h-7 px-2.5 text-[11px]"
                    >
                      {publishing ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      保存并同步
                    </button>
                  </div>

                  <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                    {targets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => toggleTarget(t.id)}
                        className="w-full text-left flex items-center justify-between gap-3 px-3.5 py-2 hover:bg-[var(--surface-inspector)] transition-colors first:rounded-t-xl last:rounded-b-xl"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                t.synced ? 'bg-emerald-500' : t.enabled ? 'bg-gray-900 dark:bg-white' : 'bg-gray-300'
                              }`}
                            />
                            <span className="text-[12px] font-medium text-gray-900 truncate">
                              {t.label}
                            </span>
                          </div>
                          <div className="pl-3.5 text-[10.5px] font-mono text-gray-400 truncate">
                            {t.filePath}
                          </div>
                        </div>
                        <span className="text-[11px] text-gray-400 shrink-0">
                          {t.enabled ? '已启用' : '未启用'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-gray-500">
                    <div className="flex items-center gap-2">
                      <span>上限 {charCount}/{budgetChars}</span>
                      <input
                        type="range"
                        min={2000}
                        max={10000}
                        step={500}
                        value={budgetChars}
                        onChange={(e) => {
                          setBudgetChars(Number(e.target.value));
                          setDigestDirty(true);
                        }}
                        className="w-24 accent-gray-900 dark:accent-white"
                      />
                    </div>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeWhy}
                        onChange={(e) => {
                          setIncludeWhy(e.target.checked);
                          setDigestDirty(true);
                        }}
                        className="rounded accent-gray-900"
                      />
                      含背景说明
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowPreview((v) => !v)}
                      className="text-[11px] text-gray-500 hover:text-gray-900"
                    >
                      {showPreview ? '收起预览' : '预览内容'}
                    </button>
                  </div>

                  {showPreview && (
                    <pre className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3 text-[11px] font-mono text-gray-600 whitespace-pre-wrap leading-relaxed">
                      {loadingDigest ? '加载中...' : digestText || '暂无可同步内容'}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* 右侧辅栏（5/12）：检索效果测试 */}
        <div className="lg:col-span-5 flex flex-col min-h-0 overflow-hidden bg-[var(--surface-inspector)]/40">
          <div className="p-5 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] space-y-3 shrink-0">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-gray-900">检索效果测试</span>
              <span className="text-[11px] text-gray-400">预览外部 AI 会搜到什么</span>
            </div>

            <form onSubmit={handleSearch} className="space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="输入问题或关键词测试命中..."
                    className="apple-input h-9 pl-8.5 pr-3 text-[12.5px]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={searching || !query.trim()}
                  className="apple-btn-primary h-9 px-3.5 text-[12px] shrink-0"
                >
                  {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '测试'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <select
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  className="apple-input h-7 w-28 text-[11.5px]"
                >
                  <option value="">自动项目</option>
                  {projects
                    .filter((p) => p.project_key !== 'global')
                    .map((p) => (
                      <option key={p.project_key} value={p.project_key}>
                        {p.name}
                      </option>
                    ))}
                </select>

                <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setRouteMode('auto')}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      routeMode === 'auto'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500'
                    }`}
                  >
                    自动选择
                  </button>
                  <button
                    type="button"
                    onClick={() => setRouteMode('explicit')}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      routeMode === 'explicit'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500'
                    }`}
                  >
                    指定来源
                  </button>
                </div>

                {routeMode === 'explicit' &&
                  SOURCE_OPTIONS.map((opt) => {
                    const active = selectedSources.includes(opt.key);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => toggleSource(opt.key)}
                        className={`rounded-md px-2 py-0.5 font-medium border transition-colors ${
                          active
                            ? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
                            : 'border-[var(--border-hairline)] text-gray-400 hover:text-gray-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
              </div>
            </form>
          </div>

          <div className="flex-1 overflow-y-auto">
            {!result ? (
              <div className="flex h-full items-center justify-center p-8 text-center text-[12px] text-gray-400 leading-relaxed">
                在这里输入一个问题，验证外部 AI 调用 NewMind 时会收到哪些记忆、笔记或资料
              </div>
            ) : result.items.length === 0 ? (
              <div className="flex h-full items-center justify-center p-8 text-[12.5px] text-gray-400">
                未命中相关上下文
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                <div className="px-5 py-2 bg-[var(--surface-inspector)] flex items-center justify-between text-[11px] font-mono text-gray-400">
                  <span>
                    命中 {result.total} 条
                    {result.matched_project ? ` · ${result.matched_project.name}` : ''}
                  </span>
                  <span>{result.searched_layers.map((l) => SOURCE_BADGE[l]).join(' / ')}</span>
                </div>
                {result.items.map((item) => (
                  <div key={`${item.layer}-${item.id}`} className="px-5 py-3.5 space-y-1.5 bg-[var(--surface-canvas)]">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] text-gray-600 shrink-0">
                          {SOURCE_BADGE[item.layer]}
                        </span>
                        <span className="text-[12.5px] font-medium text-gray-900 truncate">
                          {item.title}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-gray-400 tabular-nums shrink-0">
                        {Math.round(item.score * 100)}%
                      </span>
                    </div>
                    <p className="text-[12px] text-gray-500 whitespace-pre-wrap leading-relaxed line-clamp-4">
                      {item.snippet}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 安全写入 Diff 预览确认弹窗（仅高级选项里触发） */}
      {diffModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
          onClick={() => setDiffModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
          >
            <div className="h-13 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
                <span className="text-[13.5px] font-semibold text-gray-900 truncate">
                  {diffModal.title}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDiffModal(null)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              <div className="text-[11.5px] font-mono text-gray-500 bg-[var(--surface-subtle)] rounded-lg px-3 py-2 break-all">
                目标文件：{diffModal.filePath}（写入前自动备份至 .newmind.bak）
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-gray-400">写入前（原配置）</div>
                  <pre className="h-64 overflow-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3 text-[11px] font-mono text-gray-500 whitespace-pre-wrap">
                    {diffModal.beforeContent || '（文件尚不存在，将新建）'}
                  </pre>
                </div>
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    写入后（增量合并预览）
                  </div>
                  <pre className="h-64 overflow-auto rounded-xl border border-emerald-500/30 bg-[var(--surface-inspector)] p-3 text-[11px] font-mono text-gray-800 whitespace-pre-wrap">
                    {diffModal.afterContent}
                  </pre>
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDiffModal(null)}
                className="apple-btn-secondary h-8.5 px-3.5 text-[12px]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={applyingInstall}
                onClick={handleConfirmApply}
                className="apple-btn-primary h-8.5 px-4 text-[12px]"
              >
                {applyingInstall ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                {diffModal.action === 'install' ? '确认安全写入' : '确认安全卸载'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
