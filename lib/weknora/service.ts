import { getDb } from '@/lib/db';
import { bumpDomainVersion, getOrComputeCached } from '@/lib/cache';
import { loadLlmSettings } from '@/lib/llm';
import { resolveModelForScene } from '@/lib/models/registry';
import {
  wkClearModelCredential,
  wkCreateKnowledgeBase,
  wkCreateKnowledgeFromUrl,
  wkCreateManualKnowledge,
  wkCreateModel,
  wkCreateTag,
  wkCreateWikiPage,
  wkDeleteKnowledge,
  wkDeleteKnowledgeBase,
  wkDeleteTag,
  wkDeleteWikiPage,
  wkGetKnowledge,
  wkGetKnowledgeBase,
  wkGetKnowledgeMoveProgress,
  wkGetWikiGraph,
  wkGetWikiPage,
  wkGetWikiRevision,
  wkGetWikiStats,
  wkHybridSearch,
  wkListChunks,
  wkListKnowledge,
  wkListKnowledgeBases,
  wkListModels,
  wkListTags,
  wkListWikiPages,
  wkListWikiRevisions,
  wkMoveKnowledge,
  wkPatchKnowledgeBase,
  wkRebuildKnowledgeBaseIndex,
  wkRebuildWikiLinks,
  wkReparseKnowledge,
  wkRevertWikiPage,
  wkSearchWikiPages,
  wkUpdateChunk,
  wkUpdateKnowledgeTagsBatch,
  wkUpdateManualKnowledge,
  wkUpdateModel,
  wkUpdateModelCredentials,
  wkUpdateWikiPage,
  wkUploadKnowledgeFile,
  type WeKnoraParserRule,
} from '@/lib/weknora/client';
import { ensureStarterKnowledgeBaseSeeded } from '@/lib/starter-seed';
import { readWeKnoraManifest, resolveWeKnoraRuntimeDir } from '@/lib/weknora/runtime';
import {
  deleteDocumentMeta,
  deleteKbPermission,
  getAllKbPermissions,
  getDocumentMetaMap,
  getKbPermission,
  getKbSettings,
  recordDocumentMeta,
  reorderKnowledgeBasePermissions,
  setKbPermission,
  updateDocumentMetaKb,
  updateKbSettings,
} from '@/lib/weknora/settings';
import type {
  EnrichedKnowledge,
  EnrichedKnowledgeBase,
  KbDocumentOrigin,
  KbMcpAccess,
  KbRole,
  WeKnoraChunk,
  WeKnoraKnowledge,
  WeKnoraModel,
  WeKnoraSearchResult,
  WeKnoraTag,
  WeKnoraWikiGraphData,
  WeKnoraWikiPage,
  WeKnoraWikiPageRevision,
  WeKnoraWikiStats,
} from '@/lib/weknora/types';

async function upsertWeKnoraModel(
  existingModels: WeKnoraModel[],
  cachedId: string,
  spec: {
    type: WeKnoraModel['type'];
    name: string;
    displayName: string;
    source: 'remote' | 'local';
    parameters: Record<string, unknown>;
    isDefault?: boolean;
  }
): Promise<string> {
  const matched =
    (cachedId ? existingModels.find((m) => m.id === cachedId) : undefined) ||
    existingModels.find(
      (m) => m.type === spec.type && m.name === spec.name && m.source === spec.source
    );

  if (matched) {
    const updated = await wkUpdateModel(matched.id, {
      name: spec.name,
      display_name: spec.displayName,
      parameters: spec.parameters,
      is_default: spec.isDefault ?? true,
    });
    const targetId = updated?.id || matched.id;
    // WeKnora v0.9.1 PUT /models/:id 会忽略 api_key，必须通过 /credentials 子资源显式写入
    const apiKey = typeof spec.parameters.api_key === 'string' ? spec.parameters.api_key.trim() : '';
    if (apiKey) {
      await wkUpdateModelCredentials(targetId, { api_key: apiKey });
    } else if (spec.source === 'local') {
      await wkClearModelCredential(targetId, 'api_key').catch(() => {});
    }
    return targetId;
  }

  const created = await wkCreateModel({
    name: spec.name,
    display_name: spec.displayName,
    type: spec.type,
    source: spec.source,
    description: '由 NewMind 自动同步配置',
    parameters: spec.parameters,
    is_default: spec.isDefault ?? true,
  });
  return created.id;
}

/**
 * 将 NewMind 的统一模型池绑定（优先）与兼容配置单向同步到 WeKnora 引擎。
 * 彻底杜绝换模型/改 Key 后 WeKnora 侧报 401。
 */
