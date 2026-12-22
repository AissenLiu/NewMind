import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { getKbSettings, updateKbSettings } from '@/lib/weknora/settings';

export type AiProviderKind =
  | 'siliconflow'
  | 'deepseek'
  | 'dashscope'
  | 'openai_compat'
  | 'ollama'
  | 'openrouter';

export type AiScene =
  | 'chat_main'
  | 'brain_distill'
  | 'kb_wiki_chat'
  | 'embedding'
  | 'rerank'
  | 'vlm';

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
    label: '日常 AI 助手',
    description: '用于待办拆解、笔记润色、记忆提炼与知识库问答（下方未单独指定的场景默认都用它）',
    modelType: 'chat',
  },
  brain_distill: {
    label: '后台自动整理记忆（省成本）',
    description: '想把高频后台对话提炼切到低价模型或本机免费 Ollama 时再配；不配默认复用「日常 AI 助手」',
    modelType: 'chat',
    optional: true,
  },
  kb_wiki_chat: {
    label: '知识库长文问答与个人百科',
    description: '想给长文档问答、生成个人百科单独换强推理或长上下文模型时再配；不配默认复用「日常 AI 助手」',
    modelType: 'chat',
    optional: true,
  },
  embedding: {
    label: '知识库与记忆语义搜索',
    description: '让资料库和上下文支持“按意思搜”（需选向量模型）；不配也能用，会自动退回本地关键词搜索',
    modelType: 'embedding',
    optional: true,
  },
  rerank: {
    label: '搜索结果精准排序',
    description: '资料很多、希望检索排序更准时再配（需选重排模型，如 bge-reranker）；不配不影响正常搜索',
    modelType: 'rerank',
    optional: true,
  },
  vlm: {
    label: '看图与扫描 PDF 识别',
    description: '需要 AI 读懂截图、笔记图片或扫描件 PDF 时再配（选带视觉能力的模型）；不配仅处理纯文本',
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
    hint: '国内一站式：同时支持低价蒸馏模型 + BGE-M3 Embedding + BGE-Reranker',
  },
  {
    kind: 'deepseek',
    name: 'DeepSeek 官方',
    apiBase: 'https://api.deepseek.com/v1',
    isLocal: false,
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    hint: '主力推理与性价比极高的中文对话模型',
  },
  {
    kind: 'dashscope',
    name: '阿里云百炼 (DashScope)',
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    isLocal: false,
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-vl-max'],
    suggestedEmbeddingModels: ['text-embedding-v3'],
    hint: '通义千问全系模型与中文 Embedding',
  },
  {
    kind: 'ollama',
    name: '本机 Ollama（免费离线）',
    apiBase: 'http://127.0.0.1:11434',
    isLocal: true,
    suggestedModels: ['qwen2.5:7b', 'qwen2.5:14b', 'llama3.1:8b'],
    suggestedEmbeddingModels: ['bge-m3', 'nomic-embed-text', 'quentinz/bge-large-zh-v1.5'],
    hint: '零云端费用、100% 本地私密运行，自动探测本机已拉取模型',
  },
  {
    kind: 'openai_compat',
    name: 'OpenAI / 兼容中转',
    apiBase: 'https://api.openai.com/v1',
    isLocal: false,
    suggestedModels: ['gpt-4o', 'gpt-4o-mini', 'text-embedding-3-small'],
    suggestedEmbeddingModels: ['text-embedding-3-small', 'text-embedding-3-large'],
    hint: '任意兼容 OpenAI Chat/Embeddings 协议的服务端',
  },
];

