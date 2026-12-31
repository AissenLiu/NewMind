'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cpu,
  Edit3,
  Loader2,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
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
  RemoteModelItem,
} from '@/lib/models/registry';
import type { EngineRuntimeStatus } from '@/lib/weknora/types';
import ConfirmDialog from '@/components/ConfirmDialog';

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

type EditingProvider = {
  id?: string;
  name: string;
  kind: AiProviderKind;
  api_base: string;
  api_key: string;
  selectedModels: string[];
  is_local: boolean;
};

const DISPLAY_SCENES: Array<{ scene: AiScene; badge: string }> = [
  { scene: 'chat_main', badge: '推荐配置' },
  { scene: 'embedding', badge: '语义搜索 · 可选' },
  { scene: 'rerank', badge: '搜索排序优化 · 可选' },
  { scene: 'vlm', badge: '看图识 PDF · 可选' },
];

const MODEL_CAT_LABEL: Record<RemoteModelItem['category'], string> = {
  chat: '对话',
  embedding: '语义搜索',
  rerank: '结果排序',
};

function classifyModelCategory(id: string): 'chat' | 'embedding' | 'rerank' {
  const lower = id.toLowerCase();
  if (/rerank|bge-reranker|bce-reranker|gte-rerank/.test(lower)) return 'rerank';
  if (
    /embed|bge-m3|bge-large|bge-base|bge-small|bce-embedding|m3e|e5-|text-embedding|jina-embed|gte-|minilm|nomic-embed|mxbai-embed|arctic-embed/.test(
      lower
    )
  ) {
    return 'embedding';
  }
  return 'chat';
}

function getRequiredCategoryForScene(scene: AiScene): 'chat' | 'embedding' | 'rerank' {
  if (scene === 'embedding') return 'embedding';
  if (scene === 'rerank') return 'rerank';
  return 'chat';
}

function filterModelsForScene(models: string[], scene: AiScene): string[] {
  const required = getRequiredCategoryForScene(scene);
  return models.filter((m) => classifyModelCategory(m) === required);
}