export async function syncModelsToWeKnora(): Promise<{
  embeddingModelId: string;
  chatModelId: string;
  rerankModelId: string;
  vlmModelId: string;
}> {
  const [kbSettings, existingModels, embedSpec, chatSpec, rerankSpec, vlmSpec] = await Promise.all([
    getKbSettings(),
    wkListModels(),
    resolveModelForScene('embedding'),
    resolveModelForScene('chat_main'),
    resolveModelForScene('rerank'),
    resolveModelForScene('vlm'),
  ]);

  let embeddingModelId = kbSettings.weknoraEmbeddingModelId;
  let chatModelId = kbSettings.weknoraChatModelId;
  let rerankModelId = kbSettings.weknoraRerankModelId;
  let vlmModelId = kbSettings.weknoraVlmModelId;

  // 1. Embedding 模型（知识库与 L5 系统库语义索引核心）
  if (embedSpec && embedSpec.model) {
    const isLocal = embedSpec.isLocal;
    const dimension =
      Number(embedSpec.extra?.dimensions) || kbSettings.embeddingDimensions || 1536;
    if (isLocal || embedSpec.apiKey) {
      embeddingModelId = await upsertWeKnoraModel(existingModels, embeddingModelId, {
        type: 'Embedding',
        name: embedSpec.model,
        displayName: `NewMind Embedding (${embedSpec.model})`,
        source: isLocal ? 'local' : 'remote',
        parameters: {
          base_url: embedSpec.apiBase,
          api_key: isLocal ? '' : embedSpec.apiKey,
          provider: isLocal ? 'ollama' : 'generic',
          embedding_parameters: {
            dimension,
          },
        },
        isDefault: true,
      });
    }
  } else {
    const existingEmbed = existingModels.find((m) => m.type === 'Embedding');
    if (existingEmbed) embeddingModelId = existingEmbed.id;
  }

  // 2. Chat / KnowledgeQA 模型（知识库问答与 L5 个人百科编译）
  if (chatSpec && chatSpec.model && (chatSpec.isLocal || chatSpec.apiKey)) {
    chatModelId = await upsertWeKnoraModel(existingModels, chatModelId, {
      type: 'KnowledgeQA',
      name: chatSpec.model,
      displayName: `NewMind Chat (${chatSpec.model})`,
      source: chatSpec.isLocal ? 'local' : 'remote',
      parameters: {
        base_url: chatSpec.isLocal
          ? chatSpec.apiBase.replace(/\/v1$/i, '')
          : chatSpec.apiBase,
        api_key: chatSpec.isLocal ? '' : chatSpec.apiKey,
        provider: chatSpec.isLocal ? 'ollama' : 'generic',
      },
      isDefault: true,
    });
  } else {
    const existingChat = existingModels.find((m) => m.type === 'KnowledgeQA');
    if (existingChat) chatModelId = existingChat.id;
  }

  // 3. Rerank 重排模型（可选）
  if (rerankSpec && rerankSpec.model && (rerankSpec.isLocal || rerankSpec.apiKey)) {
    rerankModelId = await upsertWeKnoraModel(existingModels, rerankModelId, {
      type: 'Rerank',
      name: rerankSpec.model,
      displayName: `NewMind Rerank (${rerankSpec.model})`,
      source: rerankSpec.isLocal ? 'local' : 'remote',
      parameters: {
        base_url: rerankSpec.apiBase,
        api_key: rerankSpec.isLocal ? '' : rerankSpec.apiKey,
        provider: rerankSpec.isLocal ? 'ollama' : 'generic',
      },
      isDefault: true,
    });
  } else {
    rerankModelId = '';
  }

  // 4. VLM 视觉模型（可选，用于图片/扫描件 OCR）
  if (vlmSpec && vlmSpec.model && (vlmSpec.isLocal || vlmSpec.apiKey)) {
    vlmModelId = await upsertWeKnoraModel(existingModels, vlmModelId, {
      type: 'VLLM',
      name: vlmSpec.model,
      displayName: `NewMind VLM (${vlmSpec.model})`,
      source: vlmSpec.isLocal ? 'local' : 'remote',
      parameters: {
        base_url: vlmSpec.apiBase,
        api_key: vlmSpec.isLocal ? '' : vlmSpec.apiKey,
        provider: vlmSpec.isLocal ? 'ollama' : 'generic',
        supports_vision: true,
      },
      isDefault: true,
    });
  } else {
    vlmModelId = '';
  }

  await updateKbSettings({
    weknoraEmbeddingModelId: embeddingModelId,
    weknoraChatModelId: chatModelId,
    weknoraRerankModelId: rerankModelId,
    weknoraVlmModelId: vlmModelId,
  });

  // 若此前在未配置语义模型时创建了示例知识库（embedding_model_id 为空），
  // 配置好模型后自动补齐绑定并发布其中的草稿示例文档，使其立刻支持混合搜索。
  if (embeddingModelId) {
    void upgradeUnboundStarterKnowledgeBases(embeddingModelId, chatModelId).catch(() => {});
  }

  return { embeddingModelId, chatModelId, rerankModelId, vlmModelId };
}

async function upgradeUnboundStarterKnowledgeBases(
  embeddingModelId: string,
  chatModelId: string
): Promise<void> {
  const [kbs, perms] = await Promise.all([wkListKnowledgeBases(), getAllKbPermissions()]);
  const unbound = kbs.filter((kb) => {
    const perm = perms.get(kb.id);
    const isUserKb = (perm?.kbRole ?? 'user') === 'user' && !perm?.isHiddenInUi;
    return isUserKb && !kb.embedding_model_id;
  });
  if (unbound.length === 0) return;

  for (const kb of unbound) {
    try {
      await wkPatchKnowledgeBase(kb.id, {
        embedding_model_id: embeddingModelId,
        summary_model_id: chatModelId || undefined,
      });
      const docs = await wkListKnowledge(kb.id, { page: 1, pageSize: 50 });
      for (const doc of docs.data) {
        const isDraftManual =
          doc.type === 'manual' &&
          (doc.parse_status || '').toLowerCase() === 'draft' &&
          typeof doc.metadata?.content === 'string' &&
          doc.metadata.content.trim().length > 0;
        if (isDraftManual) {
          await wkUpdateManualKnowledge(doc.id, {
            title: doc.title,
            content: doc.metadata!.content!,
          }).catch(() => {});
        }
      }
      bumpDomainVersion('kb');
    } catch {
      // 忽略单个知识库升级失败，不阻断主流程
    }
  }
}

async function listKnowledgeBasesCached() {
  return getOrComputeCached({
    key: 'weknora:kbs:raw',
    ttlMs: 15_000,
    domains: ['kb', 'kb_settings'],
    loader: () => wkListKnowledgeBases(),
  });
}

