'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Edit3,
  Loader2,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Server,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiProviderKind,
  AiScene,
  AiSceneBindingRecord,
  ProviderPreset,
} from '@/lib/models/registry';
import type { EngineRuntimeStatus } from '@/lib/weknora/types';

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

const CORE_SCENES: AiScene[] = ['chat_main', 'embedding'];
const ADVANCED_SCENES: AiScene[] = ['brain_distill', 'kb_wiki_chat', 'rerank', 'vlm'];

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
  const [engineStatus, setEngineStatus] = useState<EngineRuntimeStatus | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);

  // Add / Edit provider inline form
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

  const [savingScene, setSavingScene] = useState<AiScene | null>(null);
  const [discoveringOllama, setDiscoveringOllama] = useState(false);

  // Collapsed advanced options
  const [showAdvanced, setShowAdvanced] = useState(false);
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
      const [mRes, bRes, kbRes] = await Promise.all([
        fetch('/api/models'),
        fetch('/api/brain/settings').catch(() => null),
        fetch('/api/kb/settings').catch(() => null),
      ]);
      if (mRes.ok) {
        const data = await mRes.json();
        setProviders(data.providers || []);
        setBindings(data.bindings || {});
        setPresets(data.presets || []);
        setScenesMeta(data.scenes || null);
      }
      if (bRes && bRes.ok) {
        const bs = await bRes.json();
        if (typeof bs.daily_llm_token_budget === 'number') setLlmBudget(bs.daily_llm_token_budget);
        if (typeof bs.daily_embed_char_budget === 'number') setEmbedBudget(bs.daily_embed_char_budget);
      }
      if (kbRes && kbRes.ok) {
        const kd = await kbRes.json();
        if (kd?.status) setEngineStatus(kd.status as EngineRuntimeStatus);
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

  const applyPresetToEditor = (preset: ProviderPreset) => {
    const allSuggested = [
      ...preset.suggestedModels,
      ...(preset.suggestedEmbeddingModels ?? []),
      ...(preset.suggestedRerankModels ?? []),
    ];
    setEditing((prev) => ({
      id: prev?.id,
      name: preset.name,
      kind: preset.kind,
      api_base: preset.apiBase,
      api_key: prev?.api_key || '',
      modelsText: allSuggested.join(', '),
      is_local: preset.isLocal,
    }));
  };

  const openNewEditor = () => {
    setEditing({
      name: '',
      kind: 'openai_compat',
      api_base: 'https://api.openai.com/v1',
      api_key: '',
      modelsText: 'gpt-4o, gpt-4o-mini',
      is_local: false,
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
      if (!res.ok) throw new Error(json?.error || '保存失败');
      setEditing(null);
      await load();
      notify('模型供应商已保存');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', true);
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = async (id: string, name: string) => {
    if (!window.confirm(`确定移除「${name}」吗？相关模型绑定会一并清空。`)) return;
    const res = await fetch(`/api/models?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      await load();
      notify(`已移除「${name}」`);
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
        notify(`未检测到本机 Ollama (${data.baseUrl})，请确认已启动`, true);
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
      notify(`已接入本机 Ollama（发现 ${names.length} 个模型）`);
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
      if (!res.ok) throw new Error(data?.error || '保存失败');
      await load();
      notify(`已更新「${scenesMeta?.[scene]?.label || scene}」`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', true);
    } finally {
      setSavingScene(null);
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
      if (!res.ok) throw new Error('保存失败');
      notify('每日用量上限已保存');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', true);
    } finally {
      setSavingBudget(false);
    }
  };

  const handleEngineAction = async (action: 'start' | 'restart' | 'stop') => {
    try {
      setEngineBusy(true);
      const res = await fetch('/api/kb/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '操作失败');
      if (data.status) setEngineStatus(data.status as EngineRuntimeStatus);
      notify(action === 'stop' ? '本地语义引擎已暂停' : '本地语义引擎已就绪');
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', true);
    } finally {
      setEngineBusy(false);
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
      {toast && (
        <div
          className={`rounded-xl px-4 py-2.5 text-[12px] border ${
            toast.isError
              ? 'bg-red-50/80 text-red-600 border-red-200/70 dark:bg-red-950/30 dark:text-red-400 dark:border-red-900/50'
              : 'bg-emerald-50/80 text-emerald-700 border-emerald-200/70 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-900/50'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 1. 模型供应商 */}
      <section className="apple-card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              模型供应商
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">
              API Key 仅保存在本机，支持 OpenAI 兼容接口及免费离线的本机 Ollama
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
              探测 Ollama
            </button>
            <button
              type="button"
              onClick={openNewEditor}
              className="apple-btn-primary h-8 px-3 text-[12px]"
            >
              <Plus className="h-3.5 w-3.5" />
              添加供应商
            </button>
          </div>
        </div>

        {/* 添加/编辑供应商表单（快捷模板收口在这里） */}
        {editing && (
          <form
            onSubmit={handleSaveProvider}
            className="rounded-xl border border-gray-900/15 dark:border-white/15 bg-[var(--surface-inspector)] p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-gray-900">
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

            {!editing.id && presets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-gray-400 mr-0.5">快速填充：</span>
                {presets.map((preset) => (
                  <button
                    key={preset.kind}
                    type="button"
                    onClick={() => applyPresetToEditor(preset)}
                    className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] text-gray-600 hover:border-gray-900/30 hover:text-gray-900 transition-colors"
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11.5px] text-gray-500 mb-1">名称</label>
                <input
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="如：硅基流动 / DeepSeek"
                  className="apple-input h-8.5 text-[12.5px]"
                  required
                />
              </div>
              <div>
                <label className="block text-[11.5px] text-gray-500 mb-1">Base URL</label>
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
                  API Key {editing.id ? '（留空保持不变）' : ''}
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
                可用模型列表（逗号分隔）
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
                      kind: e.target.checked
                        ? 'ollama'
                        : editing.kind === 'ollama'
                        ? 'openai_compat'
                        : editing.kind,
                    })
                  }
                  className="rounded accent-gray-900"
                />
                本机离线模型（免 API Key）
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
                  {savingProvider ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存'}
                </button>
              </div>
            </div>
          </form>
        )}

        {providers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-control)] py-7 text-center text-[12.5px] text-gray-400">
            暂未添加模型供应商，点击右上角「添加供应商」或「探测 Ollama」即可配置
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
                      {p.is_local ? '本机免费' : '云端'}
                    </span>
                    {p.has_api_key && (
                      <code className="text-[10.5px] font-mono text-gray-400">{p.masked_api_key}</code>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-gray-400 truncate">{p.api_base}</div>
                  {p.models.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {p.models.slice(0, 6).map((m) => (
                        <span
                          key={m}
                          className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-gray-600"
                        >
                          {m}
                        </span>
                      ))}
                      {p.models.length > 6 && (
                        <span className="text-[10.5px] text-gray-400">+{p.models.length - 6}</span>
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
      </section>

      {/* 2. 默认模型（只露出对话 + 向量 2 个核心项，保存自动同步引擎） */}
      <section className="apple-card p-6 space-y-4">
        <div>
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
            默认模型
          </h2>
          <p className="text-[12px] text-gray-400 mt-0.5">
            配置好对话模型与向量模型即可使用全部 AI 功能，保存后自动生效
          </p>
        </div>

        <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
          {CORE_SCENES.map((scene) => {
            const meta = scenesMeta?.[scene];
            return (
              <SceneBindingRow
                key={scene}
                scene={scene}
                label={meta?.label || scene}
                description={meta?.description || ''}
                providers={providers}
                providerMap={providerMap}
                binding={bindings[scene]}
                saving={savingScene === scene}
                onSave={handleSaveBinding}
              />
            );
          })}
        </div>
      </section>

      {/* 3. 高级选项（默认折叠：分场景覆盖 + 每日用量上限 + 本地语义引擎开关） */}
      <section className="apple-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-[var(--surface-inspector)]/50 transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Cpu className="h-4 w-4 text-gray-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-gray-900">高级模型与本地引擎</div>
              <div className="text-[11.5px] text-gray-400 truncate">
                按场景单独指定模型、每日用量保护，以及本地语义引擎启停
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {engineStatus && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11px] text-gray-500">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    engineStatus.healthy ? 'bg-emerald-500' : 'bg-gray-400'
                  }`}
                />
                {engineStatus.healthy ? '语义引擎运行中' : '语义引擎休眠'}
              </span>
            )}
            {showAdvanced ? (
              <ChevronDown className="h-4 w-4 text-gray-400" />
            ) : (
              <ChevronRight className="h-4 w-4 text-gray-400" />
            )}
          </div>
        </button>

        {showAdvanced && (
          <div className="px-6 pb-6 pt-2 border-t border-[var(--border-hairline)] space-y-6">
            {/* A. 分场景可选模型 */}
            <div className="space-y-2.5">
              <div className="text-[12px] font-medium text-gray-500">分场景单独指定（可选）</div>
              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                {ADVANCED_SCENES.map((scene) => {
                  const meta = scenesMeta?.[scene];
                  return (
                    <SceneBindingRow
                      key={scene}
                      scene={scene}
                      label={meta?.label || scene}
                      description={meta?.description || ''}
                      optional={meta?.optional}
                      providers={providers}
                      providerMap={providerMap}
                      binding={bindings[scene]}
                      saving={savingScene === scene}
                      onSave={handleSaveBinding}
                    />
                  );
                })}
              </div>
            </div>

            {/* B. 每日云端用量上限 */}
            <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
              <div className="text-[12px] font-medium text-gray-500">
                后台任务每日用量上限（超限自动暂停后台同步，本机 Ollama 不受限）
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-[11.5px] text-gray-500 mb-1">每日云端 Token 上限</label>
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
                  <label className="block text-[11.5px] text-gray-500 mb-1">每日向量字符上限</label>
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
                  保存上限
                </button>
              </div>
            </div>

            {/* C. 本地语义引擎控制 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-5">
              <div>
                <div className="text-[12.5px] font-medium text-gray-900">本地语义检索引擎</div>
                <div className="text-[11px] text-gray-400 mt-0.5">
                  默认按需自动启动，空闲 30 分钟自动休眠释放内存
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={engineBusy}
                  onClick={() => void handleEngineAction(engineStatus?.healthy ? 'restart' : 'start')}
                  className="apple-btn-secondary h-8 px-3 text-[12px]"
                >
                  {engineBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : engineStatus?.healthy ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  {engineStatus?.healthy ? '重启' : '启动'}
                </button>
                {engineStatus?.healthy && (
                  <button
                    type="button"
                    disabled={engineBusy}
                    onClick={() => void handleEngineAction('stop')}
                    className="apple-btn-secondary h-8 px-3 text-[12px]"
                  >
                    <Square className="h-3 w-3" />
                    暂停
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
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
    <div className="px-4 py-3.5 space-y-2.5">
      <div>
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold text-gray-900">{label}</span>
          {optional && (
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-400">
              可选
            </span>
          )}
        </div>
        <p className="text-[11.5px] text-gray-400 mt-0.5 leading-relaxed">{description}</p>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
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
          className="apple-input h-8.5 sm:w-44 text-[12px] shrink-0"
        >
          <option value="">
            {scene === 'brain_distill' || scene === 'kb_wiki_chat'
              ? '跟随对话模型'
              : '未配置'}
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
          className="apple-input h-8.5 flex-1 min-w-0 text-[12px] font-mono disabled:opacity-50"
        />
        <datalist id={listId}>
          {(selectedProvider?.models ?? []).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>

        <button
          type="button"
          disabled={saving || !dirty}
          onClick={() => void onSave(scene, providerId, modelName.trim())}
          className={`h-8.5 px-3.5 text-[12px] shrink-0 ${
            dirty ? 'apple-btn-primary' : 'apple-btn-secondary opacity-50'
          }`}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存'}
        </button>
      </div>
    </div>
  );
}