const VALID_SCENES = new Set<AiScene>([
  'chat_main',
  'brain_distill',
  'kb_wiki_chat',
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
    name: String(row.name || '未命名供应商'),
    kind,
    api_base: normalizeBaseUrl(String(row.api_base || '')),
    api_key: String(row.api_key || '').trim(),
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

let bootstrapInFlight: Promise<void> | null = null;

/**
 * 若模型池尚为空但旧 `settings` 已有 API Key，自动平滑引导出默认供应商与主力绑定。
 * 使用单飞锁 + 确定性 ID，避免并发首访产生重复「默认模型供应商」。
 */
export async function bootstrapModelPoolIfEmpty(): Promise<void> {
  if (bootstrapInFlight) return bootstrapInFlight;
  bootstrapInFlight = (async () => {
    const db = await getDb();
    const countRow = (await db.get(`SELECT COUNT(*) AS c FROM ai_providers`)) as { c?: number } | undefined;
    if ((countRow?.c ?? 0) > 0) {
      // 顺带清理早期并发可能遗留的完全重复「默认模型供应商」未引用副本
      const dupes = (await db.all(
        `SELECT id, name, api_base, api_key FROM ai_providers ORDER BY created_at ASC`
      )) as Array<{ id: string; name: string; api_base: string; api_key: string }>;
      const seenKey = new Map<string, string>();
      for (const row of dupes) {
        const sig = `${row.name}|${normalizeBaseUrl(row.api_base)}|${row.api_key}`;
        if (!seenKey.has(sig)) {
          seenKey.set(sig, row.id);
        } else {
          const keepId = seenKey.get(sig)!;
          await db.run(
            `UPDATE ai_scene_bindings SET provider_id = ? WHERE provider_id = ?`,
            [keepId, row.id]
          );
          await db.run(`DELETE FROM ai_providers WHERE id = ?`, [row.id]);
        }
      }
      return;
    }

    const core = (await db.get(`SELECT api_base, api_key, model FROM settings WHERE id = 1`)) as
      | { api_base?: string; api_key?: string; model?: string }
      | undefined;
    const kb = await getKbSettings();

    const apiBase = normalizeBaseUrl(String(core?.api_base || ''));
    const apiKey = String(core?.api_key || '').trim();
    const model = String(core?.model || '').trim();

    if (apiKey) {
      const kind: AiProviderKind = apiBase.includes('siliconflow')
        ? 'siliconflow'
        : apiBase.includes('deepseek')
        ? 'deepseek'
        : apiBase.includes('dashscope')
        ? 'dashscope'
        : 'openai_compat';
      const providerId = 'prov-default';
      const models = Array.from(new Set([model, kb.embeddingModel, kb.rerankModel].filter(Boolean)));
      const now = new Date().toISOString();

      await db.run(
        `INSERT OR IGNORE INTO ai_providers (id, name, kind, api_base, api_key, models_json, is_local, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          providerId,
          kind === 'siliconflow'
            ? '硅基流动'
            : kind === 'deepseek'
            ? 'DeepSeek'
            : kind === 'dashscope'
            ? '阿里云百炼'
            : '默认模型供应商',
          kind,
          apiBase || 'https://api.openai.com/v1',
          apiKey,
          JSON.stringify(models),
          now,
          now,
        ]
      );

      if (model) {
        await db.run(
          `INSERT OR IGNORE INTO ai_scene_bindings (scene, provider_id, model_name, extra_json, updated_at)
           VALUES ('chat_main', ?, ?, '{}', ?)`,
          [providerId, model, now]
        );
      }

      if (kb.embeddingModel && kb.embeddingSource !== 'local' && (!kb.embeddingApiKey || kb.embeddingApiKey === apiKey)) {
        await db.run(
          `INSERT OR IGNORE INTO ai_scene_bindings (scene, provider_id, model_name, extra_json, updated_at)
           VALUES ('embedding', ?, ?, ?, ?)`,
          [
            providerId,
            kb.embeddingModel,
            JSON.stringify({ dimensions: kb.embeddingDimensions || 1536 }),
            now,
          ]
        );
      }
    }
  })().finally(() => {
    bootstrapInFlight = null;
  });

  return bootstrapInFlight;
}

export async function listAiProviders(): Promise<AiProviderRecord[]> {
  await bootstrapModelPoolIfEmpty();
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
  const name = input.name.trim() || (isLocal ? '本机 Ollama' : '未命名供应商');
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

  // 若前端编辑时传空 api_key 且已有原密钥，且非显式清空，则保留原密钥
  const apiKey =
    input.api_key === undefined
      ? String(existing?.api_key || '')
      : input.api_key.trim();

  if (existing) {
    await db.run(
      `UPDATE ai_providers
       SET name = ?, kind = ?, api_base = ?, api_key = ?, models_json = ?, is_local = ?, updated_at = ?
       WHERE id = ?`,
      [name, kind, apiBase, apiKey, JSON.stringify(models), isLocal ? 1 : 0, now, id]
    );
  } else {
    await db.run(
      `INSERT INTO ai_providers (id, name, kind, api_base, api_key, models_json, is_local, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, kind, apiBase, apiKey, JSON.stringify(models), isLocal ? 1 : 0, now, now]
    );
  }

  const row = (await db.get(`SELECT * FROM ai_providers WHERE id = ?`, [id])) as Record<
    string,
    unknown
  >;
  return hydrateProvider(row);
}

export async function deleteAiProvider(id: string): Promise<boolean> {
  const db = await getDb();
  await db.run(`DELETE FROM ai_scene_bindings WHERE provider_id = ?`, [id]);
  const res = await db.run(`DELETE FROM ai_providers WHERE id = ?`, [id]);
  return (res.changes ?? 0) > 0;
}

export async function listSceneBindings(): Promise<Record<AiScene, AiSceneBindingRecord | null>> {
  await bootstrapModelPoolIfEmpty();
  const db = await getDb();
  const rows = (await db.all(`SELECT * FROM ai_scene_bindings`)) as Array<Record<string, unknown>>;
  const result: Record<AiScene, AiSceneBindingRecord | null> = {
    chat_main: null,
    brain_distill: null,
    kb_wiki_chat: null,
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
    throw new Error(`不支持的模型场景: ${input.scene}`);
  }
  const db = await getDb();
  const providerId = input.provider_id.trim();
  const modelName = input.model_name.trim();
  const now = new Date().toISOString();

  if (!providerId || !modelName) {
    await db.run(`DELETE FROM ai_scene_bindings WHERE scene = ?`, [input.scene]);
    await mirrorBindingsToLegacySettings();
    return null;
  }

  const provider = (await db.get(`SELECT id FROM ai_providers WHERE id = ?`, [providerId])) as
    | { id: string }
    | undefined;
  if (!provider) {
    throw new Error('所选模型供应商不存在');
  }

  await db.run(
    `INSERT OR REPLACE INTO ai_scene_bindings (scene, provider_id, model_name, extra_json, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    [input.scene, providerId, modelName, JSON.stringify(input.extra ?? {}), now]
  );

  // 同步镜像到 settings / kb_settings，保持全系统单一真相
  await mirrorBindingsToLegacySettings();

  const row = (await db.get(`SELECT * FROM ai_scene_bindings WHERE scene = ?`, [
    input.scene,
  ])) as Record<string, unknown>;
  return hydrateBinding(row);
}

/**
 * 将模型池中的绑定单向镜像到 `settings` 与 `kb_settings`，
 * 确保所有遗留读取点与 WeKnora 引擎在唤醒时都能拿到最新凭据，杜绝多套 Key 不同步导致的 401。
 */
export async function mirrorBindingsToLegacySettings(): Promise<void> {
  const db = await getDb();
  const [chatMain, embedding, rerank, vlm] = await Promise.all([
    resolveModelForScene('chat_main', { allowFallbackToLegacy: false }),
    resolveModelForScene('embedding', { allowFallbackToLegacy: false }),
    resolveModelForScene('rerank', { allowFallbackToLegacy: false }),
    resolveModelForScene('vlm', { allowFallbackToLegacy: false }),
  ]);

  if (chatMain) {
    await db.run(
      `UPDATE settings SET api_base = ?, api_key = ?, model = ? WHERE id = 1`,
      [chatMain.apiBase, chatMain.apiKey, chatMain.model]
    );
  }

  const kbPatch: Parameters<typeof updateKbSettings>[0] = {};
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
  }
  if (rerank) {
    kbPatch.rerankEnabled = true;
    kbPatch.rerankSource = rerank.isLocal ? 'local' : 'remote';
    kbPatch.rerankModel = rerank.model;
    kbPatch.rerankApiBase = rerank.isLocal ? '' : rerank.apiBase;
    kbPatch.rerankApiKey = rerank.isLocal ? '' : rerank.apiKey;
  }
  if (vlm) {
    kbPatch.vlmEnabled = true;
    kbPatch.vlmModel = vlm.model;
    kbPatch.vlmApiBase = vlm.apiBase;
    kbPatch.vlmApiKey = vlm.apiKey;
  }

  if (Object.keys(kbPatch).length > 0) {
    await updateKbSettings(kbPatch);
  }
}

/**
 * 按场景解析真实可用的模型凭据，带完整降级回退链：
 * - `brain_distill` / `kb_wiki_chat` 未单独绑定时自动回退至 `chat_main`
 * - `chat_main` 未在模型池绑定时平滑回退至 `settings` 表
 * - `embedding` / `rerank` / `vlm` 未在模型池绑定时回退至 `kb_settings`
 */
export async function resolveModelForScene(
  scene: AiScene,
  options?: { allowFallbackToLegacy?: boolean }
): Promise<ResolvedSceneModel | null> {
  const allowLegacy = options?.allowFallbackToLegacy !== false;
  if (allowLegacy) {
    await bootstrapModelPoolIfEmpty();
  }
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
    const apiKey = String(row.api_key || '').trim();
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
      providerName: String(row.provider_name || '供应商'),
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

  if (!allowLegacy) return null;

  // Chat 类场景级联回退：brain_distill / kb_wiki_chat -> chat_main -> settings
  if (scene === 'brain_distill' || scene === 'kb_wiki_chat') {
    const main = await tryDirect('chat_main');
    if (main) return { ...main, scene };
  }

  if (scene === 'chat_main' || scene === 'brain_distill' || scene === 'kb_wiki_chat') {
    const core = (await db.get(`SELECT api_base, api_key, model FROM settings WHERE id = 1`)) as
      | { api_base?: string; api_key?: string; model?: string }
      | undefined;
    const apiKey = String(core?.api_key || '').trim();
    const apiBase = normalizeBaseUrl(String(core?.api_base || 'https://api.openai.com/v1'));
    const model = String(core?.model || 'gpt-4o').trim();
    const isLocal = /127\.0\.0\.1|localhost/.test(apiBase) && apiBase.includes('11434');
    if (isLocal || apiKey) {
      return {
        scene,
        providerId: 'legacy-settings',
        providerName: isLocal ? '本机 Ollama' : '默认配置',
        kind: isLocal ? 'ollama' : 'openai_compat',
        apiBase: toOpenAiChatBaseUrl(apiBase, isLocal),
        apiKey,
        model,
        isLocal,
        extra: {},
      };
    }
    return null;
  }

  // Embedding / Rerank / VLM 回退至 kb_settings
  const kb = await getKbSettings();
  const core = (await db.get(`SELECT api_base, api_key FROM settings WHERE id = 1`)) as
    | { api_base?: string; api_key?: string }
    | undefined;

  if (scene === 'embedding' && kb.embeddingModel) {
    const isLocal = kb.embeddingSource === 'local';
    const apiKey = isLocal ? '' : kb.embeddingApiKey || String(core?.api_key || '').trim();
    const apiBase = isLocal
      ? toOllamaNativeBaseUrl(kb.ollamaBaseUrl)
      : normalizeBaseUrl(kb.embeddingApiBase || String(core?.api_base || ''));
    if (isLocal || apiKey) {
      return {
        scene: 'embedding',
        providerId: 'legacy-kb',
        providerName: isLocal ? '本机 Ollama' : '知识库配置',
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
    const apiKey = isLocal ? '' : kb.rerankApiKey || String(core?.api_key || '').trim();
    const apiBase = isLocal
      ? toOllamaNativeBaseUrl(kb.ollamaBaseUrl)
      : normalizeBaseUrl(kb.rerankApiBase || String(core?.api_base || ''));
    if (isLocal || apiKey) {
      return {
        scene: 'rerank',
        providerId: 'legacy-kb',
        providerName: isLocal ? '本机 Ollama' : '知识库配置',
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
    const apiKey = kb.vlmApiKey || String(core?.api_key || '').trim();
    const apiBase = normalizeBaseUrl(kb.vlmApiBase || String(core?.api_base || ''));
    if (apiKey) {
      return {
        scene: 'vlm',
        providerId: 'legacy-kb',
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
      return { reachable: false, baseUrl, models: [], error: `HTTP ${res.status}` };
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
    return {
      reachable: false,
      baseUrl,
      models: [],
      error: err instanceof Error ? err.message : '未检测到运行中的 Ollama 服务',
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
    return { ok: false, models: [], error: '请先填写接口地址 (Base URL)' };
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
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 120);
      return {
        ok: false,
        models: [],
        error: `拉取失败 (HTTP ${res.status})${snippet ? `：${snippet}` : ''}`,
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
      error: models.length === 0 ? '接口返回了空的模型列表' : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error:
        err instanceof Error && err.name === 'AbortError'
          ? '请求超时，请检查接口地址与网络'
          : err instanceof Error
          ? err.message
          : '无法连接到模型接口',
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