export async function listEnrichedKnowledgeBases(options?: {
  includeSystem?: boolean;
}): Promise<EnrichedKnowledgeBase[]> {
  if (!options?.includeSystem) {
    await ensureStarterKnowledgeBaseSeeded();
  }

  const [kbs, perms] = await Promise.all([
    listKnowledgeBasesCached(),
    getAllKbPermissions(),
  ]);

  const enriched = kbs
    .map((kb, index) => {
      const perm = perms.get(kb.id);
      const kbRole: KbRole = perm?.kbRole ?? 'user';
      const isHiddenInUi = Boolean(perm?.isHiddenInUi || kbRole !== 'user');
      return {
        item: {
          ...kb,
          mcp_access: perm?.mcpAccess ?? 'readonly',
          kb_role: kbRole,
          is_hidden_in_ui: isHiddenInUi,
        },
        sortOrder: perm?.sortOrder ?? 0,
        originalIndex: index,
      };
    })
    .filter((entry) => options?.includeSystem || !entry.item.is_hidden_in_ui);

  enriched.sort((a, b) => {
    const aHas = a.sortOrder > 0;
    const bHas = b.sortOrder > 0;
    if (aHas && bHas && a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (aHas !== bHas) return aHas ? -1 : 1;
    return a.originalIndex - b.originalIndex;
  });

  return enriched.map((e) => e.item);
}

export async function reorderKnowledgeBases(orderedIds: string[]): Promise<void> {
  await reorderKnowledgeBasePermissions(orderedIds);
}

export async function getEnrichedKnowledgeBase(kbId: string): Promise<EnrichedKnowledgeBase> {
  const [kb, perm] = await Promise.all([
    wkGetKnowledgeBase(kbId),
    getKbPermission(kbId),
  ]);
  return {
    ...kb,
    mcp_access: perm.mcpAccess,
    kb_role: perm.kbRole,
    is_hidden_in_ui: Boolean(perm.isHiddenInUi || perm.kbRole !== 'user'),
  };
}

export const ANYDOC_LOCAL_FILE_TYPES = [
  'pdf',
  'doc',
  'docx',
  'docm',
  'ppt',
  'pptx',
  'pptm',
  'xls',
  'xlsx',
  'xlsm',
  'epub',
  'rtf',
  'odt',
  'ods',
  'odp',
];

/**
 * 为内置 WeKnora Lite 生成默认文档解析路由规则：
 * WeKnora 默认把 pdf 排除在 anydoc 自动路由外（去连 Python docreader），
 * 内嵌模式下显式将 pdf / Office 路由到进程内 anydoc（或用户配置的云端解析）即可离线解析。
 */
async function buildLocalParserEngineRules(): Promise<WeKnoraParserRule[] | undefined> {
  const kbSettings = await getKbSettings();
  if (kbSettings.engineMode === 'external') {
    return undefined;
  }

  const manifest = readWeKnoraManifest(resolveWeKnoraRuntimeDir());
  if (manifest.anydoc) {
    return [{ file_types: ANYDOC_LOCAL_FILE_TYPES, engine: 'anydoc' }];
  }
  return undefined;
}

export async function createKnowledgeBaseWithMeta(params: {
  name: string;
  description?: string;
  mcpAccess?: KbMcpAccess;
  kbRole?: KbRole;
  isHiddenInUi?: boolean;
  chunkSize?: number;
  chunkOverlap?: number;
}): Promise<EnrichedKnowledgeBase> {
  const [synced, parserRules] = await Promise.all([
    syncModelsToWeKnora(),
    buildLocalParserEngineRules(),
  ]);
  if (!synced.embeddingModelId) {
    throw new Error(
      '创建知识库前，请先到「设置 → AI 模型」配置语义搜索模型。'
    );
  }

  const created = await wkCreateKnowledgeBase({
    name: params.name.trim(),
    description: params.description?.trim() || '',
    embedding_model_id: synced.embeddingModelId,
    summary_model_id: synced.chatModelId || undefined,
    chunking_config: {
      chunk_size: params.chunkSize ?? 512,
      chunk_overlap: params.chunkOverlap ?? 100,
      separators: ['\n\n', '\n', '。', '！', '？', '.', '!', '?', ' '],
      parser_engine_rules: parserRules,
    },
  });

  const access: KbMcpAccess = params.mcpAccess ?? 'readonly';
  const kbRole: KbRole = params.kbRole ?? 'user';
  const isHiddenInUi = Boolean(params.isHiddenInUi || kbRole !== 'user');
  await setKbPermission(created.id, access, { kbRole, isHiddenInUi });

  return {
    ...created,
    mcp_access: access,
    kb_role: kbRole,
    is_hidden_in_ui: isHiddenInUi,
  };
}

export async function updateKnowledgeBaseWithMeta(
  kbId: string,
  params: {
    name?: string;
    description?: string;
    mcpAccess?: KbMcpAccess;
    chunkSize?: number;
    chunkOverlap?: number;
  }
): Promise<EnrichedKnowledgeBase> {
  const existingPerm = await getKbPermission(kbId);
  if (existingPerm.kbRole !== 'user') {
    throw new Error('系统默认数据不支持手动修改');
  }

  const hasUpstreamChange =
    params.name !== undefined ||
    params.description !== undefined ||
    params.chunkSize !== undefined ||
    params.chunkOverlap !== undefined;

  const kb = hasUpstreamChange
    ? await wkPatchKnowledgeBase(kbId, {
        name: params.name?.trim(),
        description: params.description?.trim(),
        chunking_config:
          params.chunkSize !== undefined || params.chunkOverlap !== undefined
            ? {
                chunk_size: params.chunkSize,
                chunk_overlap: params.chunkOverlap,
              }
            : undefined,
      })
    : await wkGetKnowledgeBase(kbId);

  if (params.mcpAccess !== undefined) {
    await setKbPermission(kbId, params.mcpAccess);
  }

  const perm = await getKbPermission(kbId);

  return {
    ...kb,
    mcp_access: perm.mcpAccess,
    kb_role: perm.kbRole,
    is_hidden_in_ui: Boolean(perm.isHiddenInUi || perm.kbRole !== 'user'),
  };
}

export async function deleteKnowledgeBaseWithMeta(
  kbId: string,
  options?: { allowSystem?: boolean }
): Promise<void> {
  const perm = await getKbPermission(kbId);
  if (perm.kbRole !== 'user' && !options?.allowSystem) {
    throw new Error('系统默认数据不支持删除');
  }
  await wkDeleteKnowledgeBase(kbId);
  await deleteKbPermission(kbId);
}

export async function listEnrichedDocuments(
  kbId: string,
  params?: { page?: number; pageSize?: number; keyword?: string; tagId?: string }
): Promise<{ data: EnrichedKnowledge[]; total: number; page: number; pageSize: number }> {
  const [res, metaMap] = await Promise.all([
    wkListKnowledge(kbId, params),
    getDocumentMetaMap(kbId),
  ]);

  return {
    ...res,
    data: res.data.map((doc) => {
      const meta = metaMap.get(doc.id);
      return {
        ...doc,
        source_origin: meta?.sourceOrigin ?? (doc.channel === 'mcp' ? 'mcp' : 'ui'),
      };
    }),
  };
}

export async function ingestFileDocument(params: {
  kbId: string;
  fileName: string;
  buffer: Buffer;
  mimeType?: string;
  tagId?: string;
  origin: KbDocumentOrigin;
}): Promise<EnrichedKnowledge> {
  const parserEngineRules = await buildLocalParserEngineRules();
  // 顺带为已创建的旧知识库补齐本地 PDF/Office 解析路由
  if (parserEngineRules && parserEngineRules.length > 0) {
    try {
      await wkPatchKnowledgeBase(params.kbId, {
        parser_file_types: parserEngineRules[0].file_types,
        parser_engine: parserEngineRules[0].engine,
      });
    } catch {}
  }

  const doc = await wkUploadKnowledgeFile(params.kbId, {
    fileName: params.fileName,
    buffer: params.buffer,
    mimeType: params.mimeType,
    tagId: params.tagId,
    channel: params.origin === 'mcp' ? 'mcp' : 'web',
    parserEngineRules,
  });
  await recordDocumentMeta({
    knowledgeId: doc.id,
    kbId: params.kbId,
    sourceOrigin: params.origin,
    title: doc.title || params.fileName,
    fileType: doc.file_type || params.fileName.split('.').pop() || 'file',
  });
  return { ...doc, source_origin: params.origin };
}

export async function ingestUrlDocument(params: {
  kbId: string;
  url: string;
  title?: string;
  tagId?: string;
  origin: KbDocumentOrigin;
}): Promise<EnrichedKnowledge> {
  const doc = await wkCreateKnowledgeFromUrl(params.kbId, {
    url: params.url.trim(),
    title: params.title?.trim() || undefined,
    tagId: params.tagId,
    channel: params.origin === 'mcp' ? 'mcp' : 'web',
  });
  await recordDocumentMeta({
    knowledgeId: doc.id,
    kbId: params.kbId,
    sourceOrigin: params.origin,
    title: doc.title || params.title || params.url.trim(),
    fileType: 'url',
  });
  return { ...doc, source_origin: params.origin };
}

export async function ingestTextDocument(params: {
  kbId: string;
  title: string;
  content: string;
  tagId?: string;
  origin: KbDocumentOrigin;
}): Promise<EnrichedKnowledge> {
  const doc = await wkCreateManualKnowledge(params.kbId, {
    title: params.title.trim() || '未命名文档',
    content: params.content,
    tagId: params.tagId,
    channel: params.origin === 'mcp' ? 'mcp' : 'web',
  });
  await recordDocumentMeta({
    knowledgeId: doc.id,
    kbId: params.kbId,
    sourceOrigin: params.origin,
    title: doc.title || params.title.trim() || '未命名文档',
    fileType: 'manual',
  });
  return { ...doc, source_origin: params.origin };
}

export async function removeDocumentWithMeta(knowledgeId: string): Promise<void> {
  await wkDeleteKnowledge(knowledgeId);
  await deleteDocumentMeta(knowledgeId);
}

export async function reparseDocument(knowledgeId: string): Promise<WeKnoraKnowledge> {
  const parserEngineRules = await buildLocalParserEngineRules();
  if (parserEngineRules && parserEngineRules.length > 0) {
    try {
      const doc = await wkGetKnowledge(knowledgeId);
      if (doc.knowledge_base_id) {
        await wkPatchKnowledgeBase(doc.knowledge_base_id, {
          parser_file_types: parserEngineRules[0].file_types,
          parser_engine: parserEngineRules[0].engine,
        });
      }
    } catch {}
  }
  return wkReparseKnowledge(knowledgeId, parserEngineRules);
}

/**
 * 批量重新解析指定知识库下所有解析失败的文档。
 */
export async function reparseFailedDocumentsInKb(kbId: string): Promise<{
  totalFailed: number;
  triggered: number;
  errors: string[];
}> {
  const parserEngineRules = await buildLocalParserEngineRules();
  if (parserEngineRules && parserEngineRules.length > 0) {
    try {
      await wkPatchKnowledgeBase(kbId, {
        parser_file_types: parserEngineRules[0].file_types,
        parser_engine: parserEngineRules[0].engine,
      });
    } catch {}
  }

  const failedIds: Array<{ id: string; title: string }> = [];
  let page = 1;
  const pageSize = 100;
  while (true) {
    const res = await wkListKnowledge(kbId, { page, pageSize });
    for (const doc of res.data) {
      const s = (doc.parse_status || '').toLowerCase();
      if (s === 'failed' || s === 'error') {
        failedIds.push({ id: doc.id, title: doc.title || doc.file_name || doc.id });
      }
    }
    if (page * pageSize >= res.total || res.data.length === 0) break;
    page += 1;
  }

  let triggered = 0;
  const errors: string[] = [];
  for (const item of failedIds) {
    try {
      await wkReparseKnowledge(item.id, parserEngineRules);
      triggered += 1;
    } catch (err) {
      errors.push(`${item.title}: ${err instanceof Error ? err.message : '重解析失败'}`);
    }
  }

  return { totalFailed: failedIds.length, triggered, errors };
}

export async function listKbTags(kbId: string): Promise<WeKnoraTag[]> {
  return wkListTags(kbId);
}

export async function createKbTag(
  kbId: string,
  name: string,
  color?: string
): Promise<WeKnoraTag> {
  return wkCreateTag(kbId, { name: name.trim(), color });
}

export async function deleteKbTag(kbId: string, tagId: string): Promise<void> {
  return wkDeleteTag(kbId, tagId);
}

export async function assignDocumentTag(
  knowledgeId: string,
  tagId: string | null
): Promise<void> {
  return wkUpdateKnowledgeTagsBatch({ [knowledgeId]: tagId });
}

export async function moveDocumentsBatchToKnowledgeBase(params: {
  knowledgeIds: string[];
  sourceKbId: string;
  targetKbId: string;
  mode?: 'reuse_vectors' | 'reparse';
}): Promise<{
  taskId: string;
  movedCount: number;
  status: string;
  completed: boolean;
  effectiveMode: 'reuse_vectors' | 'reparse';
  targetKbName: string;
}> {
  const uniqueIds = Array.from(new Set(params.knowledgeIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new Error('请至少选择一篇文档');
  }
  if (uniqueIds.length > 20) {
    throw new Error('单次批量移动最多支持 20 篇文档');
  }
  if (params.sourceKbId === params.targetKbId) {
    throw new Error('文档已经位于目标知识库中');
  }

  const [sourceKb, targetKb, sourcePerm, targetPerm] = await Promise.all([
    wkGetKnowledgeBase(params.sourceKbId),
    wkGetKnowledgeBase(params.targetKbId),
    getKbPermission(params.sourceKbId),
    getKbPermission(params.targetKbId),
  ]);

  if (sourcePerm.kbRole !== 'user' || targetPerm.kbRole !== 'user') {
    throw new Error('系统默认数据不支持跨库移动');
  }

  let effectiveMode: 'reuse_vectors' | 'reparse' = params.mode || 'reuse_vectors';
  if (
    effectiveMode === 'reuse_vectors' &&
    sourceKb.embedding_model_id &&
    targetKb.embedding_model_id &&
    sourceKb.embedding_model_id !== targetKb.embedding_model_id
  ) {
    effectiveMode = 'reparse';
  }

  const moveRes = await wkMoveKnowledge({
    knowledgeIds: uniqueIds,
    sourceKbId: params.sourceKbId,
    targetKbId: params.targetKbId,
    mode: effectiveMode,
  });

  let status = 'pending';
  let completed = false;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const prog = await wkGetKnowledgeMoveProgress(moveRes.task_id);
      status = (prog.status || '').toLowerCase();
      if (status === 'completed' || status === 'success' || prog.progress >= 100) {
        completed = true;
        break;
      }
      if (status === 'failed' || status === 'error') {
        throw new Error(prog.error || prog.message || '移动文档失败，请稍后重试');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('失败')) throw err;
      break;
    }
  }

  await updateDocumentMetaKb(uniqueIds, params.targetKbId);

  return {
    taskId: moveRes.task_id,
    movedCount: uniqueIds.length,
    status,
    completed,
    effectiveMode,
    targetKbName: targetKb.name,
  };
}

