'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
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

const CLIENT_PRESETS: Array<{ key: string; label: string }> = [
  { key: '', label: '通用' },
  { key: 'claude_code', label: 'Claude Code' },
  { key: 'antigravity', label: 'Antigravity' },
  { key: 'cursor', label: 'Cursor' },
  { key: 'workbuddy', label: 'WorkBuddy' },
  { key: 'codex', label: 'Codex CLI' },
];

export default function ContextConnectView() {
  const [origin, setOrigin] = useState('');
  const [clientTag, setClientTag] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showManualSection, setShowManualSection] = useState(false);
  const [showJsonConfig, setShowJsonConfig] = useState(false);

  // Prompt digest sync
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

  // Spotlight retrieval playground
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [routeMode, setRouteMode] = useState<'auto' | 'explicit'>('auto');
  const [selectedSources, setSelectedSources] = useState<BrainLayer[]>(['brain', 'notes', 'kb']);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<RecallContextResponse | null>(null);

  // One-click safe client installer
  const [installClients, setInstallClients] = useState<ClientInstallStatus[]>([]);
  const [installReadonly, setInstallReadonly] = useState(false);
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

  const handlePreviewMcp = async (client: ClientInstallStatus, action: 'install' | 'uninstall') => {
    try {
      const res = await fetch('/api/brain/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview_mcp',
          clientId: client.id,
          origin,
          readonly: installReadonly,
          op: action,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '生成配置预览失败');
      setDiffModal({
        kind: 'mcp',
        clientId: client.id,
        title: `${action === 'install' ? '一键写入' : '安全卸载'} ${client.label} MCP 配置`,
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
        body: JSON.stringify({
          action: 'preview_hook',
          origin,
          op: action,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '生成 Hook 预览失败');
      setDiffModal({
        kind: 'hook',
        title: `${action === 'install' ? '安装' : '卸载'} Claude Code 对话结束自动入湖 Hook`,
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
              readonly: installReadonly,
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
      await loadClients(origin, installReadonly);
      notify(
        diffModal.action === 'install'
          ? '已安全写入配置（原文件已自动备份为 .newmind.bak）'
          : '已安全移除 NewMind 配置项'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败');
    } finally {
      setApplyingInstall(false);
    }
  };

  const mcpUrl = origin
    ? `${origin}/api/mcp${clientTag ? `?client=${clientTag}` : ''}`
    : '';
  const readonlyUrl = origin
    ? `${origin}/api/mcp?mode=readonly${clientTag ? `&client=${clientTag}` : ''}`
    : '';
  const mcpSnippet = JSON.stringify(
    { mcpServers: { newmind: { type: 'http', url: mcpUrl } } },
    null,
    2
  );

  const copy = async (key: string, text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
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

  const installedCount = installClients.filter((c) => c.installed).length;

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      <header className="h-14 px-7 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900">接入外部 AI</h1>
          <span className="h-3.5 w-[1px] bg-[var(--border-hairline)]" />
          <span className="text-[12px] text-gray-400 truncate">
            一键配置 MCP 客户端与全局提示词同步
          </span>
          {toast && <span className="text-[11.5px] text-gray-500 truncate">· {toast}</span>}
        </div>
        <span className="font-mono text-[11px] text-gray-400 shrink-0">
          {installedCount > 0 ? `已接入 ${installedCount} 个客户端` : '暂未接入客户端'}
        </span>
      </header>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
        {/* 左主栏（7/12）：一键接入 → 全局提示词同步 → 折叠的开发者手动配置 */}
        <div className="lg:col-span-7 overflow-y-auto p-6 space-y-7">
          {/* 1. 一键安全接入主流 AI 客户端 */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-900">
                <Plug className="h-3.5 w-3.5 text-gray-400" />
                一键安全接入本机 AI 客户端
              </div>
              <label className="flex items-center gap-1.5 text-[11.5px] text-gray-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={installReadonly}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setInstallReadonly(next);
                    void loadClients(origin, next);
                  }}
                  className="rounded accent-gray-900"
                />
                以只读模式接入
              </label>
            </div>
            <p className="text-[11.5px] text-gray-400 leading-relaxed">
              写入前会展示完整 Diff 预览并自动备份原文件（<code className="font-mono">.newmind.bak</code>），绝不覆盖你原有的其他 MCP 服务。
            </p>
            {installReadonly && (
              <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11.5px] text-amber-700 dark:text-amber-400">
                当前为只读模式：接下来点击「一键接入 / 更新」写入的配置，外部 AI 仅可检索上下文，无法写入或修改记忆。
              </div>
            )}
            <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
              {installClients.map((client) => (
                <div key={client.id} className="px-4 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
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
                        <span className="text-[13px] font-medium text-gray-900">{client.label}</span>
                        {client.installed ? (
                          <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                            已接入
                          </span>
                        ) : client.detected ? (
                          <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500">
                            已检测到
                          </span>
                        ) : null}
                      </div>
                      <div className="pl-3.5 text-[10.5px] font-mono text-gray-400 truncate mt-0.5">
                        {client.configPath}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handlePreviewMcp(client, 'install')}
                        className={
                          client.installed
                            ? 'apple-btn-secondary h-7.5 px-2.5 text-[11.5px]'
                            : 'apple-btn-primary h-7.5 px-3 text-[11.5px]'
                        }
                      >
                        {client.installed ? '更新配置' : '一键接入'}
                      </button>
                      {client.installed && (
                        <button
                          type="button"
                          onClick={() => void handlePreviewMcp(client, 'uninstall')}
                          title="安全卸载"
                          className="flex h-7.5 w-7.5 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-gray-400 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {client.supportsHook && (
                    <div className="pl-3.5 pt-1.5 flex items-center justify-between gap-2 text-[11px] border-t border-dashed border-[var(--border-hairline)]">
                      <span className="text-gray-500">
                        可选自动触发：对话结束时自动通知 NewMind 同步最新记录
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
          </section>

          {/* 2. 全局提示词同步（紧跟一键接入，不再被开发文档隔开） */}
          <section className="space-y-3.5 border-t border-[var(--border-hairline)] pt-6">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-900">
                <FileCode2 className="h-3.5 w-3.5 text-gray-400" />
                全局提示词文件同步（可选）
                {digestDirty && (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                    未保存
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                  {charCount} / {budgetChars} 字
                </span>
                <button
                  type="button"
                  onClick={handlePublish}
                  disabled={publishing}
                  className={
                    digestDirty
                      ? 'apple-btn-primary h-7.5 px-3 text-[11.5px]'
                      : 'apple-btn-secondary h-7.5 px-3 text-[11.5px]'
                  }
                >
                  {publishing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  保存并同步
                </button>
              </div>
            </div>
            <p className="text-[11.5px] text-gray-400 leading-relaxed">
              将核心置顶记忆以安全区块写入 CLAUDE.md / AGENTS.md / GEMINI.md，即使不触发 MCP 调用也能生效。
            </p>

            <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
              {targets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => toggleTarget(t.id)}
                  className="w-full text-left flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--surface-inspector)] transition-colors first:rounded-t-xl last:rounded-b-xl"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                          t.synced ? 'bg-emerald-500' : t.enabled ? 'bg-gray-900 dark:bg-white' : 'bg-gray-300'
                        }`}
                      />
                      <span className="text-[12.5px] font-medium text-gray-900 truncate">
                        {t.label}
                      </span>
                    </div>
                    <div className="pl-3.5 text-[10.5px] font-mono text-gray-400 truncate">
                      {t.filePath}
                    </div>
                  </div>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium shrink-0 ${
                      t.enabled
                        ? 'bg-gray-900/5 text-gray-900 dark:bg-white/10 dark:text-white'
                        : 'text-gray-400'
                    }`}
                  >
                    {t.enabled ? '已启用' : '未启用'}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-gray-500">
              <div className="flex items-center gap-2">
                <span>字数上限</span>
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
                  className="w-28 accent-gray-900 dark:accent-white"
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
                包含背景说明
              </label>
              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] text-gray-500 hover:text-gray-900"
              >
                {showPreview ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                预览生成内容
              </button>
            </div>

            {showPreview && (
              <pre className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3 text-[11px] font-mono text-gray-600 whitespace-pre-wrap leading-relaxed">
                {loadingDigest ? '加载中...' : digestText || '暂无可同步内容'}
              </pre>
            )}
          </section>

          {/* 3. 手动配置与开放工具说明（默认折叠，供开发者或其他客户端使用） */}
          <section className="border-t border-[var(--border-hairline)] pt-5">
            <button
              type="button"
              onClick={() => setShowManualSection((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left group"
            >
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-gray-600 group-hover:text-gray-900">
                <Terminal className="h-3.5 w-3.5 text-gray-400" />
                手动配置 MCP 地址与开放工具说明（开发者）
              </div>
              <span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
                {MCP_CORE_TOOLS_CATALOG.length} 个工具
                {showManualSection ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </span>
            </button>

            {showManualSection && (
              <div className="mt-4 space-y-4">
                <div className="flex flex-wrap items-center gap-1">
                  {CLIENT_PRESETS.map((preset) => {
                    const active = clientTag === preset.key;
                    return (
                      <button
                        key={preset.key || 'generic'}
                        type="button"
                        onClick={() => setClientTag(preset.key)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                          active
                            ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                            : 'text-gray-500 hover:text-gray-900 hover:bg-[var(--surface-subtle)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-3 py-2">
                    <code className="text-[11.5px] font-mono text-gray-800 truncate">{mcpUrl || '...'}</code>
                    <button
                      type="button"
                      onClick={() => copy('mcp', mcpUrl)}
                      className="text-gray-400 hover:text-gray-900 shrink-0"
                      title="复制默认端点"
                    >
                      {copiedKey === 'mcp' ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-3 py-1.5">
                    <code className="text-[11px] font-mono text-gray-500 truncate">{readonlyUrl || '...'}</code>
                    <button
                      type="button"
                      onClick={() => copy('ro', readonlyUrl)}
                      className="text-[11px] text-gray-400 hover:text-gray-900 shrink-0"
                    >
                      {copiedKey === 'ro' ? '已复制' : '复制只读'}
                    </button>
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setShowJsonConfig((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11.5px] text-gray-500 hover:text-gray-900"
                  >
                    {showJsonConfig ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    查看 JSON 配置片段
                  </button>
                  {showJsonConfig && (
                    <div className="mt-2 relative">
                      <pre className="rounded-lg bg-[var(--surface-subtle)] border border-[var(--border-hairline)] p-3 text-[11px] font-mono text-gray-600 overflow-x-auto">
                        {mcpSnippet}
                      </pre>
                      <button
                        type="button"
                        onClick={() => copy('json', mcpSnippet)}
                        className="absolute right-2 top-2 rounded-md bg-[var(--surface-elevated)] border border-[var(--border-hairline)] px-2 py-0.5 text-[10.5px] text-gray-600"
                      >
                        {copiedKey === 'json' ? '已复制' : '复制'}
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-2 pt-1">
                  <div className="text-[11.5px] font-medium text-gray-500">
                    开放的 MCP 工具（{MCP_CORE_TOOLS_CATALOG.length}）
                  </div>
                  <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60">
                    {MCP_CORE_TOOLS_CATALOG.map((tool) => (
                      <div key={tool.name} className="px-3.5 py-2.5 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <code className="font-mono text-[11.5px] font-semibold text-gray-900">
                              {tool.name}
                            </code>
                            <span className="text-[11.5px] text-gray-500 truncate">{tool.label}</span>
                          </div>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${
                              tool.readOnly
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                : 'bg-[var(--surface-subtle)] text-gray-500'
                            }`}
                          >
                            {tool.readOnly ? '只读' : '写入'}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-gray-500 leading-relaxed">
                          {tool.description}
                        </p>
                      </div>
                    ))}
                  </div>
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

      {/* 安全写入 Diff 预览确认弹窗 */}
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
