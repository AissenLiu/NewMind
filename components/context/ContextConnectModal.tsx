'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Plug,
  Search,
  Shield,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type {
  BrainLayer,
  BrainProjectSummary,
  RecallContextResponse,
} from '@/lib/brain/types';
import { MCP_CORE_TOOLS_CATALOG } from '@/lib/mcp/catalog';
import { registerOverlayEscape } from '@/lib/overlay-stack';
import { openContextAccessModal } from '@/components/context/ContextAccessModal';

export const CONTEXT_CONNECT_EVENT = 'newmind:open-context-connect';

export function openContextConnectModal() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CONTEXT_CONNECT_EVENT));
}

const SOURCE_OPTIONS: Array<{ key: BrainLayer; label: string }> = [
  { key: 'sessions', label: 'AI 对话' },
  { key: 'notes', label: '笔记' },
  { key: 'ideas', label: '灵感' },
  { key: 'kb', label: '知识库' },
  { key: 'tasks', label: '待办' },
];

const SOURCE_BADGE: Record<BrainLayer, string> = {
  notes: '笔记',
  ideas: '灵感',
  kb: '知识库',
  tasks: '待办',
  sessions: '对话',
};

export default function ContextConnectModal() {
  const pathname = usePathname();
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState('');
  const [readonlyMode, setReadonlyMode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showDeveloper, setShowDeveloper] = useState(false);

  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);

  // Quick recall test
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [routeMode, setRouteMode] = useState<'auto' | 'explicit'>('auto');
  const [selectedSources, setSelectedSources] = useState<BrainLayer[]>([
    'sessions',
    'notes',
    'ideas',
    'kb',
    'tasks',
  ]);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<RecallContextResponse | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  // 监听全局打开事件
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(CONTEXT_CONNECT_EVENT, onOpen);
    return () => window.removeEventListener(CONTEXT_CONNECT_EVENT, onOpen);
  }, []);

  // 支持通过 ?connect=1 查询参数自动拉起接入弹窗
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('connect') === '1') {
      setOpen(true);
      sp.delete('connect');
      const nextSearch = sp.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
    }
  }, [pathname]);

  // 弹窗打开时加载当前站点地址与项目列表，并校验 Pro 状态
  useEffect(() => {
    if (!open) return;
    setOrigin(window.location.origin);

    let active = true;
    fetch('/api/brain/overview')
      .then((r) => (r.ok ? r.json() : null))
      .then((ov) => {
        if (!active || !ov) return;
        if (ov.proActive === false) {
          setOpen(false);
          router.push('/context');
          return;
        }
        if (ov.projects) {
          setProjects(ov.projects as BrainProjectSummary[]);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [open, router]);

  // Esc 关闭弹窗
  useEffect(() => {
    if (!open) return;
    return registerOverlayEscape(() => {
      close();
    });
  }, [open, close]);

  const activeUrl = useMemo(() => {
    if (!origin) return '';
    return `${origin}/api/mcp${readonlyMode ? '?mode=readonly' : ''}`;
  }, [origin, readonlyMode]);

  const connectPrompt = useMemo(() => {
    const url = activeUrl || 'http://127.0.0.1:38749/api/mcp';
    const modeNote = readonlyMode
      ? '（只读模式：仅查找本地资料，不会写入或修改数据）'
      : '';

    return [
      `请帮我把本地的 NewMind MCP 服务接入到你的配置中：`,
      '',
      `- 服务名：newmind`,
      `- 类型：http（Streamable HTTP）`,
      `- 地址：${url}${modeNote}`,
      '',
      `要求：`,
      `1. 增量添加到现有 MCP 配置中，不要覆盖其他已有的 MCP 服务（可在 URL 上追加你的工具标识，如 ${readonlyMode ? '&' : '?'}client=claude_code / cursor / codex / antigravity）。`,
      `2. 以后遇到需要了解我之前的 AI 对话记录、项目背景、笔记、灵感白板（手绘 / 思维）、待办或知识库资料的问题时，优先调用 newmind 的 recall_context 查找本地资料。`,
      ...(readonlyMode
        ? [`3. 读取白板内容时可使用 read_idea_board（只读）。`]
        : [
            `3. 当我让你绘制、梳理或读取手绘草图与架构流程图时，可调用 read_idea_board、write_sketch_board（手绘）与 write_diagram_board（思维）。`,
          ]),
      `4. 配置完成后，请立即调用一次 recall_context 验证连通性。`,
    ].join('\n');
  }, [activeUrl, readonlyMode]);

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
          enforce_access_policy: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '搜索失败');
      setResult(data as RecallContextResponse);
    } catch (err) {
      notify(err instanceof Error ? err.message : '搜索失败');
    } finally {
      setSearching(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/28 backdrop-blur-sm p-4 sm:p-6 animate-apple-backdrop"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="context-connect-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-5xl h-[min(86vh,700px)] overflow-hidden bg-[var(--surface-canvas)]"
      >
        <header className="h-14 px-6 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gray-900 text-white shrink-0">
              <Plug className="h-3.5 w-3.5" />
            </span>
            <h2
              id="context-connect-modal-title"
              className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900 shrink-0"
            >
              接入外部 AI
            </h2>
            <span className="hidden sm:inline-block h-3.5 w-[1px] bg-[var(--border-hairline)] shrink-0" />
            <span className="hidden sm:inline text-[12px] text-gray-400 truncate">
              复制一句话发给你的 AI，让它自己完成接入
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
              onClick={close}
              aria-label="关闭接入弹窗"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 grid grid-cols-1 md:grid-cols-12 min-h-0 overflow-y-auto md:overflow-hidden divide-y md:divide-y-0 md:divide-x divide-[var(--border-hairline)]">
          {/* 左主栏（7/12）：一句话接入提示词 + 可选开发者参考 */}
          <div className="md:col-span-7 min-h-0 overflow-y-auto p-5 space-y-4">
            <section className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-5 space-y-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gray-900 text-white shrink-0">
                    <Sparkles className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-gray-900">
                      复制这段话发给你的 AI
                    </h3>
                    <p className="text-[11.5px] text-gray-400">
                      适用于 Claude Code、Cursor、Antigravity、Codex 等常用 AI 工具
                    </p>
                  </div>
                </div>

                <label className="flex items-center gap-1.5 text-[11.5px] text-gray-500 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={readonlyMode}
                    onChange={(e) => setReadonlyMode(e.target.checked)}
                    className="rounded accent-gray-900"
                  />
                  仅允许读取（只读）
                </label>
              </div>

              <p className="text-[12px] text-gray-500">
                下面这段是给 AI 看的连接说明，不用看懂，直接复制发给它就行
              </p>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-4">
                <pre className="text-[12.5px] text-gray-800 whitespace-pre-wrap break-all font-sans leading-relaxed select-all">
                  {connectPrompt}
                </pre>
              </div>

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
                  onClick={() => void copy('url', activeUrl, '已复制本地连接地址')}
                  className="apple-btn-secondary h-9.5 px-3.5 text-[12px]"
                >
                  {copiedKey === 'url' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Terminal className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === 'url' ? '已复制地址' : '仅复制连接地址'}
                </button>
              </div>

              <div className="pt-2 border-t border-[var(--border-hairline)] grid grid-cols-3 gap-2 text-[11px] text-gray-400">
                <div>
                  <span className="font-mono text-gray-600 mr-1">01</span>点击上方复制
                </div>
                <div>
                  <span className="font-mono text-gray-600 mr-1">02</span>粘贴发给你的 AI
                </div>
                <div>
                  <span className="font-mono text-gray-600 mr-1">03</span>AI 自动接入并测试
                </div>
              </div>
            </section>

            {/* 开发者参考（默认折叠，仅看 JSON 与工具清单，不改本机任何文件） */}
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
              <button
                type="button"
                onClick={() => setShowDeveloper((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[var(--surface-inspector)]/50 transition-colors rounded-xl"
              >
                <span className="text-[12px] font-medium text-gray-500">
                  手动配置与已开放能力（{MCP_CORE_TOOLS_CATALOG.length} 项）
                </span>
                {showDeveloper ? (
                  <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />
                )}
              </button>

              {showDeveloper && (
                <div className="px-4 pb-4 pt-2 border-t border-[var(--border-hairline)] space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-gray-600">
                      <span>手动配置片段（JSON）</span>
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
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-medium text-gray-600">已开放的能力</div>
                    <div className="flex flex-wrap gap-1.5">
                      {MCP_CORE_TOOLS_CATALOG.map((tool) => (
                        <span
                          key={tool.name}
                          title={`${tool.name}：${tool.description}`}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-2 py-0.5 text-[11px] text-gray-700"
                        >
                          <span>{tool.label}</span>
                          <span className="text-[9.5px] text-gray-400">
                            {tool.readOnly ? '只读' : '可写入'}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* 右侧辅栏（5/12）：搜索测试 */}
          <div className="md:col-span-5 flex flex-col min-h-0 overflow-hidden bg-[var(--surface-inspector)]/40">
            <div className="p-5 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] space-y-3 shrink-0">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-gray-900">搜索测试</span>
                <span className="text-[11px] text-gray-400">试试外部 AI 能搜到什么</span>
              </div>

              <form onSubmit={handleSearch} className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="输入问题或关键词试搜一下..."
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
                    <option value="">全部项目</option>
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
                              ? 'border-gray-900 bg-gray-900 text-white'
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
                  输入一个问题，看看外部 AI 能查到哪些本地对话、笔记、知识库或待办
                </div>
              ) : result.degraded_reason === 'mcp_paused' ? (
                <div className="flex h-full flex-col items-center justify-center p-8 text-center gap-2.5 text-[12.5px] text-red-600 dark:text-red-400">
                  <span>外部 AI 访问已在「访问权限」中暂停，目前无法查找任何内容</span>
                  <button
                    type="button"
                    onClick={() => openContextAccessModal('access')}
                    className="apple-btn-secondary h-7.5 px-3 text-[11.5px]"
                  >
                    <Shield className="h-3.5 w-3.5" />
                    前往访问权限恢复
                  </button>
                </div>
              ) : result.items.length === 0 ? (
                <div className="flex h-full items-center justify-center p-8 text-[12.5px] text-gray-400">
                  没有找到相关本地资料
                  {(result.access_summary?.filtered_by_policy ?? 0) > 0
                    ? `（已按访问权限隐藏 ${result.access_summary?.filtered_by_policy} 条受限内容）`
                    : ''}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)]">
                  <div className="px-5 py-2 bg-[var(--surface-inspector)] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-gray-400">
                    <span>
                      查到 {result.total} 条
                      {result.matched_project ? ` · ${result.matched_project.name}` : ''}
                      {(result.stale_count ?? 0) > 0 ? ` · ${result.stale_count} 条较旧` : ''}
                      {(result.access_summary?.filtered_by_policy ?? 0) > 0
                        ? ` · 已拦截 ${result.access_summary?.filtered_by_policy} 条`
                        : ''}
                      {(result.access_summary?.redacted_count ?? 0) > 0
                        ? ` · 已隐藏敏感信息 ${result.access_summary?.redacted_count} 处`
                        : ''}
                    </span>
                    <span>{result.searched_layers.map((l) => SOURCE_BADGE[l]).join(' / ')}</span>
                  </div>
                  {result.items.map((item) => (
                    <div
                      key={`${item.layer}-${item.id}`}
                      className="px-5 py-3.5 space-y-1.5 bg-[var(--surface-canvas)]"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] text-gray-600 shrink-0">
                            {SOURCE_BADGE[item.layer]}
                          </span>
                          {item.open_url ? (() => {
                            let internalHref: string | null = null;
                            if (item.open_url.startsWith('/')) {
                              internalHref = item.open_url;
                            } else {
                              try {
                                const parsed = new URL(item.open_url);
                                if (
                                  parsed.hostname === '127.0.0.1' ||
                                  parsed.hostname === 'localhost' ||
                                  (typeof window !== 'undefined' && parsed.origin === window.location.origin)
                                ) {
                                  internalHref = `${parsed.pathname}${parsed.search}${parsed.hash}`;
                                }
                              } catch {}
                            }
                            return internalHref ? (
                              <Link
                                href={internalHref}
                                onClick={close}
                                className="text-[12.5px] font-medium text-gray-900 hover:underline truncate"
                              >
                                {item.title}
                              </Link>
                            ) : (
                              <a
                                href={item.open_url}
                                target="_blank"
                                rel="noreferrer"
                                onClick={close}
                                className="text-[12.5px] font-medium text-gray-900 hover:underline truncate"
                              >
                                {item.title}
                              </a>
                            );
                          })() : (
                            <span className="text-[12.5px] font-medium text-gray-900 truncate">
                              {item.title}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.freshness && item.freshness.status !== 'fresh' && (
                            <span
                              title={item.freshness.warning}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                item.freshness.status === 'stale'
                                  ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              {item.freshness.status === 'stale' ? '需核实' : '较旧'}
                            </span>
                          )}
                          <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                            相关度 {Math.round(item.score * 100)}%
                          </span>
                        </div>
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
      </div>
    </div>
  );
}
