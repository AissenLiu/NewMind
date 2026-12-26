'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Check,
  Database,
  FolderGit2,
  LayoutList,
  Loader2,
  Lock,
  MessageSquare,
  NotebookText,
  Power,
  Shield,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  BrainLayer,
  BrainProjectSummary,
  BrainSettingsRecord,
  McpAccessPolicy,
  McpProjectScopeMode,
  McpWriteMode,
} from '@/lib/brain/types';

export const CONTEXT_ACCESS_EVENT = 'newmind:open-context-access';
export const CONTEXT_ACCESS_UPDATED_EVENT = 'newmind:access-policy-updated';

export function openContextAccessModal() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CONTEXT_ACCESS_EVENT));
}

const LAYER_OPTIONS: Array<{
  key: BrainLayer;
  label: string;
  desc: string;
  icon: typeof Database;
}> = [
  { key: 'sessions', label: 'AI 会话', desc: '本机 14 端 AI 对话全文（FTS5）', icon: MessageSquare },
  { key: 'notes', label: '笔记', desc: '双链笔记（隐私标签自动屏蔽）', icon: NotebookText },
  { key: 'kb', label: '知识库', desc: '外部资料文档、百科与图谱', icon: Database },
  { key: 'tasks', label: '待办', desc: '今日待办与实时工作态', icon: LayoutList },
];

const WRITE_MODES: Array<{
  id: McpWriteMode;
  title: string;
  desc: string;
}> = [
  {
    id: 'disabled',
    title: '全局只读',
    desc: '仅允许检索与读原文，彻底禁止外部 AI 写入任何内容',
  },
  {
    id: 'full',
    title: '允许写入',
    desc: '允许外部 AI 沉淀笔记与管理待办（仍受密钥硬拦截保护）',
  },
];

