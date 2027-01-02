import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { decryptSecret, encryptSecret } from '@/lib/crypto-vault';
import { getKbSettings, updateKbSettings } from '@/lib/weknora/settings';

export type AiProviderKind =
  | 'siliconflow'
  | 'deepseek'
  | 'dashscope'
  | 'openai_compat'
  | 'ollama'
  | 'openrouter';

export type AiScene = 'chat_main' | 'embedding' | 'rerank' | 'vlm';

export interface AiProviderRecord {
  id: string;
  name: string;
  kind: AiProviderKind;
  api_base: string;
  api_key: string;
  models: string[];
  is_local: boolean;
  created_at: string;
  updated_at: string;
}

export interface AiSceneBindingRecord {
  scene: AiScene;
  provider_id: string;
  model_name: string;
  extra: Record<string, unknown>;
  updated_at: string;
}

export interface ResolvedSceneModel {
  scene: AiScene;
  providerId: string;
  providerName: string;
  kind: AiProviderKind;
  apiBase: string;
  apiKey: string;
  model: string;
  isLocal: boolean;
  extra: Record<string, unknown>;
}

export interface ProviderPreset {
  kind: AiProviderKind;
  name: string;
  apiBase: string;
  isLocal: boolean;
  suggestedModels: string[];
  suggestedEmbeddingModels?: string[];
  suggestedRerankModels?: string[];
  hint: string;
}

export const AI_SCENE_META: Record<
  AiScene,
  { label: string; description: string; modelType: 'chat' | 'embedding' | 'rerank' | 'vlm'; optional?: boolean }
> = {
  chat_main: {
    label: '对话模型',
    description: '用于待办拆解、知识库问答与自动整理',
    modelType: 'chat',
  },
  embedding: {
    label: '语义搜索模型',
    description: '让知识库和外部 AI 工具支持按语义匹配内容；不配时默认使用本地关键词搜索',
    modelType: 'embedding',
    optional: true,
  },
  rerank: {
    label: '结果排序模型',
    description: '资料较多时优化搜索结果排序，让最相关的内容排在前面；不配不影响正常搜索',
    modelType: 'rerank',
    optional: true,
  },
  vlm: {
    label: '视觉模型',
    description: '需要 AI 读懂截图、笔记插图或扫描版 PDF 时配置；不配仅处理纯文本',
    modelType: 'vlm',
    optional: true,
  },
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    kind: 'siliconflow',
    name: '硅基流动 (SiliconFlow)',
    apiBase: 'https://api.siliconflow.cn/v1',
    isLocal: false,
    suggestedModels: [
      'Qwen/Qwen2.5-7B-Instruct',
      'Qwen/Qwen2.5-72B-Instruct',
      'deepseek-ai/DeepSeek-V3',
      'Qwen/Qwen2.5-VL-72B-Instruct',
    ],
    suggestedEmbeddingModels: ['BAAI/bge-m3', 'Pro/BAAI/bge-m3'],
    suggestedRerankModels: ['BAAI/bge-reranker-v2-m3'],
    hint: '国内一站式服务，同时支持对话、语义搜索与结果排序模型',
  },
  {
    kind: 'deepseek',
    name: 'DeepSeek 官方',
    apiBase: 'https://api.deepseek.com/v1',
    isLocal: false,
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    hint: '高性价比中文对话与深度思考模型',
  },
  {
    kind: 'dashscope',
    name: '阿里云百炼 (DashScope)',
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    isLocal: false,
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-vl-max'],
    suggestedEmbeddingModels: ['text-embedding-v3'],
    hint: '通义千问全系对话与语义搜索模型',
  },
  {
    kind: 'ollama',
    name: '本地 Ollama（免费离线）',
    apiBase: 'http://127.0.0.1:11434',
    isLocal: true,
    suggestedModels: ['qwen2.5:7b', 'qwen2.5:14b', 'llama3.1:8b'],
    suggestedEmbeddingModels: ['bge-m3', 'nomic-embed-text', 'quentinz/bge-large-zh-v1.5'],
    hint: '完全本地运行、无需费用，自动检测本地已安装模型',
  },
  {
    kind: 'openai_compat',
    name: 'OpenAI / 兼容服务',
    apiBase: 'https://api.openai.com/v1',
    isLocal: false,
    suggestedModels: ['gpt-4o', 'gpt-4o-mini', 'text-embedding-3-small'],
    suggestedEmbeddingModels: ['text-embedding-3-small', 'text-embedding-3-large'],
    hint: '支持任意兼容 OpenAI 接口标准的云端或自建服务',
  },
];

