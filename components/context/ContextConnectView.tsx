'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
} from 'lucide-react';
import type {
  BrainLayer,
  BrainProjectSummary,
  DigestTargetConfig,
  RecallContextResponse,
} from '@/lib/brain/types';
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
  const [showJsonConfig, setShowJsonConfig] = useState(false);

  // Prompt digest sync
  const [loadingDigest, setLoadingDigest] = useState(true);
  const [publishing, setPublishing] = useState(false);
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

  const [toast, setToast] = useState<string | null>(null);
  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };

  useEffect(() => {
    setOrigin(window.location.origin);
    Promise.all([
      fetch('/api/brain/digest').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/brain/overview').then((r) => (r.ok ? r.json() : null)),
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

  return (
    <div className="flex h-full w-full flex-col bg-[var(--surface-canvas)] overflow-hidden">
      <header className="h-14 px-7 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900">接入与检索</h1>
          {toast && <span className="text-[11.5px] text-gray-400">· {toast}</span>}
        </div>
        <span className="font-mono text-[11px] text-gray-400">
          MCP · {MCP_CORE_TOOLS_CATALOG.length} tools
        </span>
      </header>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
        {/* 左栏：MCP 端点 + 提示词同步 */}
        <div className="lg:col-span-5 overflow-y-auto p-6 space-y-7">
          {/* MCP 服务 */}
          <section className="space-y-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-gray-900">
                <Terminal className="h-3.5 w-3.5 text-gray-400" />
                MCP Endpoint
              </div>
              <span className="font-mono text-[11px] text-gray-400">
                7 个核心工具 · 只读 4 个
              </span>
            </div>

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
                  {copiedKey === 'ro' ? '已复制' : '只读'}
                </button>
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowJsonConfig((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] text-gray-400 hover:text-gray-900"
              >
                {showJsonConfig ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                客户端 JSON 配置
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

            {/* 7 个核心工具清单与作用说明 */}
            <div className="space-y-2 pt-1">
              <div className="text-[11.5px] font-medium text-gray-500">
                开放工具清单（{MCP_CORE_TOOLS_CATALOG.length}）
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
          </section>

          {/* 提示词自动同步 */}
          <section className="space-y-3.5 border-t border-[var(--border-hairline)] pt-6">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-gray-900">
                <FileCode2 className="h-3.5 w-3.5 text-gray-400" />
                全局提示词同步
              </div>
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                  {charCount} / {budgetChars}
                </span>
                <button
                  type="button"
                  onClick={handlePublish}
                  disabled={publishing}
                  className="apple-btn-primary h-7 px-2.5 text-[11.5px]"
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

            <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
              {targets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => toggleTarget(t.id)}
                  className="w-full text-left flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[var(--surface-inspector)] transition-colors first:rounded-t-xl last:rounded-b-xl"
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
                  <span className="text-[11px] text-gray-400 shrink-0">
                    {t.enabled ? '已选' : '未选'}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3 text-[11.5px] text-gray-500">
              <div className="flex items-center gap-2">
                <span>上限</span>
                <input
                  type="range"
                  min={2000}
                  max={10000}
                  step={500}
                  value={budgetChars}
                  onChange={(e) => setBudgetChars(Number(e.target.value))}
                  className="w-24 accent-gray-900 dark:accent-white"
                />
              </div>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWhy}
                  onChange={(e) => setIncludeWhy(e.target.checked)}
                  className="rounded accent-gray-900"
                />
                含背景说明
              </label>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] text-gray-400 hover:text-gray-900"
              >
                {showPreview ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                预览编译内容
              </button>
              {showPreview && (
                <pre className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3 text-[11px] font-mono text-gray-600 whitespace-pre-wrap leading-relaxed">
                  {loadingDigest ? '加载中...' : digestText || '暂无可同步内容'}
                </pre>
              )}
            </div>
          </section>
        </div>

        {/* 右栏：Spotlight 风格的上下文检索试炼场 */}
        <div className="lg:col-span-7 flex flex-col min-h-0 overflow-hidden bg-[var(--surface-inspector)]/40">
          <div className="p-6 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] space-y-3 shrink-0">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-gray-900">检索试炼场</span>
              <span className="font-mono text-[11px] text-gray-400">recall_context</span>
            </div>

            <form onSubmit={handleSearch} className="space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="模拟外部 AI 提问，测试上下文命中效果..."
                    className="apple-input h-9.5 pl-9 pr-3 text-[13px]"
                  />
                </div>
                <select
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  className="apple-input h-9.5 w-36 text-[12px]"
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
                <button
                  type="submit"
                  disabled={searching || !query.trim()}
                  className="apple-btn-primary h-9.5 px-4 text-[12.5px] shrink-0"
                >
                  {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : '检索'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setRouteMode('auto')}
                    className={`rounded-md px-2.5 py-0.5 font-medium ${
                      routeMode === 'auto'
                        ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                        : 'text-gray-500'
                    }`}
                  >
                    自动路由
                  </button>
                  <button
                    type="button"
                    onClick={() => setRouteMode('explicit')}
                    className={`rounded-md px-2.5 py-0.5 font-medium ${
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
              <div className="flex h-full items-center justify-center p-8 text-[12.5px] text-gray-400">
                输入关键词测试外部 AI 将会获取的上下文片段与排序
              </div>
            ) : result.items.length === 0 ? (
              <div className="flex h-full items-center justify-center p-8 text-[12.5px] text-gray-400">
                未命中相关上下文
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                <div className="px-6 py-2.5 bg-[var(--surface-inspector)] flex items-center justify-between text-[11px] font-mono text-gray-400">
                  <span>
                    {result.total} hits · {result.routed_mode}
                    {result.matched_project ? ` · ${result.matched_project.name}` : ''}
                  </span>
                  <span>{result.searched_layers.map((l) => SOURCE_BADGE[l]).join(' / ')}</span>
                </div>
                {result.items.map((item) => (
                  <div key={`${item.layer}-${item.id}`} className="px-6 py-4 space-y-1.5 bg-[var(--surface-canvas)]">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] text-gray-600 shrink-0">
                          {SOURCE_BADGE[item.layer]}
                        </span>
                        <span className="text-[13px] font-medium text-gray-900 truncate">
                          {item.title}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-gray-400 tabular-nums shrink-0">
                        {Math.round(item.score * 100)}%
                      </span>
                    </div>
                    <p className="text-[12.5px] text-gray-500 whitespace-pre-wrap leading-relaxed">
                      {item.snippet}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
