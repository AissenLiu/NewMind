'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Check,
  ChevronDown,
  ChevronRight,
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
  { key: 'tasks', label: '待办', desc: '今日待办与工作计划', icon: LayoutList },
  { key: 'notes', label: '笔记', desc: '手写笔记（带隐私标签的自动跳过）', icon: NotebookText },
  { key: 'kb', label: '知识库', desc: '已开启「允许 AI 检索」的知识资料', icon: Database },
  { key: 'sessions', label: 'AI 对话', desc: '本机已收集的历史 AI 聊天记录', icon: MessageSquare },
];

const WRITE_MODES: Array<{
  id: McpWriteMode;
  title: string;
  desc: string;
}> = [
  {
    id: 'disabled',
    title: '仅允许读取',
    desc: '外部 AI 只能查询资料，不能新建或修改内容',
  },
  {
    id: 'full',
    title: '允许读取和写入',
    desc: '允许外部 AI 帮你新增待办或整理笔记',
  },
];

export default function ContextAccessModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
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
        throw new Error(err?.error || '保存权限设置失败');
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
    void patchPolicy({ project_keys: nextKeys }, '已更新项目范围');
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
        className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-xl max-h-[86vh] overflow-hidden bg-[var(--surface-canvas)]"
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
              AI 访问权限
            </h2>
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
              aria-label="关闭访问权限窗口"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {loading || !policy ? (
          <div className="flex h-56 items-center justify-center text-gray-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* 1. 总开关 */}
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
                    {policy.mcp_enabled ? '允许外部 AI 连接' : '已暂停所有外部 AI 访问'}
                  </span>
                </div>
                <p className="text-[11.5px] text-gray-500">
                  {policy.mcp_enabled
                    ? '已接入的外部 AI 可按下方范围查阅你的本地内容'
                    : '所有外部 AI 的查询请求都会被立即拦截'}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  void patchPolicy(
                    { mcp_enabled: !policy.mcp_enabled },
                    policy.mcp_enabled ? '已暂停外部 AI 访问' : '已恢复外部 AI 访问'
                  )
                }
                className={`h-8.5 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer ${
                  policy.mcp_enabled
                    ? 'border border-red-500/30 bg-red-500/8 text-red-600 hover:bg-red-500/15 dark:text-red-400'
                    : 'apple-btn-primary'
                }`}
              >
                <Power className="h-3.5 w-3.5" />
                {policy.mcp_enabled ? '一键暂停' : '恢复连接'}
              </button>
            </section>

            {/* 2. 允许 AI 访问的内容 */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-gray-900">允许 AI 查看的内容</h3>
                <span className="text-[11px] text-gray-400">切换立即生效</span>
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
                        role="switch"
                        aria-checked={enabled}
                        onClick={() =>
                          void patchPolicy(
                            {
                              allowed_layers: {
                                ...policy.allowed_layers,
                                [layer.key]: !enabled,
                              },
                            },
                            `${!enabled ? '已开放' : '已关闭'}「${layer.label}」`
                          )
                        }
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                          enabled ? 'bg-gray-900 dark:bg-white' : 'bg-gray-300 dark:bg-gray-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white dark:bg-gray-900 transition-transform ${
                            enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 3. 敏感信息自动保护 */}
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)]">
              <label className="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Lock className="h-4 w-4 text-gray-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-[12.5px] font-medium text-gray-900">
                      自动隐藏敏感信息
                    </div>
                    <div className="text-[11px] text-gray-400 leading-relaxed">
                      密钥和密码永久拦截；开启后同时自动打码手机号、身份证、银行卡与自定义敏感词
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={policy.egress_redact_enabled}
                  onChange={(e) =>
                    void patchPolicy(
                      { egress_redact_enabled: e.target.checked },
                      e.target.checked ? '已开启敏感信息保护' : '已关闭额外打码（密钥仍永久拦截）'
                    )
                  }
                  className="rounded accent-gray-900 shrink-0"
                />
              </label>
            </section>

            {/* 4. 折叠高级选项（写入模式 + 项目范围限制） */}
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[var(--surface-inspector)]/50 transition-colors rounded-xl cursor-pointer"
              >
                <span className="text-[12px] font-medium text-gray-500">
                  高级选项（写入权限与项目范围限制）
                </span>
                {showAdvanced ? (
                  <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />
                )}
              </button>

              {showAdvanced && (
                <div className="px-4 pb-4 pt-3 border-t border-[var(--border-hairline)] space-y-5">
                  <div className="space-y-2">
                    <h4 className="text-[12px] font-semibold text-gray-800">写入权限</h4>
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
                              void patchPolicy({ write_mode: m.id }, `已切换为「${m.title}」`)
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
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[12px] font-semibold text-gray-800 flex items-center gap-1.5">
                        <FolderGit2 className="h-3.5 w-3.5 text-gray-400" />
                        按项目限制范围
                      </h4>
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
                                `项目范围：${opt.label}`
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
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 space-y-2">
                        {projects.length === 0 ? (
                          <div className="text-[11.5px] text-gray-400 py-1">
                            暂未识别到独立项目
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
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