export default function ContextAccessModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [policy, setPolicy] = useState<McpAccessPolicy | null>(null);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2800);
  }, []);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(CONTEXT_ACCESS_EVENT, onOpen);
    return () => window.removeEventListener(CONTEXT_ACCESS_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    Promise.all([
      fetch('/api/brain/settings').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/brain/overview').then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([st, ov]) => {
        if (!active) return;
        if (ov && ov.proActive === false) {
          setOpen(false);
          router.push('/context');
          return;
        }
        if (st) {
          setPolicy((st as BrainSettingsRecord).access_policy);
        }
        if (ov?.projects) {
          setProjects((ov.projects as BrainProjectSummary[]).filter((p) => p.project_key !== 'global'));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, router]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  const patchPolicy = async (
    patch: Partial<McpAccessPolicy>,
    successMsg?: string
  ) => {
    if (!policy) return;
    const optimistic: McpAccessPolicy = {
      ...policy,
      ...patch,
      allowed_layers: {
        ...policy.allowed_layers,
        ...(patch.allowed_layers ?? {}),
      },
    };
    setPolicy(optimistic);
    try {
      setSaving(true);
      const res = await fetch('/api/brain/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_policy: patch }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || '保存权限策略失败');
      }
      const updated = (await res.json()) as BrainSettingsRecord;
      setPolicy(updated.access_policy);
      window.dispatchEvent(
        new CustomEvent(CONTEXT_ACCESS_UPDATED_EVENT, { detail: updated.access_policy })
      );
      if (successMsg) notify(successMsg);
    } catch (err) {
      setPolicy(policy);
      notify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const toggleProjectKey = (key: string) => {
    if (!policy) return;
    const exists = policy.project_keys.includes(key);
    const nextKeys = exists
      ? policy.project_keys.filter((k) => k !== key)
      : [...policy.project_keys, key];
    void patchPolicy({ project_keys: nextKeys }, '已更新项目访问范围');
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/28 backdrop-blur-sm p-4 sm:p-6 animate-apple-backdrop"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="context-access-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-2xl max-h-[88vh] overflow-hidden bg-[var(--surface-canvas)]"
      >
        <header className="h-14 px-6 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`flex h-7 w-7 items-center justify-center rounded-lg shrink-0 ${
                policy && !policy.mcp_enabled
                  ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                  : 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
              }`}
            >
              {policy && !policy.mcp_enabled ? (
                <ShieldAlert className="h-3.5 w-3.5" />
              ) : (
                <Shield className="h-3.5 w-3.5" />
              )}
            </span>
            <h2
              id="context-access-modal-title"
              className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900 shrink-0"
            >
              MCP 权限管控
            </h2>
            <span className="hidden sm:inline-block h-3.5 w-[1px] bg-[var(--border-hairline)] shrink-0" />
            <span className="hidden sm:inline text-[12px] text-gray-400 truncate">
              统一控制外部 AI 可读范围、写入级别与出站脱敏
            </span>
            {toast && (
              <span className="text-[11.5px] text-emerald-600 dark:text-emerald-400 truncate">
                · {toast}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-400" />}
            <button
              type="button"
              onClick={close}
              aria-label="关闭权限管控弹窗"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {loading || !policy ? (
          <div className="flex h-64 items-center justify-center text-gray-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            {/* 1. 全局 MCP 熔断开关 */}
            <section
              className={`rounded-2xl border p-4 flex items-center justify-between gap-4 transition-colors ${
                policy.mcp_enabled
                  ? 'border-[var(--border-hairline)] bg-[var(--surface-elevated)]'
                  : 'border-red-500/35 bg-red-500/5'
              }`}
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      policy.mcp_enabled ? 'bg-emerald-500' : 'bg-red-500'
                    }`}
                  />
                  <span className="text-[13.5px] font-semibold text-gray-900">
                    {policy.mcp_enabled ? 'MCP 外部访问已开启' : 'MCP 服务已暂停（全局熔断）'}
                  </span>
                </div>
                <p className="text-[11.5px] text-gray-500">
                  {policy.mcp_enabled
                    ? '本机已接入的 AI 客户端可按下方规则访问 NewMind 上下文'
                    : '所有外部 AI 的 MCP 请求都会被立即拒绝并记入 MCP 调用记录'}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  void patchPolicy(
                    { mcp_enabled: !policy.mcp_enabled },
                    policy.mcp_enabled ? '已暂停 MCP 外部访问' : '已恢复 MCP 外部访问'
                  )
                }
                className={`h-8.5 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer ${
                  policy.mcp_enabled
                    ? 'border border-red-500/30 bg-red-500/8 text-red-600 hover:bg-red-500/15 dark:text-red-400'
                    : 'apple-btn-primary'
                }`}
              >
                <Power className="h-3.5 w-3.5" />
                {policy.mcp_enabled ? '一键暂停' : '恢复服务'}
              </button>
            </section>

            {/* 2. 写入权限模式 */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-gray-900">写入权限级别</h3>
                <span className="text-[11px] text-gray-400">切换立即生效</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {WRITE_MODES.map((m) => {
                  const normalizedWriteMode =
                    policy.write_mode === 'disabled' ? 'disabled' : 'full';
                  const active = normalizedWriteMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        void patchPolicy({ write_mode: m.id }, `已切换为「${m.title}」模式`)
                      }
                      className={`rounded-xl border p-3 text-left transition-all cursor-pointer space-y-1 ${
                        active
                          ? 'border-gray-900 bg-gray-900/[0.04] dark:border-white dark:bg-white/[0.06]'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)] hover:border-gray-400/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-gray-900">
                          {m.title}
                        </span>
                        {active && (
                          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-gray-900 text-white dark:bg-white dark:text-gray-900">
                            <Check className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-gray-500 leading-relaxed">{m.desc}</p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. 数据源访问白名单 */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-gray-900">允许外部 AI 读取的数据源</h3>
                <span className="text-[11px] text-gray-400">关闭后检索与原文穿透都会拦截</span>
              </div>
              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                {LAYER_OPTIONS.map((layer) => {
                  const Icon = layer.icon;
                  const enabled = policy.allowed_layers[layer.key] !== false;
                  return (
                    <div
                      key={layer.key}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Icon className="h-4 w-4 text-gray-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-gray-900">
                            {layer.label}
                          </div>
                          <div className="text-[11px] text-gray-400 truncate">{layer.desc}</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void patchPolicy(
                            {
                              allowed_layers: {
                                ...policy.allowed_layers,
                                [layer.key]: !enabled,
                              },
                            },
                            `${!enabled ? '已开放' : '已禁止'}外部 AI 读取「${layer.label}」`
                          )
                        }
                        className={`h-7 px-3 rounded-lg text-[11.5px] font-medium border transition-colors shrink-0 cursor-pointer ${
                          enabled
                            ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                            : 'border-[var(--border-hairline)] text-gray-400 hover:text-gray-800'
                        }`}
                      >
                        {enabled ? '允许读取' : '已禁止'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 4. 项目隔离范围 */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[12px] font-semibold text-gray-900 flex items-center gap-1.5">
                  <FolderGit2 className="h-3.5 w-3.5 text-gray-400" />
                  项目隔离范围
                </h3>
                <div className="flex items-center rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[11px]">
                  {(
                    [
                      { id: 'all', label: '全部项目' },
                      { id: 'allowlist', label: '仅允许选中' },
                      { id: 'denylist', label: '屏蔽选中' },
                    ] as Array<{ id: McpProjectScopeMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        void patchPolicy(
                          { project_scope_mode: opt.id },
                          `项目隔离模式：${opt.label}`
                        )
                      }
                      className={`rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                        policy.project_scope_mode === opt.id
                          ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                          : 'text-gray-500 hover:text-gray-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {policy.project_scope_mode !== 'all' && (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 space-y-2.5">
                  <p className="text-[11px] text-gray-400">
                    {policy.project_scope_mode === 'allowlist'
                      ? '仅向外部 AI 开放下方勾选项目的本机 AI 会话：'
                      : '以下勾选项目的本机 AI 会话将对外部 AI 完全隐藏：'}
                  </p>
                  {projects.length === 0 ? (
                    <div className="text-[11.5px] text-gray-400 py-2">
                      暂未识别到独立项目（扫描本机对话后将自动列出）
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {projects.map((p) => {
                        const selected = policy.project_keys.includes(p.project_key);
                        return (
                          <button
                            key={p.project_key}
                            type="button"
                            onClick={() => toggleProjectKey(p.project_key)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                              selected
                                ? policy.project_scope_mode === 'denylist'
                                  ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400'
                                  : 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
                                : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-gray-600 hover:text-gray-900'
                            }`}
                          >
                            {selected && <Check className="h-3 w-3" />}
                            <span>{p.name}</span>
                            <span className="font-mono text-[10px] opacity-65">
                              {p.session_count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 5. 敏感度与出站脱敏防线 */}
            <section className="space-y-2.5">
              <h3 className="text-[12px] font-semibold text-gray-900 flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-gray-400" />
                敏感度与出站安全防线
              </h3>
              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
                <label className="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-[12.5px] font-medium text-gray-900">
                      MCP 出站内容强制脱敏
                    </div>
                    <div className="text-[11px] text-gray-400">
                      API Key / 私钥 / 数据库密码永久硬拦截；开启后同时对手机号、身份证、银行卡与自定义敏感词自动打码
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={policy.egress_redact_enabled}
                    onChange={(e) =>
                      void patchPolicy(
                        { egress_redact_enabled: e.target.checked },
                        e.target.checked ? '已开启 MCP 出站脱敏' : '已关闭 PII 出站脱敏（密钥仍强制拦截）'
                      )
                    }
                    className="rounded accent-gray-900 shrink-0"
                  />
                </label>
              </div>

              <p className="text-[11px] text-gray-400 leading-relaxed">
                提示：带 <code className="font-mono text-[10.5px]">#private / #机密 / #no-ai</code> 标签的笔记、私有知识库与黑名单目录的会话会自动拦截；可在概览底栏「隐私与规则」中自定义屏蔽目录、隐私标签与敏感词。
              </p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