export async function assignDocumentsTagBatch(
  knowledgeIds: string[],
  tagId: string | null
): Promise<void> {
  const updates: Record<string, string | null> = {};
  for (const id of knowledgeIds) {
    const trimmed = id.trim();
    if (trimmed) updates[trimmed] = tagId;
  }
  if (Object.keys(updates).length === 0) return;
  await wkUpdateKnowledgeTagsBatch(updates);
}

export async function removeDocumentsBatchWithMeta(knowledgeIds: string[]): Promise<{
  deleted: number;
  errors: string[];
}> {
  let deleted = 0;
  const errors: string[] = [];
  for (const id of knowledgeIds) {
    try {
      await removeDocumentWithMeta(id);
      deleted += 1;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : '删除失败');
    }
  }
  return { deleted, errors };
}

/**
 * 将单个已就绪文档跨知识库移动（默认复用向量，零额外 Embedding 消耗）。
 */
export async function moveDocumentToKnowledgeBase(params: {
  knowledgeId: string;
  sourceKbId?: string;
  targetKbId: string;
  mode?: 'reuse_vectors' | 'reparse';
}): Promise<{
  taskId: string;
  status: string;
  completed: boolean;
  effectiveMode: 'reuse_vectors' | 'reparse';
  targetKbName: string;
}> {
  const [doc, targetKb, targetPerm] = await Promise.all([
    wkGetKnowledge(params.knowledgeId),
    wkGetKnowledgeBase(params.targetKbId),
    getKbPermission(params.targetKbId),
  ]);

  const sourceKbId = params.sourceKbId || doc.knowledge_base_id;
  if (!sourceKbId) {
    throw new Error('无法确定文档当前所属知识库');
  }
  if (sourceKbId === params.targetKbId) {
    throw new Error('文档已经位于目标知识库中');
  }

  const sourcePerm = await getKbPermission(sourceKbId);
  if (sourcePerm.kbRole !== 'user' || targetPerm.kbRole !== 'user') {
    throw new Error('系统默认数据不支持跨库移动');
  }

  if ((doc.parse_status || '').toLowerCase() !== 'completed') {
    throw new Error('仅「已就绪」状态的文档支持移动，请等待解析完成或先重新解析');
  }

  const sourceKb = await wkGetKnowledgeBase(sourceKbId);
  let effectiveMode: 'reuse_vectors' | 'reparse' = params.mode || 'reuse_vectors';
  if (
    effectiveMode === 'reuse_vectors' &&
    sourceKb.embedding_model_id &&
    targetKb.embedding_model_id &&
    sourceKb.embedding_model_id !== targetKb.embedding_model_id
  ) {
    effectiveMode = 'reparse';
  }

  const moveRes = await wkMoveKnowledge({
    knowledgeIds: [params.knowledgeId],
    sourceKbId,
    targetKbId: params.targetKbId,
    mode: effectiveMode,
  });

  // 轮询短时等待异步任务完成（本地 SQLite 复用向量通常 1 秒内完成）
  let status = 'pending';
  let completed = false;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const prog = await wkGetKnowledgeMoveProgress(moveRes.task_id);
      status = (prog.status || '').toLowerCase();
      if (status === 'completed' || status === 'success' || prog.progress >= 100) {
        completed = true;
        break;
      }
      if (status === 'failed' || status === 'error') {
        throw new Error(prog.error || prog.message || '移动文档失败，请稍后重试');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('失败')) throw err;
      break;
    }
  }

  await updateDocumentMetaKb([params.knowledgeId], params.targetKbId);

  return {
    taskId: moveRes.task_id,
    status,
    completed,
    effectiveMode,
    targetKbName: targetKb.name,
  };
}