const VALID_SCENES = new Set<AiScene>([
  'chat_main',
  'embedding',
  'rerank',
  'vlm',
]);

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function toOpenAiChatBaseUrl(apiBase: string, isLocalOllama: boolean): string {
  const clean = normalizeBaseUrl(apiBase);
  if (!clean) return isLocalOllama ? 'http://127.0.0.1:11434/v1' : 'https://api.openai.com/v1';
  if (isLocalOllama && !clean.endsWith('/v1')) {
    return `${clean}/v1`;
  }
  return clean;
}

function toOllamaNativeBaseUrl(apiBase: string): string {
  const clean = normalizeBaseUrl(apiBase || 'http://127.0.0.1:11434');
  return clean.replace(/\/v1$/i, '');
}

function hydrateProvider(row: Record<string, unknown>): AiProviderRecord {
  let models: string[] = [];
  try {
    const parsed = JSON.parse(String(row.models_json || '[]'));
    if (Array.isArray(parsed)) {
      models = parsed.map((m) => String(m || '').trim()).filter(Boolean);
    }
  } catch {}

  const kind = String(row.kind || 'openai_compat') as AiProviderKind;
  return {
    id: String(row.id),
    name: String(row.name || '未命名服务商'),
    kind,
    api_base: normalizeBaseUrl(String(row.api_base || '')),
    api_key: decryptSecret(String(row.api_key || '')),
    models,
    is_local: Boolean(row.is_local) || kind === 'ollama',
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function hydrateBinding(row: Record<string, unknown>): AiSceneBindingRecord {
  let extra: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.extra_json || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      extra = parsed as Record<string, unknown>;
    }
  } catch {}
  return {
    scene: String(row.scene) as AiScene,
    provider_id: String(row.provider_id || ''),
    model_name: String(row.model_name || '').trim(),
    extra,
    updated_at: String(row.updated_at || ''),
  };
}

export async function listAiProviders(): Promise<AiProviderRecord[]> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT * FROM ai_providers ORDER BY is_local DESC, created_at ASC`
  )) as Array<Record<string, unknown>>;
  return rows.map(hydrateProvider);
}

export async function upsertAiProvider(input: {
  id?: string;
  name: string;
  kind?: AiProviderKind;
  api_base: string;
  api_key?: string;
  models?: string[];
  is_local?: boolean;
}): Promise<AiProviderRecord> {
  const db = await getDb();
  const id = input.id?.trim() || `prov-${randomUUID().slice(0, 8)}`;
  const kind: AiProviderKind = input.kind ?? 'openai_compat';
  const isLocal = Boolean(input.is_local) || kind === 'ollama';
  const name = input.name.trim() || (isLocal ? '本地 Ollama' : '未命名服务商');
  const apiBase = normalizeBaseUrl(
    input.api_base || (isLocal ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1')
  );
  const models = Array.from(
    new Set((input.models ?? []).map((m) => String(m || '').trim()).filter(Boolean))
  );
  const now = new Date().toISOString();

  const existing = (await db.get(`SELECT * FROM ai_providers WHERE id = ?`, [id])) as
    | Record<string, unknown>
    | undefined;

  // 若前端编辑时传空 api_key 且已有原密钥，且非显式清空，则保留原密钥；落库统一使用本机 AES-256-GCM 加密
  const rawApiKey =
    input.api_key === undefined
      ? decryptSecret(String(existing?.api_key || ''))
      : input.api_key.trim();
  const storedApiKey = encryptSecret(rawApiKey);

  if (existing) {
    await db.run(
      `UPDATE ai_providers
       SET name = ?, kind = ?, api_base = ?, api_key = ?, models_json = ?, is_local = ?, updated_at = ?
       WHERE id = ?`,
      [name, kind, apiBase, storedApiKey, JSON.stringify(models), isLocal ? 1 : 0, now, id]
    );
  } else {
    await db.run(
      `INSERT INTO ai_providers (id, name, kind, api_base, api_key, models_json, is_local, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, kind, apiBase, storedApiKey, JSON.stringify(models), isLocal ? 1 : 0, now, now]
    );
  }

  const row = (await db.get(`SELECT * FROM ai_providers WHERE id = ?`, [id])) as Record<
    string,
    unknown
  >;

  // 若该服务商已绑定到 embedding/rerank/vlm 场景，密钥或接口地址变更后立即同步到 kb_settings
  const boundRows = (await db.all(
    `SELECT scene FROM ai_scene_bindings WHERE provider_id = ?`,
    [id]
  )) as Array<{ scene?: string }>;
  const boundScenes = boundRows
    .map((r) => String(r.scene || '') as AiScene)
    .filter((s) => VALID_SCENES.has(s));
  if (boundScenes.length > 0) {
    await mirrorBindingsToLegacySettings(boundScenes);
  }

  return hydrateProvider(row);
}

