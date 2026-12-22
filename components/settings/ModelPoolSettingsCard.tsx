'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Cpu,
  Edit3,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiProviderKind,
  AiScene,
  AiSceneBindingRecord,
  ProviderPreset,
} from '@/lib/models/registry';
import type { TokenLedgerOverview } from '@/lib/brain/ledger';

type ProviderDto = {
  id: string;
  name: string;
  kind: AiProviderKind;
  api_base: string;
  has_api_key: boolean;
  masked_api_key: string;
  models: string[];
  is_local: boolean;
};

type SceneMeta = {
  label: string;
  description: string;
  modelType: 'chat' | 'embedding' | 'rerank' | 'vlm';
  optional?: boolean;
};

const SCENE_ORDER: AiScene[] = [
  'chat_main',
  'brain_distill',
  'kb_wiki_chat',
  'embedding',
  'rerank',
  'vlm',
];

export default function ModelPoolSettingsCard() {
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [bindings, setBindings] = useState<Record<AiScene, AiSceneBindingRecord | null>>({
    chat_main: null,
    brain_distill: null,
    kb_wiki_chat: null,
    embedding: null,
    rerank: null,
    vlm: null,
  });
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [scenesMeta, setScenesMeta] = useState<Record<AiScene, SceneMeta> | null>(null);
  const [ledger, setLedger] = useState<TokenLedgerOverview | null>(null);

  // Provider editor modal / drawer inline
  const [editing, setEditing] = useState<{
    id?: string;
    name: string;
    kind: AiProviderKind;
    api_base: string;
    api_key: string;
    modelsText: string;
    is_local: boolean;
  } | null>(null);
  const [savingProvider, setSavingProvider] = useState(false);

  // Binding drafts
  const [savingScene, setSavingScene] = useState<AiScene | null>(null);
  const [discoveringOllama, setDiscoveringOllama] = useState(false);
  const [syncingWk, setSyncingWk] = useState(false);

  // Budget drafts
  const [llmBudget, setLlmBudget] = useState(200000);
  const [embedBudget, setEmbedBudget] = useState(500000);
  const [savingBudget, setSavingBudget] = useState(false);

  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const notify = (text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => setToast((c) => (c?.text === text ? null : c)), 3500);
  };

  const load = useCallback(async () => {
    try {
      const [mRes, bRes] = await Promise.all([
        fetch('/api/models'),
        fetch('/api/brain/settings').catch(() => null),
      ]);
      if (mRes.ok) {
        const data = await mRes.json();
        setProviders(data.providers || []);
        setBindings(data.bindings || {});
        setPresets(data.presets || []);
        setScenesMeta(data.scenes || null);
        setLedger(data.ledger || null);
      }
      if (bRes && bRes.ok) {
        const bs = await bRes.json();
        if (typeof bs.daily_llm_token_budget === 'number') setLlmBudget(bs.daily_llm_token_budget);
        if (typeof bs.daily_embed_char_budget === 'number') setEmbedBudget(bs.daily_embed_char_budget);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const providerMap = useMemo(() => {
    const map = new Map<string, ProviderDto>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const openPresetEditor = (preset?: ProviderPreset) => {
    if (!preset) {
      setEditing({
        name: '',
        kind: 'openai_compat',
        api_base: 'https://api.openai.com/v1',
        api_key: '',
        modelsText: 'gpt-4o, gpt-4o-mini',
        is_local: false,
      });
      return;
    }
    const allSuggested = [
      ...preset.suggestedModels,
      ...(preset.suggestedEmbeddingModels ?? []),
      ...(preset.suggestedRerankModels ?? []),
    ];
    setEditing({
      name: preset.name,
      kind: preset.kind,
      api_base: preset.apiBase,
      api_key: '',
      modelsText: allSuggested.join(', '),
      is_local: preset.isLocal,
    });
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    try {
      setSavingProvider(true);
      const models = editing.modelsText
        .split(/[\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert_provider',
          id: editing.id,
          name: editing.name,
          kind: editing.kind,
          api_base: editing.api_base,
          api_key: editing.api_key || undefined,
          models,
          is_local: editing.is_local,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '保存供应商失败');
      setEditing(null);
      await load();
      notify('模型供应商已保存并同步');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', true);
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = async (id: string, name: string) => {
    if (!window.confirm(`确定移除模型供应商「${name}」吗？相关场景绑定将一并清空。`)) return;
    const res = await fetch(`/api/models?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      await load();
      notify(`已移除供应商「${name}」`);
    }
  };

  const handleDiscoverOllama = async () => {
    try {
      setDiscoveringOllama(true);
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'discover_ollama' }),
      });
      const data = await res.json();
      if (!data.reachable) {
        notify(`未检测到本机 Ollama (${data.baseUrl})：${data.error || '请确认已启动'}`, true);
        return;
      }
      const names = (data.models as Array<{ name: string }>).map((m) => m.name);
      const existingOllama = providers.find((p) => p.kind === 'ollama');
      await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert_provider',
          id: existingOllama?.id,
          name: '本机 Ollama',
          kind: 'ollama',
          api_base: data.baseUrl,
          models: names,
          is_local: true,
        }),
      });
      await load();
      notify(`已探测到本机 Ollama（${names.length} 个已拉取模型）并加入供应商池`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '探测 Ollama 失败', true);
    } finally {
      setDiscoveringOllama(false);
    }
  };

  const handleSaveBinding = async (
    scene: AiScene,
    providerId: string,
    modelName: string,
    extra?: Record<string, unknown>
  ) => {
    try {
      setSavingScene(scene);
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_binding',
          scene,
          provider_id: providerId,
          model_name: modelName,
          extra,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '绑定失败');
      await load();
      notify(`已更新「${scenesMeta?.[scene]?.label || scene}」绑定`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '绑定失败', true);
    } finally {
      setSavingScene(null);
    }
  };

  const handleSyncWeKnora = async () => {
    try {
      setSyncingWk(true);
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_weknora' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '同步失败');
      notify('模型凭据已单向同步至本地知识库与语义引擎');
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步引擎失败', true);
    } finally {
      setSyncingWk(false);
    }
  };

  const handleSaveBudget = async () => {
    try {
      setSavingBudget(true);
      const res = await fetch('/api/brain/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          daily_llm_token_budget: llmBudget,
          daily_embed_char_budget: embedBudget,
        }),
      });
      if (!res.ok) throw new Error('保存预算失败');
      await load();
      notify('每日后台预算上限已更新');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', true);
    } finally {
      setSavingBudget(false);
    }
  };

  if (loading) {
    return (
      <section className="apple-card p-6 flex items-center justify-center py-12 text-gray-400">
        <Loader2 className="h-4 w-4 animate-spin" />
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {/* 1. 统一模型供应商池 */}
      <section className="apple-card p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              统一模型供应商池
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">
              一次录入 API 密钥，按场景分流给主力交互、后台低价蒸馏与本地向量引擎，所有密钥仅存本机
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDiscoverOllama}
              disabled={discoveringOllama}
              className="apple-btn-secondary h-8 px-3 text-[12px]"
            >
              {discoveringOllama ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radar className="h-3.5 w-3.5" />
              )}
              探测本机 Ollama
            </button>
            <button
              type="button"
              onClick={() => openPresetEditor()}
              className="apple-btn-primary h-8 px-3 text-[12px]"
            >
              <Plus className="h-3.5 w-3.5" />
              添加供应商
            </button>
          </div>
        </div>

        {toast && (
          <div
            className={`rounded-xl px-3.5 py-2 text-[12px] border ${
              toast.isError
                ? 'bg-red-50/80 text-red-600 border-red-200/70 dark:bg-red-950/30 dark:text-red-400 dark:border-red-900/50'
                : 'bg-emerald-50/80 text-emerald-700 border-emerald-200/70 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-900/50'
            }`}
          >
            {toast.text}
          </div>
        )}

        {/* 快速预设添加条 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-gray-400 mr-1">快捷模板：</span>
          {presets.map((preset) => (
            <button
              key={preset.kind}
              type="button"
              onClick={() => openPresetEditor(preset)}
              title={preset.hint}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-gray-600 hover:border-gray-900/30 hover:text-gray-900 dark:hover:border-white/30 transition-colors"
            >
              + {preset.name}
            </button>
          ))}
        </div>

        {/* 已配置供应商清单 */}
        {providers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-control)] py-7 text-center text-[12.5px] text-gray-400">
            暂未添加模型供应商，可点击上方快捷模板或「探测本机 Ollama」快速接入（不配 Key 也可使用本地 FTS5 检索）
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
            {providers.map((p) => (
              <div
                key={p.id}
                className="px-4 py-3 flex items-start justify-between gap-4 hover:bg-[var(--surface-inspector)]/50 transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Server className="h-3.5 w-3.5 text-gray-400 shrink-0" />
                    <span className="text-[13px] font-semibold text-gray-900">{p.name}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        p.is_local
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'bg-[var(--surface-subtle)] text-gray-500'
                      }`}
                    >
                      {p.is_local ? '本机免费' : '云端 BYOK'}
                    </span>
                    {p.has_api_key && (
                      <code className="text-[10.5px] font-mono text-gray-400">{p.masked_api_key}</code>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-gray-400 truncate">{p.api_base}</div>
                  {p.models.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {p.models.slice(0, 8).map((m) => (
                        <span
                          key={m}
                          className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-gray-600"
                        >
                          {m}
                        </span>
                      ))}
                      {p.models.length > 8 && (
                        <span className="text-[10.5px] text-gray-400">+{p.models.length - 8}</span>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setEditing({
                        id: p.id,
                        name: p.name,
                        kind: p.kind,
                        api_base: p.api_base,
                        api_key: '',
                        modelsText: p.models.join(', '),
                        is_local: p.is_local,
                      })
                    }
                    title="编辑"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteProvider(p.id, p.name)}
                    title="删除"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 内联编辑表单 */}
        {editing && (
          <form
            onSubmit={handleSaveProvider}
            className="rounded-xl border border-gray-900/20 dark:border-white/20 bg-[var(--surface-inspector)] p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-gray-900">
                {editing.id ? '编辑供应商' : '新增模型供应商'}
              </span>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="text-gray-400 hover:text-gray-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11.5px] text-gray-500 mb-1">供应商名称</label>
                <input
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="如：硅基流动"
                  className="apple-input h-8.5 text-[12.5px]"
                  required
                />
              </div>
              <div>
                <label className="block text-[11.5px] text-gray-500 mb-1">接口地址 (Base URL)</label>
                <input
                  value={editing.api_base}
                  onChange={(e) => setEditing({ ...editing, api_base: e.target.value })}
                  placeholder="https://api.siliconflow.cn/v1"
                  className="apple-input h-8.5 text-[12.5px] font-mono"
                  required
                />
              </div>
            </div>
            {!editing.is_local && (
              <div>
                <label className="block text-[11.5px] text-gray-500 mb-1">
                  API Key {editing.id ? '（留空则保持原密钥不变）' : ''}
                </label>
                <input
                  type="password"
                  value={editing.api_key}
                  onChange={(e) => setEditing({ ...editing, api_key: e.target.value })}
                  placeholder="sk-..."
                  className="apple-input h-8.5 text-[12.5px] font-mono"
                />
              </div>
            )}
            <div>
              <label className="block text-[11.5px] text-gray-500 mb-1">
                常用模型清单（逗号分隔，方便下方场景下拉选择）
              </label>
              <input
                value={editing.modelsText}
                onChange={(e) => setEditing({ ...editing, modelsText: e.target.value })}
                placeholder="Qwen/Qwen2.5-7B-Instruct, BAAI/bge-m3"
                className="apple-input h-8.5 text-[12px] font-mono"
              />
            </div>
            <div className="flex items-center justify-between pt-1">
              <label className="flex items-center gap-1.5 text-[12px] text-gray-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editing.is_local}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      is_local: e.target.checked,
                      kind: e.target.checked ? 'ollama' : editing.kind === 'ollama' ? 'openai_compat' : editing.kind,
                    })
                  }
                  className="rounded accent-gray-900"
                />
                本机离线模型（免 Key，不计云端费用预算）
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="apple-btn-secondary h-8 px-3 text-[12px]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingProvider}
                  className="apple-btn-primary h-8 px-4 text-[12px]"
                >
                  {savingProvider ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存供应商'}
                </button>
              </div>
            </div>
          </form>
        )}
      </section>

      {/* 2. 按场景绑定模型 */}
      <section className="apple-card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              按场景绑定模型
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">
              把重推理留给主力模型，把高频后台蒸馏绑定到低价或本地 Ollama 模型；变更自动单向同步至本地引擎
            </p>
          </div>
          <button
            type="button"
            onClick={handleSyncWeKnora}
            disabled={syncingWk}
            className="apple-btn-secondary h-8 px-3 text-[12px] shrink-0"
          >
            {syncingWk ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            同步凭据至引擎
          </button>
        </div>

        <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
          {SCENE_ORDER.map((scene) => {
            const meta = scenesMeta?.[scene];
            const binding = bindings[scene];
            return (
              <SceneBindingRow
                key={scene}
                scene={scene}
                label={meta?.label || scene}
                description={meta?.description || ''}
                optional={meta?.optional}
                providers={providers}
                providerMap={providerMap}
                binding={binding}
                saving={savingScene === scene}
                onSave={handleSaveBinding}
              />
            );
          })}
        </div>
      </section>

      {/* 3. 后台 Token 账本与每日预算软上限 */}
      <section className="apple-card p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              后台成本护栏与今日账本
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">
              达到每日云端预算软上限后自动暂停后台蒸馏与向量同步（手动点击或本机 Ollama 永不受限）
            </p>
          </div>
          <Cpu className="h-4 w-4 text-gray-400 shrink-0 mt-0.5" />
        </div>

        {ledger && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-gray-400">
                <span>今日云端 LLM Tokens</span>
                <span className="font-mono">{ledger.today.llmPercent}%</span>
              </div>
              <div className="text-[17px] font-semibold text-gray-900 font-mono tabular-nums">
                {ledger.today.cloudTokens.toLocaleString()}
                <span className="text-[11px] font-normal text-gray-400">
                  {' '}
                  / {ledger.today.llmBudget.toLocaleString()}
                </span>
              </div>
              <div className="h-1 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                <div
                  style={{ width: `${ledger.today.llmPercent}%` }}
                  className="h-full rounded-full bg-gray-900 dark:bg-white"
                />
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-gray-400">
                <span>今日向量化字符</span>
                <span className="font-mono">{ledger.today.embedPercent}%</span>
              </div>
              <div className="text-[17px] font-semibold text-gray-900 font-mono tabular-nums">
                {ledger.today.embedChars.toLocaleString()}
                <span className="text-[11px] font-normal text-gray-400">
                  {' '}
                  / {ledger.today.embedBudget.toLocaleString()}
                </span>
              </div>
              <div className="h-1 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                <div
                  style={{ width: `${ledger.today.embedPercent}%` }}
                  className="h-full rounded-full bg-gray-900 dark:bg-white"
                />
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 p-3.5 space-y-1">
              <div className="text-[11px] text-gray-400">本机免费 + Hash 省流</div>
              <div className="text-[17px] font-semibold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                {ledger.today.localTokens.toLocaleString()}
                <span className="text-[11px] font-normal text-gray-400"> 本地 tok</span>
              </div>
              <div className="text-[11px] text-gray-400 font-mono">
                幂等缓存跳过 {ledger.today.savedByCache} 次向量化
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end pt-1">
          <div>
            <label className="block text-[11.5px] text-gray-500 mb-1">每日云端 LLM Token 上限</label>
            <input
              type="number"
              min={10000}
              step={10000}
              value={llmBudget}
              onChange={(e) => setLlmBudget(Number(e.target.value))}
              className="apple-input h-8.5 text-[12.5px] font-mono"
            />
          </div>
          <div>
            <label className="block text-[11.5px] text-gray-500 mb-1">每日 Embedding 字符上限</label>
            <input
              type="number"
              min={20000}
              step={50000}
              value={embedBudget}
              onChange={(e) => setEmbedBudget(Number(e.target.value))}
              className="apple-input h-8.5 text-[12.5px] font-mono"
            />
          </div>
          <button
            type="button"
            onClick={handleSaveBudget}
            disabled={savingBudget}
            className="apple-btn-secondary h-8.5 px-4 text-[12px] justify-center"
          >
            {savingBudget ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            保存预算上限
          </button>
        </div>
      </section>
    </div>
  );
}

function SceneBindingRow({
  scene,
  label,
  description,
  optional,
  providers,
  providerMap,
  binding,
  saving,
  onSave,
}: {
  scene: AiScene;
  label: string;
  description: string;
  optional?: boolean;
  providers: ProviderDto[];
  providerMap: Map<string, ProviderDto>;
  binding: AiSceneBindingRecord | null;
  saving: boolean;
  onSave: (
    scene: AiScene,
    providerId: string,
    modelName: string,
    extra?: Record<string, unknown>
  ) => Promise<void>;
}) {
  const [providerId, setProviderId] = useState(binding?.provider_id || '');
  const [modelName, setModelName] = useState(binding?.model_name || '');

  useEffect(() => {
    setProviderId(binding?.provider_id || '');
    setModelName(binding?.model_name || '');
  }, [binding?.provider_id, binding?.model_name]);

  const selectedProvider = providerMap.get(providerId);
  const dirty =
    providerId !== (binding?.provider_id || '') ||
    modelName.trim() !== (binding?.model_name || '');

  const listId = `models-list-${scene}`;

  return (
    <div className="px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-gray-900">{label}</span>
          {optional && (
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-400">
              可选
            </span>
          )}
        </div>
        <p className="text-[11px] text-gray-400 mt-0.5 leading-relaxed">{description}</p>
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <select
          value={providerId}
          onChange={(e) => {
            const nextId = e.target.value;
            setProviderId(nextId);
            const prov = providerMap.get(nextId);
            if (prov && prov.models.length > 0 && !modelName) {
              setModelName(prov.models[0]);
            }
          }}
          className="apple-input h-8 w-36 text-[12px]"
        >
          <option value="">
            {scene === 'brain_distill' || scene === 'kb_wiki_chat'
              ? '跟随主力模型'
              : '未绑定'}
          </option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <input
          list={listId}
          value={modelName}
          onChange={(e) => setModelName(e.target.value)}
          disabled={!providerId}
          placeholder={providerId ? '选择或输入模型名' : '—'}
          className="apple-input h-8 w-44 text-[12px] font-mono disabled:opacity-50"
        />
        <datalist id={listId}>
          {(selectedProvider?.models ?? []).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>

        <button
          type="button"
          disabled={!dirty || saving}
          onClick={() => void onSave(scene, providerId, modelName.trim())}
          className={`h-8 px-2.5 rounded-lg text-[11.5px] font-medium transition-colors shrink-0 ${
            dirty
              ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
              : 'border border-[var(--border-hairline)] text-gray-400 opacity-60 cursor-default'
          }`}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '应用'}
        </button>
      </div>
    </div>
  );
}