export async function listDocumentChunks(
  knowledgeId: string,
  page = 1,
  pageSize = 30
): Promise<{ data: WeKnoraChunk[]; total: number; page: number; pageSize: number }> {
  return wkListChunks(knowledgeId, page, pageSize);
}

export async function updateDocumentChunk(
  knowledgeId: string,
  chunkId: string,
  content: string,
  isEnabled?: boolean
): Promise<WeKnoraChunk> {
  return wkUpdateChunk(knowledgeId, chunkId, { content, is_enabled: isEnabled });
}

/**
 * 分段读取文档原文，专为外部 Agent 按需读全文而不撑爆上下文设计。
 */
export async function readDocumentWindow(params: {
  knowledgeId: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  document: WeKnoraKnowledge;
  page: number;
  pageSize: number;
  totalChunks: number;
  hasMore: boolean;
  chunks: Array<{
    id: string;
    chunk_index: number;
    content: string;
    start_at?: number;
    end_at?: number;
  }>;
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 12));
  const [doc, chunksRes] = await Promise.all([
    wkGetKnowledge(params.knowledgeId),
    wkListChunks(params.knowledgeId, page, pageSize),
  ]);

  const sorted = [...chunksRes.data].sort((a, b) => a.chunk_index - b.chunk_index);
  return {
    document: doc,
    page,
    pageSize,
    totalChunks: chunksRes.total,
    hasMore: page * pageSize < chunksRes.total,
    chunks: sorted.map((c) => ({
      id: c.id,
      chunk_index: c.chunk_index,
      content: c.content,
      start_at: c.start_at,
      end_at: c.end_at,
    })),
  };
}