export default function ModelPoolSettingsCard() {
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [bindings, setBindings] = useState<Record<AiScene, AiSceneBindingRecord | null>>({
    chat_main: null,
    embedding: null,
    rerank: null,
    vlm: null,
  });
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [scenesMeta, setScenesMeta] = useState<Record<AiScene, SceneMeta> | null>(null);
  const [engineStatus, setEngineStatus] = useState<EngineRuntimeStatus | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);

  // Add / Edit provider inline form + auto-fetched remote model picker
  const [editing, setEditing] = useState<EditingProvider | null>(null);
  const [remoteModels, setRemoteModels] = useState<RemoteModelItem[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState('');
  const [modelCatFilter, setModelCatFilter] = useState<'all' | 'chat' | 'embedding' | 'rerank'>('all');
  const [customModelInput, setCustomModelInput] = useState('');
  const [savingProvider, setSavingProvider] = useState(false);

  const [savingScene, setSavingScene] = useState<AiScene | null>(null);
  const [discoveringOllama, setDiscoveringOllama] = useState(false);
  const [showAdvancedModels, setShowAdvancedModels] = useState(false);
  const [pendingDeleteProvider, setPendingDeleteProvider] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [deletingProvider, setDeletingProvider] = useState(false);

  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const notify = (text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => setToast((c) => (c?.text === text ? null : c)), 3500);
  };

  const load = useCallback(async () => {
    try {
      const [mRes, kbRes] = await Promise.all([
        fetch('/api/models'),
        fetch('/api/kb/settings').catch(() => null),
      ]);
      if (mRes.ok) {
        const data = await mRes.json();
        setProviders(data.providers || []);
        setBindings(data.bindings || {});
        setPresets(data.presets || []);
        setScenesMeta(data.scenes || null);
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

  const fetchModelsForTarget = useCallback(async (target: EditingProvider) => {
    if (!target.api_base.trim()) {
      setFetchError('请先填写接口地址');
      return;
    }
    try {
      setFetchingModels(true);
      setFetchError(null);
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'fetch_models',
          provider_id: target.id,
          api_base: target.api_base,
          api_key: target.api_key || undefined,
          is_local: target.is_local,
          kind: target.kind,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        setRemoteModels([]);
        setFetchError(data.error || '获取模型列表失败');
        return;
      }
      setRemoteModels((data.models || []) as RemoteModelItem[]);
      if ((data.models || []).length === 0) {
        setFetchError('未获取到可用模型，可在下方手动添加');
      }
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : '获取模型列表失败');
    } finally {
      setFetchingModels(false);
    }
  }, []);

  const resetEditorAuxiliary = () => {
    setRemoteModels([]);
    setFetchError(null);
    setModelSearch('');
    setModelCatFilter('all');
    setCustomModelInput('');
  };

  const applyPresetToEditor = (preset: ProviderPreset) => {
    resetEditorAuxiliary();
    const next: EditingProvider = {
      id: editing?.id,
      name: preset.name,
      kind: preset.kind,
      api_base: preset.apiBase,
      api_key: editing?.api_key || '',
      selectedModels: [],
      is_local: preset.isLocal,
    };
    setEditing(next);
    if (preset.isLocal) {
      void fetchModelsForTarget(next);
    }
  };

  const openNewEditor = () => {
    resetEditorAuxiliary();
    setEditing({
      name: '',
      kind: 'openai_compat',
      api_base: 'https://api.openai.com/v1',
      api_key: '',
      selectedModels: [],
      is_local: false,
    });
  };

  const openEditProvider = (p: ProviderDto) => {
    resetEditorAuxiliary();
    const next: EditingProvider = {
      id: p.id,
      name: p.name,
      kind: p.kind,
      api_base: p.api_base,
      api_key: '',
      selectedModels: [...p.models],
      is_local: p.is_local,
    };
    setEditing(next);
    void fetchModelsForTarget(next);
  };

  const toggleModelSelection = (modelId: string) => {
    setEditing((prev) => {
      if (!prev) return prev;
      const exists = prev.selectedModels.includes(modelId);
      return {
        ...prev,
        selectedModels: exists
          ? prev.selectedModels.filter((m) => m !== modelId)
          : [...prev.selectedModels, modelId],
      };
    });
  };

  const addCustomModel = () => {
    const clean = customModelInput.trim();
    if (!clean || !editing) return;
    if (!editing.selectedModels.includes(clean)) {
      setEditing({ ...editing, selectedModels: [...editing.selectedModels, clean] });
    }
    setCustomModelInput('');
  };

  const filteredRemoteModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return remoteModels.filter((m) => {
      if (modelCatFilter !== 'all' && m.category !== modelCatFilter) return false;
      if (q && !m.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [remoteModels, modelSearch, modelCatFilter]);

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    try {
      setSavingProvider(true);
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
          models: editing.selectedModels,
          is_local: editing.is_local,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '保存失败');
      setEditing(null);
      resetEditorAuxiliary();
      await load();
      notify('AI 服务商已保存');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', true);
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = (id: string, name: string) => {
    setPendingDeleteProvider({ id, name });
  };

  const confirmDeleteProvider = async () => {
    if (!pendingDeleteProvider) return;
    setDeletingProvider(true);
    try {
      const res = await fetch(
        `/api/models?id=${encodeURIComponent(pendingDeleteProvider.id)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || '移除服务商失败');
      }
      const deletedName = pendingDeleteProvider.name;
      setPendingDeleteProvider(null);
      await load();
      notify(`已移除「${deletedName}」`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除服务商失败', true);
    } finally {
      setDeletingProvider(false);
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
        notify('未检测到本地 Ollama，请确认服务已启动', true);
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
          name: '本地 Ollama',
          kind: 'ollama',
          api_base: data.baseUrl,
          models: names,
          is_local: true,
        }),
      });
      await load();
      notify(`已接入本地 Ollama（发现 ${names.length} 个模型）`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '检测本地 Ollama 失败', true);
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
      notify(action === 'stop' ? '本地搜索服务已暂停' : '本地搜索服务已就绪');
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

      {/* 1. AI 服务商 */}
      <section className="apple-card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              AI 服务商
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">
              API 密钥仅保存在本机，填好接口地址和 API 密钥后可获取并勾选可用模型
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
              检测本地 Ollama
            </button>
            <button
              type="button"
              onClick={openNewEditor}
              className="apple-btn-primary h-8 px-3 text-[12px]"
            >
              <Plus className="h-3.5 w-3.5" />
              添加服务商
            </button>
          </div>
        </div>

        {/* 添加/编辑服务商表单（获取模型列表 + 勾选） */}
        {editing && (
          <form
            onSubmit={handleSaveProvider}
            className="rounded-xl border border-gray-900/15 bg-[var(--surface-inspector)] p-4 space-y-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-gray-900">
                {editing.id ? '编辑服务商' : '添加 AI 服务商'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  resetEditorAuxiliary();
                }}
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
                <label className="block text-[11.5px] text-gray-500 mb-1">接口地址</label>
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
                  API 密钥{editing.id ? '（留空则保持不变）' : ''}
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

            {/* 获取模型列表 + 勾选模型选择器 */}
            <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-medium text-gray-700">选择要启用的模型</span>
                  <span className="font-mono text-[11px] text-gray-400">
                    已选 {editing.selectedModels.length} 个
                  </span>
                </div>
                <button
                  type="button"
                  disabled={fetchingModels || !editing.api_base.trim()}
                  onClick={() => void fetchModelsForTarget(editing)}
                  className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                >
                  {fetchingModels ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {fetchingModels ? '获取中...' : remoteModels.length > 0 ? '刷新模型列表' : '获取模型列表'}
                </button>
              </div>

              {/* 已勾选模型标签 */}
              {editing.selectedModels.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {editing.selectedModels.map((m) => (
                    <span
                      key={m}
                      className="inline-flex items-center gap-1 rounded-md bg-gray-900 text-white px-2 py-0.5 font-mono text-[11px]"
                    >
                      {m}
                      <button
                        type="button"
                        onClick={() => toggleModelSelection(m)}
                        className="opacity-70 hover:opacity-100"
                        title="取消勾选"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {fetchError && (
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11.5px] text-amber-700 dark:text-amber-400">
                  {fetchError}
                </div>
              )}

              {/* 拉取到的在线模型勾选列表 */}
              {remoteModels.length > 0 && (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] overflow-hidden">
                  <div className="p-2 border-b border-[var(--border-hairline)] flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[160px]">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                      <input
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        placeholder={`搜索 ${remoteModels.length} 个可用模型...`}
                        className="apple-input h-7.5 pl-8 pr-2 text-[11.5px]"
                      />
                    </div>
                    <div className="flex items-center gap-1 text-[11px]">
                      {(['all', 'chat', 'embedding', 'rerank'] as const).map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setModelCatFilter(cat)}
                          className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                            modelCatFilter === cat
                              ? 'bg-gray-900 text-white'
                              : 'text-gray-500 hover:text-gray-900'
                          }`}
                        >
                          {cat === 'all' ? '全部' : MODEL_CAT_LABEL[cat]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="max-h-52 overflow-y-auto divide-y divide-[var(--border-hairline)]">
                    {filteredRemoteModels.length === 0 ? (
                      <div className="py-6 text-center text-[11.5px] text-gray-400">
                        没有匹配的模型
                      </div>
                    ) : (
                      filteredRemoteModels.map((m) => {
                        const checked = editing.selectedModels.includes(m.id);
                        return (
                          <label
                            key={m.id}
                            className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer text-[12px] transition-colors ${
                              checked
                                ? 'bg-[var(--surface-sidebar-active)]'
                                : 'hover:bg-[var(--surface-inspector)]'
                            }`}
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleModelSelection(m.id)}
                                className="rounded accent-gray-900 shrink-0"
                              />
                              <span className="font-mono text-gray-800 truncate">
                                {m.id}
                              </span>
                            </span>
                            {m.category !== 'chat' && (
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500 shrink-0">
                                {MODEL_CAT_LABEL[m.category]}
                              </span>
                            )}
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* 兜底手动补充单个模型 */}
              <div className="flex items-center gap-2">
                <input
                  value={customModelInput}
                  onChange={(e) => setCustomModelInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomModel();
                    }
                  }}
                  placeholder="手动输入模型名称，按回车添加"
                  className="apple-input h-7.5 flex-1 text-[11.5px] font-mono"
                />
                <button
                  type="button"
                  disabled={!customModelInput.trim()}
                  onClick={addCustomModel}
                  className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px] shrink-0"
                >
                  添加
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-[var(--border-hairline)]">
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
                本地模型（无需 API 密钥）
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(null);
                    resetEditorAuxiliary();
                  }}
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
            暂未配置 AI 服务商，点击右上角添加或检测本地 Ollama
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
                      {p.is_local ? '本地' : '云端'}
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
                        <span className="text-[10px] text-gray-400">+{p.models.length - 8}</span>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditProvider(p)}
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

      {/* 2. 主力对话模型 */}
      <section className="apple-card p-6 space-y-4">
        <div>
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
            主力对话模型
          </h2>
          <p className="text-[12px] text-gray-400 mt-0.5">
            配置后即可用于待办拆解、笔记润色与知识库问答和自动整理
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border-hairline)]">
          <SceneBindingRow
            key={`chat_main:${bindings.chat_main?.provider_id || ''}:${bindings.chat_main?.model_name || ''}`}
            scene="chat_main"
            label={scenesMeta?.chat_main?.label || '主力对话模型'}
            description={scenesMeta?.chat_main?.description || '用于待办拆解、笔记润色与知识库问答和自动整理'}
            badge="推荐配置"
            providers={providers}
            providerMap={providerMap}
            binding={bindings.chat_main}
            saving={savingScene === 'chat_main'}
            onSave={handleSaveBinding}
          />
        </div>
      </section>

      {/* 3. 高级模型配置与本地搜索服务（默认折叠） */}
      <section className="apple-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvancedModels((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--surface-inspector)]/50 transition-colors cursor-pointer"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-semibold text-gray-900">
                高级模型与本地搜索服务
              </span>
              {engineStatus && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] text-gray-500">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      engineStatus.healthy ? 'bg-emerald-500' : 'bg-gray-400'
                    }`}
                  />
                  {engineStatus.healthy ? '服务运行中' : '服务已休眠'}
                </span>
              )}
            </div>
            <p className="text-[11.5px] text-gray-400 mt-0.5">
              按需配置语义搜索、结果排序、视觉识别与本地搜索服务
            </p>
          </div>
          {showAdvancedModels ? (
            <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />
          )}
        </button>

        {showAdvancedModels && (
          <div className="px-6 pb-6 pt-2 border-t border-[var(--border-hairline)] space-y-4">
            <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
              {DISPLAY_SCENES.filter((s) => s.scene !== 'chat_main').map(({ scene, badge }) => {
                const meta = scenesMeta?.[scene];
                return (
                  <SceneBindingRow
                    key={`${scene}:${bindings[scene]?.provider_id || ''}:${bindings[scene]?.model_name || ''}`}
                    scene={scene}
                    label={meta?.label || scene}
                    description={meta?.description || ''}
                    badge={badge}
                    providers={providers}
                    providerMap={providerMap}
                    binding={bindings[scene]}
                    saving={savingScene === scene}
                    onSave={handleSaveBinding}
                  />
                );
              })}
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Cpu className="h-4 w-4 text-gray-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-gray-900">本地搜索服务</div>
                  <div className="text-[11.5px] text-gray-400 mt-0.5">
                    按需自动启动，空闲 30 分钟后自动休眠
                  </div>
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

      <ConfirmDialog
        open={Boolean(pendingDeleteProvider)}
        title={pendingDeleteProvider ? `移除「${pendingDeleteProvider.name}」？` : '移除服务商？'}
        description="移除后，绑定到该服务商的对话、语义搜索、排序与视觉模型配置将一并清空。"
        confirmLabel="确认移除"
        destructive
        busy={deletingProvider}
        onCancel={() => {
          if (!deletingProvider) setPendingDeleteProvider(null);
        }}
        onConfirm={() => void confirmDeleteProvider()}
      />
    </div>
  );
}

function SceneBindingRow({
  scene,
  label,
  description,
  badge,
  providers,
  providerMap,
  binding,
  saving,
  onSave,
}: {
  scene: AiScene;
  label: string;
  description: string;
  badge?: string;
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

  const requiredCat = getRequiredCategoryForScene(scene);
  const requiredCatName = MODEL_CAT_LABEL[requiredCat];

  const selectedProvider = providerMap.get(providerId);
  const compatibleModels = useMemo(
    () => filterModelsForScene(selectedProvider?.models ?? [], scene),
    [selectedProvider?.models, scene]
  );

  // 若旧绑定存在且类型匹配才保留；不匹配的模型不混入合法选项
  const modelOptions = useMemo(() => {
    const list = [...compatibleModels];
    if (
      modelName &&
      classifyModelCategory(modelName) === requiredCat &&
      !list.includes(modelName)
    ) {
      list.unshift(modelName);
    }
    return list;
  }, [compatibleModels, modelName, requiredCat]);

  const noCompatibleModels = Boolean(providerId) && modelOptions.length === 0;
  const canSave =
    !saving &&
    (providerId === ''
      ? providerId !== (binding?.provider_id || '')
      : Boolean(modelName.trim()) &&
        classifyModelCategory(modelName.trim()) === requiredCat &&
        (providerId !== (binding?.provider_id || '') ||
          modelName.trim() !== (binding?.model_name || '')));

  return (
    <div className="px-4 py-3.5 space-y-2.5">
      <div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[13px] font-semibold text-gray-900">{label}</span>
          {badge && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                scene === 'chat_main'
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'bg-[var(--surface-subtle)] text-gray-500'
              }`}
            >
              {badge}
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
            const matched = prov ? filterModelsForScene(prov.models, scene) : [];
            setModelName(matched[0] || '');
          }}
          className="apple-input h-8.5 sm:w-48 text-[12px] shrink-0"
        >
          <option value="">暂不配置</option>
          {providers.map((p) => {
            const matchedCnt = filterModelsForScene(p.models, scene).length;
            return (
              <option key={p.id} value={p.id}>
                {p.name}
                {matchedCnt === 0 ? `（无${requiredCatName}模型）` : `（${matchedCnt}）`}
              </option>
            );
          })}
        </select>

        {!providerId ? (
          <div className="apple-input h-8.5 flex-1 min-w-0 flex items-center text-[12px] text-gray-400 opacity-60">
            —
          </div>
        ) : noCompatibleModels ? (
          <div className="apple-input h-8.5 flex-1 min-w-0 flex items-center text-[11.5px] text-amber-600 dark:text-amber-400 truncate">
            该服务商尚未启用{requiredCatName}模型，请先在上方编辑勾选
          </div>
        ) : (
          <select
            value={modelOptions.includes(modelName) ? modelName : modelOptions[0] || ''}
            onChange={(e) => setModelName(e.target.value)}
            className="apple-input h-8.5 flex-1 min-w-0 text-[12px] font-mono"
          >
            {modelOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}

        <button
          type="button"
          disabled={!canSave}
          onClick={() => void onSave(scene, providerId, providerId ? modelName.trim() : '')}
          className={`h-8.5 px-3.5 text-[12px] shrink-0 ${
            canSave ? 'apple-btn-primary' : 'apple-btn-secondary opacity-50'
          }`}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存'}
        </button>
      </div>
    </div>
  );
}