export async function deleteAiProvider(id: string): Promise<boolean> {
  const db = await getDb();
  const boundRows = (await db.all(
    `SELECT scene FROM ai_scene_bindings WHERE provider_id = ?`,
    [id]
  )) as Array<{ scene?: string }>;
  const affectedScenes = boundRows
    .map((r) => String(r.scene || '') as AiScene)
    .filter((s) => VALID_SCENES.has(s));

  await db.run(`DELETE FROM ai_scene_bindings WHERE provider_id = ?`, [id]);
  const res = await db.run(`DELETE FROM ai_providers WHERE id = ?`, [id]);
  if (affectedScenes.length > 0) {
    await mirrorBindingsToLegacySettings(affectedScenes);
  }
  return (res.changes ?? 0) > 0;
}

export async function listSceneBindings(): Promise<Record<AiScene, AiSceneBindingRecord | null>> {
  const db = await getDb();
  const rows = (await db.all(`SELECT * FROM ai_scene_bindings`)) as Array<Record<string, unknown>>;
  const result: Record<AiScene, AiSceneBindingRecord | null> = {
    chat_main: null,
    embedding: null,
    rerank: null,
    vlm: null,
  };
  for (const r of rows) {
    const b = hydrateBinding(r);
    if (VALID_SCENES.has(b.scene)) {
      result[b.scene] = b;
    }
  }
  return result;
}