/**
 * 跨知识库混合检索（BM25 + 向量 + 可选 Rerank）。
 */
export async function searchKnowledgeBases(params: {
  query: string;
  kbIds: string[];
  matchCount?: number;
  vectorThreshold?: number;
  keywordThreshold?: number;
  disableVectorMatch?: boolean;
  disableKeywordsMatch?: boolean;
  knowledgeIds?: string[];
  tagIds?: string[];
  useRerank?: boolean;
}): Promise<Array<WeKnoraSearchResult & { knowledge_base_name?: string }>> {
  const queryText = params.query.trim();
  if (!queryText || params.kbIds.length === 0) return [];

  const kbSettings = await getKbSettings();
  const matchCount = Math.min(30, Math.max(1, params.matchCount ?? 8));
  const rerankModelId =
    params.useRerank !== false && kbSettings.rerankEnabled && kbSettings.weknoraRerankModelId
      ? kbSettings.weknoraRerankModelId
      : undefined;

  const allKbs = await listKnowledgeBasesCached();
  const kbMap = new Map(allKbs.map((k) => [k.id, k]));
  const kbNameMap = new Map(allKbs.map((k) => [k.id, k.name]));

  // 跳过文档数为 0 的空知识库，避免白白触发远程 Embedding 请求（空库直接 0ms 跳过）
  const activeKbIds = params.kbIds.filter((kbId) => {
    if (params.knowledgeIds && params.knowledgeIds.length > 0) return true;
    const kb = kbMap.get(kbId);
    if (!kb) return true;
    const docCount = Number((kb as { knowledge_count?: number }).knowledge_count ?? -1);
    return docCount !== 0;
  });
  if (activeKbIds.length === 0) return [];

  // 逐库并行召回后按分数归并，兼容不同知识库绑定不同 Embedding 模型的情况
  const perKbResults = await Promise.all(
    activeKbIds.map(async (kbId) => {
      try {
        const hits = await wkHybridSearch(kbId, {
          queryText,
          matchCount,
          vectorThreshold: params.vectorThreshold ?? 0.2,
          keywordThreshold: params.keywordThreshold ?? 0.2,
          disableVectorMatch: params.disableVectorMatch,
          disableKeywordsMatch: params.disableKeywordsMatch,
          knowledgeIds: params.knowledgeIds,
          tagIds: params.tagIds,
          rerankModelId,
        });
        return hits.map((h) => ({
          ...h,
          knowledge_base_id: h.knowledge_base_id || kbId,
          knowledge_base_name: kbNameMap.get(h.knowledge_base_id || kbId) || '',
        }));
      } catch (err) {
        // 如果纯向量报错（如未配向量或库为空），自动回退纯关键词检索重试一次
        if (!params.disableVectorMatch) {
          try {
            const fallbackHits = await wkHybridSearch(kbId, {
              queryText,
              matchCount,
              keywordThreshold: params.keywordThreshold ?? 0.1,
              disableVectorMatch: true,
              disableKeywordsMatch: false,
              knowledgeIds: params.knowledgeIds,
              tagIds: params.tagIds,
            });
            return fallbackHits.map((h) => ({
              ...h,
              knowledge_base_id: h.knowledge_base_id || kbId,
              knowledge_base_name: kbNameMap.get(h.knowledge_base_id || kbId) || '',
            }));
          } catch {}
        }
        console.warn(`[WeKnora] 检索知识库 ${kbId} 失败:`, err);
        return [];
      }
    })
  );

  const merged = perKbResults.flat();
  const dedup = new Map<string, WeKnoraSearchResult & { knowledge_base_name?: string }>();
  for (const item of merged) {
    const key = item.id || `${item.knowledge_id}:${item.chunk_index}`;
    const existing = dedup.get(key);
    if (!existing || item.score > existing.score) {
      dedup.set(key, item);
    }
  }

  return Array.from(dedup.values())
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, matchCount);
}

