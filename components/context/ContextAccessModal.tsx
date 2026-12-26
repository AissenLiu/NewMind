'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  FolderGit2,
  FolderX,
  Hash,
  LayoutList,
  Loader2,
  Lock,
  MessageSquare,
  NotebookText,
  Plus,
  Power,
  Shield,
  ShieldAlert,
  ShieldCheck,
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

export type ContextAccessTab = 'access' | 'privacy';

export function openContextAccessModal(tab?: ContextAccessTab | unknown) {
  if (typeof window === 'undefined') return;
  const resolvedTab: ContextAccessTab =
    tab === 'privacy' || tab === 'access' ? tab : 'access';
  window.dispatchEvent(
    new CustomEvent(CONTEXT_ACCESS_EVENT, { detail: { tab: resolvedTab } })
  );
}

const LAYER_OPTIONS: Array<{
  key: BrainLayer;
  label: string;
  desc: string;
  icon: typeof Database;
}> = [
  { key: 'tasks', label: '待办', desc: '今日待办与工作计划', icon: LayoutList },
  { key: 'notes', label: '笔记', desc: '手写笔记（带屏蔽标签的自动跳过）', icon: NotebookText },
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
  const [activeTab, setActiveTab] = useState<ContextAccessTab>('access');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [policy, setPolicy] = useState<McpAccessPolicy | null>(null);
  const [projects, setProjects] = useState<BrainProjectSummary[]>([]);

  // Privacy rules state (merged from ContextSessionsModal)
  const [redactPii, setRedactPii] = useState(true);
  const [blockedPaths, setBlockedPaths] = useState<string[]>([]);
  const [blockedTags, setBlockedTags] = useState<string[]>(['private', '机密', 'no-ai']);
  const [customTerms, setCustomTerms] = useState<string[]>([]);
  const [newPathInput, setNewPathInput] = useState('');
  const [newTagInput, setNewTagInput] = useState('');
  const [newTermInput, setNewTermInput] = useState('');

  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2800);
  }, []);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: ContextAccessTab }>).detail;
      setActiveTab(detail?.tab === 'privacy' ? 'privacy' : 'access');
      setOpen(true);
    };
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
          const settings = st as BrainSettingsRecord;
          setPolicy(settings.access_policy);
          const effectiveRedactPii =
            settings.access_policy.egress_redact_enabled !== false &&
            settings.privacy_rules?.redactPii !== false;
          setRedactPii(effectiveRedactPii);
          setBlockedPaths(settings.privacy_rules?.blockedPaths ?? []);
          setBlockedTags(settings.privacy_rules?.blockedTags ?? ['private', '机密', 'no-ai']);
          setCustomTerms(settings.privacy_rules?.customTerms ?? []);
        }
        if (ov?.projects) {
          setProjects(
            (ov.projects as BrainProjectSummary[]).filter((p) => p.project_key !== 'global')
          );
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

  const persistPrivacyRules = async (
    next: {
      redactPii: boolean;
      blockedPaths: string[];
      blockedTags: string[];
      customTerms: string[];
    },
    successMsg = '已保存'
  ) => {
    const prev = { redactPii, blockedPaths, blockedTags, customTerms };
    setRedactPii(next.redactPii);
    setBlockedPaths(next.blockedPaths);
    setBlockedTags(next.blockedTags);
    setCustomTerms(next.customTerms);

    const egressRedactEnabled = next.redactPii || next.customTerms.length > 0;

    try {
      setSaving(true);
      const res = await fetch('/api/brain/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          privacy_redact_enabled: true,
          privacy_rules: next,
          access_policy: { egress_redact_enabled: egressRedactEnabled },
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || '保存隐私规则失败');
      }
      const updated = (await res.json()) as BrainSettingsRecord;
      setPolicy(updated.access_policy);
      setRedactPii(
        updated.access_policy.egress_redact_enabled !== false &&
          updated.privacy_rules?.redactPii !== false
      );
      setBlockedPaths(updated.privacy_rules?.blockedPaths ?? []);
      setBlockedTags(updated.privacy_rules?.blockedTags ?? []);
      setCustomTerms(updated.privacy_rules?.customTerms ?? []);
      window.dispatchEvent(
        new CustomEvent(CONTEXT_ACCESS_UPDATED_EVENT, { detail: updated.access_policy })
      );
      notify(successMsg);
    } catch (err) {
      setRedactPii(prev.redactPii);
      setBlockedPaths(prev.blockedPaths);
      setBlockedTags(prev.blockedTags);
      setCustomTerms(prev.customTerms);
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

  const addBlockedTag = () => {
    const cleaned = newTagInput.trim().replace(/^#+/, '');
    if (!cleaned) return;
    setNewTagInput('');
    if (blockedTags.includes(cleaned)) return;
    void persistPrivacyRules(
      { redactPii, blockedPaths, blockedTags: [...blockedTags, cleaned], customTerms },
      `已添加隐私标签 #${cleaned}`
    );
  };

  const removeBlockedTag = (tag: string) => {
    void persistPrivacyRules(
      {
        redactPii,
        blockedPaths,
        blockedTags: blockedTags.filter((t) => t !== tag),
        customTerms,
      },
      `已移除 #${tag}`
    );
  };

  const addCustomTerm = () => {
    const cleaned = newTermInput.trim();
    if (!cleaned) return;
    setNewTermInput('');
    if (customTerms.includes(cleaned)) return;
    void persistPrivacyRules(
      { redactPii, blockedPaths, blockedTags, customTerms: [...customTerms, cleaned] },
      `已添加敏感词「${cleaned}」`
    );
  };

  const removeCustomTerm = (term: string) => {
    void persistPrivacyRules(
      {
        redactPii,
        blockedPaths,
        blockedTags,
        customTerms: customTerms.filter((t) => t !== term),
      },
      `已移除敏感词「${term}」`
    );
  };

  const addBlockedPath = () => {
    const cleaned = newPathInput.trim();
    if (!cleaned) return;
    setNewPathInput('');
    if (blockedPaths.includes(cleaned)) return;
    void persistPrivacyRules(
      { redactPii, blockedPaths: [...blockedPaths, cleaned], blockedTags, customTerms },
      '已添加屏蔽目录'
    );
  };

  const removeBlockedPath = (p: string) => {
    void persistPrivacyRules(
      {
        redactPii,
        blockedPaths: blockedPaths.filter((item) => item !== p),
        blockedTags,
        customTerms,
      },
      '已移除屏蔽目录'
    );
  };

  if (!open) return null;

  const privacyRuleCount = blockedTags.length + customTerms.length + blockedPaths.length;

  const advancedSummary = policy
    ? [
        policy.write_mode === 'disabled' ? '仅读取' : '可读写',
        policy.project_scope_mode === 'all'
          ? '全部项目'
          : policy.project_scope_mode === 'allowlist'
            ? `仅限 ${policy.project_keys.length} 个项目`
            : `屏蔽 ${policy.project_keys.length} 个项目`,
      ].join(' · ')
    : '';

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
        <header className="px-6 pt-3.5 pb-3 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] space-y-3 shrink-0">
          <div className="flex items-center justify-between gap-4">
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
                访问权限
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
          </div>

          <div
            role="tablist"
            aria-label="访问权限分类"
            className="grid grid-cols-2 rounded-xl bg-[var(--surface-subtle)] p-1 text-[12px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'access'}
              onClick={() => setActiveTab('access')}
              className={`h-8 rounded-lg font-medium inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'access'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              <span>访问控制</span>
              {policy && !policy.mcp_enabled && (
                <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'privacy'}
              onClick={() => setActiveTab('privacy')}
              className={`h-8 rounded-lg font-medium inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'privacy'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              <span>隐私与屏蔽</span>
              {privacyRuleCount > 0 && (
                <span className="rounded-full bg-black/6 dark:bg-white/10 px-1.5 py-0 text-[10px] font-mono tabular-nums text-gray-500">
                  {privacyRuleCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {loading || !policy ? (
          <div className="flex h-60 items-center justify-center text-gray-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : activeTab === 'access' ? (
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
                          <div className="flex items-center gap-2">
                            <span className="text-[12.5px] font-medium text-gray-900">
                              {layer.label}
                            </span>
                            {layer.key === 'notes' && (
                              <button
                                type="button"
                                onClick={() => setActiveTab('privacy')}
                                className="text-[11px] text-gray-400 hover:text-gray-900 underline underline-offset-2 cursor-pointer"
                              >
                                管理屏蔽标签
                              </button>
                            )}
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

            {/* 3. 折叠高级选项（写入权限 + 项目范围限制） */}
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--surface-inspector)]/50 transition-colors rounded-xl cursor-pointer"
              >
                <span className="text-[12px] font-medium text-gray-600">
                  高级选项（写入权限与项目范围限制）
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {advancedSummary && (
                    <span className="text-[11px] text-gray-400">{advancedSummary}</span>
                  )}
                  {showAdvanced ? (
                    <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />
                  )}
                </div>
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

                    <p className="text-[11px] text-gray-400">
                      控制已收录项目对外部 AI 的可见性；如需从源头永不收录目录，请在「
                      <button
                        type="button"
                        onClick={() => setActiveTab('privacy')}
                        className="text-gray-600 hover:text-gray-900 underline underline-offset-2 cursor-pointer"
                      >
                        隐私与屏蔽
                      </button>
                      」中屏蔽目录
                    </p>

                    {policy.project_scope_mode !== 'all' && (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 space-y-2">
                        {projects.length === 0 ? (
                          <div className="text-[11.5px] text-gray-400 py-1">
                            暂未识别到项目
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
        ) : (
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* 1. 自动保护（单一收口，不再与访问控制重复） */}
            <section className="divide-y divide-[var(--border-hairline)] rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] overflow-hidden">
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-gray-900">
                      密钥与密码始终隐藏
                    </div>
                    <div className="text-[11px] text-gray-400 mt-0.5">
                      API Key、私钥、登录凭据与数据库密码始终自动隐藏，不会传给外部 AI
                    </div>
                  </div>
                </div>
                <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
                  始终保护
                </span>
              </div>

              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-gray-900">
                    自动隐藏个人信息
                  </div>
                  <div className="text-[11px] text-gray-400 mt-0.5">
                    自动隐藏手机号、身份证号、银行卡号等个人隐私信息
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={redactPii}
                  onClick={() =>
                    void persistPrivacyRules(
                      { redactPii: !redactPii, blockedPaths, blockedTags, customTerms },
                      !redactPii ? '已开启个人信息隐藏' : '已关闭个人信息隐藏'
                    )
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    redactPii ? 'bg-gray-900 dark:bg-white' : 'bg-gray-300 dark:bg-gray-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white dark:bg-gray-900 transition-transform ${
                      redactPii ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
            </section>

            {/* 2. 屏蔽笔记标签 */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-gray-900">屏蔽笔记标签</h3>
                <span className="text-[11px] text-gray-400">带这些标签的笔记不会提供给 AI</span>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 space-y-2.5">
                {blockedTags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {blockedTags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] border border-[var(--border-hairline)] pl-2.5 pr-1.5 py-0.5 text-[11.5px] font-medium text-gray-700"
                      >
                        <Hash className="h-3 w-3 text-gray-400" />
                        <span>{tag}</span>
                        <button
                          type="button"
                          onClick={() => removeBlockedTag(tag)}
                          className="p-0.5 rounded-full text-gray-400 hover:text-gray-900 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                          aria-label={`移除标签 ${tag}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addBlockedTag();
                      }
                    }}
                    placeholder="输入标签名回车添加，例如：私人、草稿"
                    className="apple-input h-8 flex-1 text-[12px]"
                  />
                  <button
                    type="button"
                    disabled={!newTagInput.trim()}
                    onClick={addBlockedTag}
                    className="apple-btn-secondary h-8 px-2.5 text-[12px] shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>
              </div>
            </section>

            {/* 3. 自定义敏感词 */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-gray-900">自定义敏感词</h3>
                <span className="text-[11px] text-gray-400">外部 AI 查到这些词时会自动隐藏</span>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 space-y-2.5">
                {customTerms.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {customTerms.map((term) => (
                      <span
                        key={term}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] border border-[var(--border-hairline)] pl-2.5 pr-1.5 py-0.5 text-[11.5px] font-medium text-gray-700"
                      >
                        <span>{term}</span>
                        <button
                          type="button"
                          onClick={() => removeCustomTerm(term)}
                          className="p-0.5 rounded-full text-gray-400 hover:text-gray-900 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                          aria-label={`移除敏感词 ${term}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    value={newTermInput}
                    onChange={(e) => setNewTermInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustomTerm();
                      }
                    }}
                    placeholder="输入公司名、项目代号或客户名称回车添加"
                    className="apple-input h-8 flex-1 text-[12px]"
                  />
                  <button
                    type="button"
                    disabled={!newTermInput.trim()}
                    onClick={addCustomTerm}
                    className="apple-btn-secondary h-8 px-2.5 text-[12px] shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>
              </div>
            </section>

            {/* 4. 屏蔽目录或项目（源头采集过滤） */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-gray-900">屏蔽目录或项目</h3>
                <span className="text-[11px] text-gray-400">这些位置的 AI 对话永不收录</span>
              </div>
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 space-y-2.5">
                {blockedPaths.length > 0 && (
                  <div className="space-y-1.5">
                    {blockedPaths.map((p) => (
                      <div
                        key={p}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[12px]"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FolderX className="h-3.5 w-3.5 text-gray-400 shrink-0" />
                          <span className="font-mono text-[11.5px] text-gray-700 truncate">
                            {p}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => removeBlockedPath(p)}
                          className="p-0.5 rounded text-gray-400 hover:text-red-500 transition-colors shrink-0 cursor-pointer"
                          aria-label={`移除屏蔽目录 ${p}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    value={newPathInput}
                    onChange={(e) => setNewPathInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addBlockedPath();
                      }
                    }}
                    placeholder="输入目录路径或项目关键词，如：财务文件、私人项目"
                    className="apple-input h-8 flex-1 text-[12px] font-mono"
                  />
                  <button
                    type="button"
                    disabled={!newPathInput.trim()}
                    onClick={addBlockedPath}
                    className="apple-btn-secondary h-8 px-2.5 text-[12px] shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