export async function setSceneBinding(input: {
  scene: AiScene;
  provider_id: string;
  model_name: string;
  extra?: Record<string, unknown>;
}): Promise<AiSceneBindingRecord | null> {
  if (!VALID_SCENES.has(input.scene)) {
    throw new Error('不支持的模型配置场景');
  }
  const db = await getDb();
  const providerId = input.provider_id.trim();
  const modelName = input.model_name.trim();
  const now = new Date().toISOString();

  if (!providerId || !modelName) {
    await db.run(`DELETE FROM ai_scene_bindings WHERE scene = ?`, [input.scene]);
    await mirrorBindingsToLegacySettings([input.scene]);
    return null;
  }

  const provider = (await db.get(`SELECT id FROM ai_providers WHERE id = ?`, [providerId])) as
    | { id: string }
    | undefined;
  if (!provider) {
    throw new Error('所选 AI 服务商不存在');
  }

  await db.run(
    `INSERT OR REPLACE INTO ai_scene_bindings (scene, provider_id, model_name, extra_json, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    [input.scene, providerId, modelName, JSON.stringify(input.extra ?? {}), now]
  );

  // 同步镜像到 settings / kb_settings，保持全系统单一真相
  await mirrorBindingsToLegacySettings([input.scene]);

  const row = (await db.get(`SELECT * FROM ai_scene_bindings WHERE scene = ?`, [
    input.scene,
  ])) as Record<string, unknown>;
  return hydrateBinding(row);
}

/**
 * 将模型池中的绑定单向同步到 `kb_settings`，供 WeKnora 引擎唤醒时读取最新凭据。
 * 当指定场景已解除绑定或所属服务商已被删除/清空密钥时，显式清空对应的 legacy 凭据以防回退复活。
 */
export async function mirrorBindingsToLegacySettings(
  targetScenes?: AiScene[]
): Promise<void> {
  const sceneSet = new Set<AiScene>(
    targetScenes && targetScenes.length > 0 ? targetScenes : ['embedding', 'rerank', 'vlm']
  );

  const [embedding, rerank, vlm] = await Promise.all([
    sceneSet.has('embedding')
      ? resolveModelForScene('embedding', { allowFallbackToLegacy: false })
      : Promise.resolve(undefined),
    sceneSet.has('rerank')
      ? resolveModelForScene('rerank', { allowFallbackToLegacy: false })
      : Promise.resolve(undefined),
    sceneSet.has('vlm')
      ? resolveModelForScene('vlm', { allowFallbackToLegacy: false })
      : Promise.resolve(undefined),
  ]);

  const kbPatch: Parameters<typeof updateKbSettings>[0] = {};
  if (sceneSet.has('embedding')) {
    if (embedding) {
      kbPatch.embeddingSource = embedding.isLocal ? 'local' : 'remote';
      kbPatch.embeddingModel = embedding.model;
      if (embedding.isLocal) {
        kbPatch.ollamaBaseUrl = toOllamaNativeBaseUrl(embedding.apiBase);
        kbPatch.embeddingApiBase = '';
        kbPatch.embeddingApiKey = '';
      } else {
        kbPatch.embeddingApiBase = embedding.apiBase;
        kbPatch.embeddingApiKey = embedding.apiKey;
      }
      const dims = Number(embedding.extra?.dimensions);
      if (Number.isFinite(dims) && dims > 0) {
        kbPatch.embeddingDimensions = dims;
      }
    } else {
      kbPatch.embeddingModel = '';
      kbPatch.embeddingApiBase = '';
      kbPatch.embeddingApiKey = '';
    }
  }
  if (sceneSet.has('rerank')) {
    if (rerank) {
      kbPatch.rerankEnabled = true;
      kbPatch.rerankSource = rerank.isLocal ? 'local' : 'remote';
      kbPatch.rerankModel = rerank.model;
      kbPatch.rerankApiBase = rerank.isLocal ? '' : rerank.apiBase;
      kbPatch.rerankApiKey = rerank.isLocal ? '' : rerank.apiKey;
    } else {
      kbPatch.rerankEnabled = false;
      kbPatch.rerankModel = '';
      kbPatch.rerankApiBase = '';
      kbPatch.rerankApiKey = '';
    }
  }
  if (sceneSet.has('vlm')) {
    if (vlm) {
      kbPatch.vlmEnabled = true;
      kbPatch.vlmModel = vlm.model;
      kbPatch.vlmApiBase = vlm.apiBase;
      kbPatch.vlmApiKey = vlm.apiKey;
    } else {
      kbPatch.vlmEnabled = false;
      kbPatch.vlmModel = '';
      kbPatch.vlmApiBase = '';
      kbPatch.vlmApiKey = '';
    }
  }

  if (Object.keys(kbPatch).length > 0) {
    await updateKbSettings(kbPatch);
  }
}

/**
 * 按场景解析真实可用的模型凭据。
 */
export async function resolveModelForScene(
  scene: AiScene,
  options?: { allowFallbackToLegacy?: boolean }
): Promise<ResolvedSceneModel | null> {
  const allowLegacy = options?.allowFallbackToLegacy !== false;
  const db = await getDb();

  const tryDirect = async (targetScene: AiScene): Promise<ResolvedSceneModel | null> => {
    const row = (await db.get(
      `SELECT b.scene, b.provider_id, b.model_name, b.extra_json,
              p.name AS provider_name, p.kind, p.api_base, p.api_key, p.is_local
       FROM ai_scene_bindings b
       JOIN ai_providers p ON p.id = b.provider_id
       WHERE b.scene = ?`,
      [targetScene]
    )) as Record<string, unknown> | undefined;

    if (!row || !row.model_name) return null;
    const kind = String(row.kind || 'openai_compat') as AiProviderKind;
    const isLocal = Boolean(row.is_local) || kind === 'ollama';
    const apiKey = decryptSecret(String(row.api_key || ''));
    if (!isLocal && !apiKey) return null;

    let extra: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(String(row.extra_json || '{}'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        extra = parsed as Record<string, unknown>;
      }
    } catch {}

    const rawBase = normalizeBaseUrl(String(row.api_base || ''));
    const apiBase =
      targetScene === 'embedding' || targetScene === 'rerank'
        ? isLocal
          ? toOllamaNativeBaseUrl(rawBase)
          : rawBase
        : toOpenAiChatBaseUrl(rawBase, isLocal);

    return {
      scene,
      providerId: String(row.provider_id),
      providerName: String(row.provider_name || 'AI 服务商'),
      kind,
      apiBase,
      apiKey,
      model: String(row.model_name).trim(),
      isLocal,
      extra,
    };
  };

  const direct = await tryDirect(scene);
  if (direct) return direct;

  if (!allowLegacy || scene === 'chat_main') return null;

  // Embedding / Rerank / VLM 回退至 kb_settings
  const kb = await getKbSettings();

  if (scene === 'embedding' && kb.embeddingModel) {
    const isLocal = kb.embeddingSource === 'local';
    const apiKey = isLocal ? '' : kb.embeddingApiKey;
    const apiBase = isLocal
      ? toOllamaNativeBaseUrl(kb.ollamaBaseUrl)
      : normalizeBaseUrl(kb.embeddingApiBase);
    if (isLocal || apiKey) {
      return {
        scene: 'embedding',
        providerId: 'kb-settings',
        providerName: isLocal ? '本地 Ollama' : '知识库配置',
        kind: isLocal ? 'ollama' : 'openai_compat',
        apiBase,
        apiKey,
        model: kb.embeddingModel,
        isLocal,
        extra: { dimensions: kb.embeddingDimensions || 1536 },
      };
    }
  }

  if (scene === 'rerank' && kb.rerankEnabled && kb.rerankModel) {
    const isLocal = kb.rerankSource === 'local';
    const apiKey = isLocal ? '' : kb.rerankApiKey;
    const apiBase = isLocal
      ? toOllamaNativeBaseUrl(kb.ollamaBaseUrl)
      : normalizeBaseUrl(kb.rerankApiBase);
    if (isLocal || apiKey) {
      return {
        scene: 'rerank',
        providerId: 'kb-settings',
        providerName: isLocal ? '本地 Ollama' : '知识库配置',
        kind: isLocal ? 'ollama' : 'openai_compat',
        apiBase,
        apiKey,
        model: kb.rerankModel,
        isLocal,
        extra: {},
      };
    }
  }

  if (scene === 'vlm' && kb.vlmEnabled && kb.vlmModel) {
    const apiKey = kb.vlmApiKey;
    const apiBase = normalizeBaseUrl(kb.vlmApiBase);
    if (apiKey) {
      return {
        scene: 'vlm',
        providerId: 'kb-settings',
        providerName: '知识库配置',
        kind: 'openai_compat',
        apiBase,
        apiKey,
        model: kb.vlmModel,
        isLocal: false,
        extra: {},
      };
    }
  }

  return null;
}

/**
 * 自动探测本机 Ollama 服务与已拉取模型清单（区分 Chat 与 Embedding）。
 */
export async function discoverOllamaModels(baseUrlInput?: string): Promise<{
  reachable: boolean;
  baseUrl: string;
  models: Array<{ name: string; isEmbedding: boolean; sizeBytes: number }>;
  error?: string;
}> {
  const baseUrl = toOllamaNativeBaseUrl(baseUrlInput || 'http://127.0.0.1:11434');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) {
      console.error('[Ollama] Discovery HTTP error:', { baseUrl, status: res.status });
      return {
        reachable: false,
        baseUrl,
        models: [],
        error: '本地 Ollama 服务响应异常，请确认服务正常运行',
      };
    }
    const json = (await res.json()) as {
      models?: Array<{ name?: string; size?: number }>;
    };
    const models = (json.models ?? [])
      .map((m) => {
        const name = String(m.name || '').trim();
        const lower = name.toLowerCase();
        const isEmbedding = /embed|bge|m3e|e5-|jina|gte-|minilm/.test(lower);
        return { name, isEmbedding, sizeBytes: Number(m.size ?? 0) };
      })
      .filter((m) => Boolean(m.name));
    return { reachable: true, baseUrl, models };
  } catch (err) {
    console.error('[Ollama] Discovery failed:', { baseUrl, err });
    return {
      reachable: false,
      baseUrl,
      models: [],
      error:
        err instanceof Error && err.name === 'AbortError'
          ? '连接本地 Ollama 超时，请确认服务已启动'
          : '未检测到运行中的本地 Ollama 服务',
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface RemoteModelItem {
  id: string;
  category: 'chat' | 'embedding' | 'rerank';
}

function classifyModelId(id: string): 'chat' | 'embedding' | 'rerank' {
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

/**
 * 通过供应商的 API 自动拉取可用模型列表（支持 OpenAI 兼容 /models 与 Ollama /api/tags）。
 * 编辑已有供应商时若未重新填 apiKey，自动复用数据库里已保存的密钥。
 */
export async function fetchProviderModels(params: {
  providerId?: string;
  apiBase: string;
  apiKey?: string;
  isLocal?: boolean;
  kind?: AiProviderKind;
}): Promise<{
  ok: boolean;
  models: RemoteModelItem[];
  error?: string;
}> {
  let apiBase = normalizeBaseUrl(params.apiBase || '');
  let apiKey = (params.apiKey || '').trim();
  let isLocal = Boolean(params.isLocal) || params.kind === 'ollama';

  if (params.providerId) {
    const db = await getDb();
    const existing = (await db.get(
      `SELECT api_base, api_key, is_local, kind FROM ai_providers WHERE id = ?`,
      [params.providerId]
    )) as { api_base?: string; api_key?: string; is_local?: number; kind?: string } | undefined;
    if (existing) {
      if (!apiBase) apiBase = normalizeBaseUrl(String(existing.api_base || ''));
      if (!apiKey) apiKey = String(existing.api_key || '').trim();
      if (params.isLocal === undefined) {
        isLocal = Boolean(existing.is_local) || existing.kind === 'ollama';
      }
    }
  }

  if (!apiBase) {
    return { ok: false, models: [], error: '请先填写接口地址' };
  }

  // 1. Ollama 原生 /api/tags 优先
  if (isLocal && (params.kind === 'ollama' || apiBase.includes('11434'))) {
    const ollamaRes = await discoverOllamaModels(apiBase);
    if (ollamaRes.reachable && ollamaRes.models.length > 0) {
      return {
        ok: true,
        models: ollamaRes.models.map((m) => ({
          id: m.name,
          category: m.isEmbedding ? 'embedding' : classifyModelId(m.name),
        })),
      };
    }
  }

  // 2. 标准 OpenAI 兼容 GET /models
  const endpoint = /\/models$/i.test(apiBase) ? apiBase : `${apiBase}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const res = await fetch(endpoint, {
      method: 'GET',
      headers,
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.error('[Models] Fetch models HTTP error:', {
        endpoint,
        status: res.status,
        body: text.slice(0, 300),
      });
      let error = `获取模型列表失败（状态码 ${res.status}），请检查接口地址或手动添加模型`;
      if (res.status === 401 || res.status === 403) {
        error = 'API 密钥无效或无权访问，请检查后重试';
      } else if (res.status === 404) {
        error = '未找到模型列表接口，请检查接口地址，或在下方手动添加模型';
      } else if (res.status === 429) {
        error = '请求过于频繁，请稍后再试';
      } else if (res.status >= 500) {
        error = 'AI 服务商暂时不可用，请稍后重试';
      }
      return {
        ok: false,
        models: [],
        error,
      };
    }

    const json = (await res.json()) as unknown;
    const rawList: unknown[] = Array.isArray(json)
      ? json
      : Array.isArray((json as { data?: unknown[] })?.data)
      ? ((json as { data: unknown[] }).data)
      : Array.isArray((json as { models?: unknown[] })?.models)
      ? ((json as { models: unknown[] }).models)
      : [];

    const seen = new Set<string>();
    const models: RemoteModelItem[] = [];
    for (const item of rawList) {
      let id = '';
      if (typeof item === 'string') {
        id = item.trim();
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        id = String(obj.id || obj.name || obj.model || '').trim();
      }
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id, category: classifyModelId(id) });
    }

    models.sort((a, b) => a.id.localeCompare(b.id));
    return {
      ok: true,
      models,
      error: models.length === 0 ? '未获取到可用模型，可在下方手动添加' : undefined,
    };
  } catch (err) {
    console.error('[Models] Fetch models failed:', { endpoint, err });
    return {
      ok: false,
      models: [],
      error:
        err instanceof Error && err.name === 'AbortError'
          ? '获取模型列表超时，请检查网络和接口地址'
          : '无法连接到该接口地址，请检查网络或配置是否正确',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return '••••••';
  return `${trimmed.slice(0, 6)}••••${trimmed.slice(-4)}`;
}