/**
 * 轻量应用内问答：基于 WeKnora 混合检索命中的片段，调用极简待办现有 Chat LLM 生成带 [1][2] 原文引用的回答。
 */
export async function answerQuestionWithSources(params: {
  question: string;
  kbIds: string[];
  matchCount?: number;
  tagIds?: string[];
}): Promise<{
  answer: string;
  sources: Array<WeKnoraSearchResult & { knowledge_base_name?: string; refIndex: number }>;
}> {
  const hits = await searchKnowledgeBases({
    query: params.question,
    kbIds: params.kbIds,
    matchCount: params.matchCount ?? 6,
    tagIds: params.tagIds,
  });

  const indexedSources = hits.map((h, i) => ({ ...h, refIndex: i + 1 }));

  if (indexedSources.length === 0) {
    return {
      answer: '没有找到相关资料，可以换个说法再试，或确认文档已处理完成。',
      sources: [],
    };
  }

  const { apiBase, apiKey, model } = await loadLlmSettings();

  const contextBlock = indexedSources
    .map(
      (s) =>
        `[${s.refIndex}] 来源文档：《${s.knowledge_title || s.knowledge_filename || s.knowledge_id}》（知识库：${s.knowledge_base_name || '未知'}，片段 #${s.chunk_index}）\n${s.content}`
    )
    .join('\n\n---\n\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        messages: [
          {
            role: 'system',
            content:
              '你是 NewMind 的本地知识库助手。请严格基于下方提供的检索片段回答用户问题，使用清晰简洁的中文 Markdown 格式，并在每个关键结论后用方括号标注对应引用编号（如 [1]、[2]）。如果检索片段中缺乏充分依据，请明确说明，绝不编造不存在的内容。',
          },
          {
            role: 'user',
            content: `参考资料片段：\n\n${contextBlock}\n\n用户问题：${params.question}`,
          },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[kb/ask] LLM error (${res.status}):`, errText.slice(0, 300));
      if (res.status === 401 || res.status === 403) {
        throw new Error('API 密钥无效或已过期，请在「设置 → AI 模型」中检查');
      }
      if (res.status === 429) {
        throw new Error('AI 请求过于频繁或额度不足，请稍后重试');
      }
      throw new Error('AI 回答生成失败，请检查网络或模型设置后重试');
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    };
    const rawContent = data?.choices?.[0]?.message?.content;
    const answer =
      typeof rawContent === 'string'
        ? rawContent.trim()
        : Array.isArray(rawContent)
        ? rawContent
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .join('\n')
            .trim()
        : '';

    return {
      answer: answer || '模型未返回有效回答。',
      sources: indexedSources,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── Auto Wiki & Knowledge Graph ───────────────────────────────────────────

export async function enableWikiForKnowledgeBase(
  kbId: string,
  options?: { rebuildExisting?: boolean }
): Promise<{
  kb: EnrichedKnowledgeBase;
  rebuildTriggered: boolean;
  rebuildWarning?: string;
}> {
  const synced = await syncModelsToWeKnora();
  if (!synced.chatModelId) {
    throw new Error(
      '开启自动 Wiki 需要先在「设置 → AI 模型」中配置 AI 对话模型。'
    );
  }

  const updated = await wkPatchKnowledgeBase(kbId, {
    summary_model_id: synced.chatModelId,
    indexing_strategy: { wiki_enabled: true },
    wiki_config: {
      auto_generate: true,
      synthesis_model_id: synced.chatModelId,
    },
  });

  let rebuildTriggered = false;
  let rebuildWarning: string | undefined;

  if (options?.rebuildExisting !== false) {
    try {
      await wkRebuildKnowledgeBaseIndex(kbId);
      rebuildTriggered = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      // 空知识库没有文档时忽略，后续上传文档会自动生成 Wiki
      if (!msg.toLowerCase().includes('no documents')) {
        rebuildWarning = msg || '整理现有文档失败，请稍后重试';
      }
    }
  }

  const perm = await getKbPermission(kbId);
  bumpDomainVersion('kb');
  return {
    kb: {
      ...updated,
      mcp_access: perm.mcpAccess,
      kb_role: perm.kbRole,
      is_hidden_in_ui: Boolean(perm.isHiddenInUi || perm.kbRole !== 'user'),
    },
    rebuildTriggered,
    rebuildWarning,
  };
}

export async function disableWikiForKnowledgeBase(kbId: string): Promise<EnrichedKnowledgeBase> {
  const updated = await wkPatchKnowledgeBase(kbId, {
    indexing_strategy: { wiki_enabled: false },
  });
  const perm = await getKbPermission(kbId);
  bumpDomainVersion('kb');
  return {
    ...updated,
    mcp_access: perm.mcpAccess,
    kb_role: perm.kbRole,
    is_hidden_in_ui: Boolean(perm.isHiddenInUi || perm.kbRole !== 'user'),
  };
}

export async function updateWikiConfigForKnowledgeBase(
  kbId: string,
  options: { extractionGranularity?: string; autoGenerate?: boolean }
): Promise<EnrichedKnowledgeBase> {
  const synced = await syncModelsToWeKnora();
  const updated = await wkPatchKnowledgeBase(kbId, {
    summary_model_id: synced.chatModelId || undefined,
    indexing_strategy: { wiki_enabled: true },
    wiki_config: {
      auto_generate: options.autoGenerate ?? true,
      synthesis_model_id: synced.chatModelId || undefined,
      extraction_granularity: options.extractionGranularity,
    },
  });
  const perm = await getKbPermission(kbId);
  bumpDomainVersion('kb');
  return {
    ...updated,
    mcp_access: perm.mcpAccess,
    kb_role: perm.kbRole,
    is_hidden_in_ui: Boolean(perm.isHiddenInUi || perm.kbRole !== 'user'),
  };
}

export async function triggerWikiCompileForKnowledgeBase(kbId: string): Promise<void> {
  const synced = await syncModelsToWeKnora();
  if (!synced.chatModelId) {
    throw new Error('整理 Wiki 需要先在「设置 → AI 模型」中配置 AI 对话模型');
  }
  await wkPatchKnowledgeBase(kbId, {
    summary_model_id: synced.chatModelId,
    indexing_strategy: { wiki_enabled: true },
    wiki_config: {
      auto_generate: true,
      synthesis_model_id: synced.chatModelId,
    },
  });
  bumpDomainVersion('kb');
  await wkRebuildKnowledgeBaseIndex(kbId);
}

export async function getWikiStatsForKb(kbId: string): Promise<WeKnoraWikiStats> {
  return wkGetWikiStats(kbId);
}

export async function listWikiPagesForKb(
  kbId: string,
  params?: { page?: number; pageSize?: number; pageType?: string; query?: string }
): Promise<{ pages: WeKnoraWikiPage[]; total: number; page: number; pageSize: number }> {
  return wkListWikiPages(kbId, params);
}

export async function getWikiPageDetail(kbId: string, slug: string): Promise<WeKnoraWikiPage> {
  return wkGetWikiPage(kbId, slug);
}

export async function createWikiPageForKb(
  kbId: string,
  payload: {
    slug: string;
    title: string;
    page_type?: string;
    content: string;
    summary?: string;
    aliases?: string[];
  }
): Promise<WeKnoraWikiPage> {
  return wkCreateWikiPage(kbId, payload);
}

export async function updateWikiPageForKb(
  kbId: string,
  slug: string,
  payload: { title?: string; content?: string; summary?: string; aliases?: string[] }
): Promise<WeKnoraWikiPage> {
  return wkUpdateWikiPage(kbId, slug, payload);
}

export async function deleteWikiPageForKb(kbId: string, slug: string): Promise<void> {
  return wkDeleteWikiPage(kbId, slug);
}

export async function listWikiPageRevisions(
  kbId: string,
  slug: string,
  limit = 30
): Promise<{ revisions: WeKnoraWikiPageRevision[]; total: number; currentVersion: number }> {
  return wkListWikiRevisions(kbId, slug, limit);
}

export async function getWikiPageRevision(
  kbId: string,
  slug: string,
  version: number
): Promise<WeKnoraWikiPageRevision> {
  return wkGetWikiRevision(kbId, slug, version);
}

export async function revertWikiPageVersion(
  kbId: string,
  slug: string,
  version: number
): Promise<WeKnoraWikiPage> {
  return wkRevertWikiPage(kbId, slug, version);
}

export async function getWikiGraphForKb(
  kbId: string,
  params?: {
    mode?: 'overview' | 'ego';
    center?: string;
    depth?: number;
    types?: string[];
    limit?: number;
  }
): Promise<WeKnoraWikiGraphData> {
  return wkGetWikiGraph(kbId, params);
}

export async function searchWikiPagesForKb(
  kbId: string,
  query: string,
  limit = 20
): Promise<WeKnoraWikiPage[]> {
  return wkSearchWikiPages(kbId, query, limit);
}

export async function rebuildWikiLinksForKb(kbId: string): Promise<void> {
  return wkRebuildWikiLinks(kbId);
}
