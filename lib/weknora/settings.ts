import { getDb } from '@/lib/db';
import { bumpDomainVersion, getOrComputeCached } from '@/lib/cache';
import { decryptSecret, encryptSecret } from '@/lib/crypto-vault';
import type {
  KbDocumentOrigin,
  KbEngineMode,
  KbMcpAccess,
  KbModelSource,
  KbRole,
  KbSettings,
} from '@/lib/weknora/types';

function normalizeEngineMode(v: unknown): KbEngineMode {
  return v === 'external' ? 'external' : 'embedded';
}

function normalizeModelSource(v: unknown): KbModelSource {
  return v === 'local' ? 'local' : 'remote';
}

export function normalizeMcpAccess(v: unknown): KbMcpAccess {
  if (v === 'private' || v === 'readwrite') return v;
  return 'readonly';
}

export function normalizeKbRole(v: unknown): KbRole {
  if (v === 'system_notes' || v === 'system_sessions') {
    return v;
  }
  return 'user';
}

export async function getKbSettings(): Promise<KbSettings> {
  return getOrComputeCached({
    key: 'kb:settings',
    ttlMs: 60_000,
    domains: ['kb_settings'],
    loader: async () => {
      const db = await getDb();
      const row = (await db.get('SELECT * FROM kb_settings WHERE id = 1')) as
        | Record<string, unknown>
        | undefined;

      return {
        engineMode: normalizeEngineMode(row?.engine_mode),
        externalBaseUrl: String(row?.external_base_url ?? '').trim().replace(/\/+$/, ''),
        externalApiKey: decryptSecret(String(row?.external_api_key ?? '')),
        embeddingSource: normalizeModelSource(row?.embedding_source),
        embeddingApiBase: String(row?.embedding_api_base ?? '').trim().replace(/\/+$/, ''),
        embeddingApiKey: decryptSecret(String(row?.embedding_api_key ?? '')),
        embeddingModel: String(row?.embedding_model ?? '').trim(),
        embeddingDimensions: Number(row?.embedding_dimensions) > 0 ? Number(row?.embedding_dimensions) : 1536,
        rerankEnabled: Boolean(row?.rerank_enabled),
        rerankSource: normalizeModelSource(row?.rerank_source),
        rerankApiBase: String(row?.rerank_api_base ?? '').trim().replace(/\/+$/, ''),
        rerankApiKey: decryptSecret(String(row?.rerank_api_key ?? '')),
        rerankModel: String(row?.rerank_model ?? '').trim(),
        vlmEnabled: Boolean(row?.vlm_enabled),
        vlmApiBase: String(row?.vlm_api_base ?? '').trim().replace(/\/+$/, ''),
        vlmApiKey: decryptSecret(String(row?.vlm_api_key ?? '')),
        vlmModel: String(row?.vlm_model ?? '').trim(),
        ollamaBaseUrl: String(row?.ollama_base_url || 'http://127.0.0.1:11434').trim().replace(/\/+$/, ''),
        sysNotesKbId: String(row?.sys_notes_kb_id ?? '').trim(),
        sysSessionsKbId: String(row?.sys_sessions_kb_id ?? '').trim(),
        weknoraEmbeddingModelId: String(row?.weknora_embedding_model_id ?? '').trim(),
        weknoraChatModelId: String(row?.weknora_chat_model_id ?? '').trim(),
        weknoraRerankModelId: String(row?.weknora_rerank_model_id ?? '').trim(),
        weknoraVlmModelId: String(row?.weknora_vlm_model_id ?? '').trim(),
      };
    },
  });
}

export async function updateKbSettings(patch: Partial<KbSettings>): Promise<KbSettings> {
  const current = await getKbSettings();
  const next: KbSettings = {
    engineMode: patch.engineMode !== undefined ? normalizeEngineMode(patch.engineMode) : current.engineMode,
    externalBaseUrl:
      patch.externalBaseUrl !== undefined
        ? patch.externalBaseUrl.trim().replace(/\/+$/, '')
        : current.externalBaseUrl,
    externalApiKey:
      patch.externalApiKey !== undefined ? patch.externalApiKey.trim() : current.externalApiKey,
    embeddingSource:
      patch.embeddingSource !== undefined
        ? normalizeModelSource(patch.embeddingSource)
        : current.embeddingSource,
    embeddingApiBase:
      patch.embeddingApiBase !== undefined
        ? patch.embeddingApiBase.trim().replace(/\/+$/, '')
        : current.embeddingApiBase,
    embeddingApiKey:
      patch.embeddingApiKey !== undefined ? patch.embeddingApiKey.trim() : current.embeddingApiKey,
    embeddingModel:
      patch.embeddingModel !== undefined ? patch.embeddingModel.trim() : current.embeddingModel,
    embeddingDimensions:
      patch.embeddingDimensions !== undefined && Number(patch.embeddingDimensions) > 0
        ? Math.floor(Number(patch.embeddingDimensions))
        : current.embeddingDimensions,
    rerankEnabled:
      patch.rerankEnabled !== undefined ? Boolean(patch.rerankEnabled) : current.rerankEnabled,
    rerankSource:
      patch.rerankSource !== undefined
        ? normalizeModelSource(patch.rerankSource)
        : current.rerankSource,
    rerankApiBase:
      patch.rerankApiBase !== undefined
        ? patch.rerankApiBase.trim().replace(/\/+$/, '')
        : current.rerankApiBase,
    rerankApiKey:
      patch.rerankApiKey !== undefined ? patch.rerankApiKey.trim() : current.rerankApiKey,
    rerankModel: patch.rerankModel !== undefined ? patch.rerankModel.trim() : current.rerankModel,
    vlmEnabled: patch.vlmEnabled !== undefined ? Boolean(patch.vlmEnabled) : current.vlmEnabled,
    vlmApiBase:
      patch.vlmApiBase !== undefined ? patch.vlmApiBase.trim().replace(/\/+$/, '') : current.vlmApiBase,
    vlmApiKey: patch.vlmApiKey !== undefined ? patch.vlmApiKey.trim() : current.vlmApiKey,
    vlmModel: patch.vlmModel !== undefined ? patch.vlmModel.trim() : current.vlmModel,
    ollamaBaseUrl:
      patch.ollamaBaseUrl !== undefined
        ? (patch.ollamaBaseUrl.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '')
        : current.ollamaBaseUrl,
    sysNotesKbId:
      patch.sysNotesKbId !== undefined ? patch.sysNotesKbId.trim() : current.sysNotesKbId,
    sysSessionsKbId:
      patch.sysSessionsKbId !== undefined ? patch.sysSessionsKbId.trim() : current.sysSessionsKbId,
    weknoraEmbeddingModelId:
      patch.weknoraEmbeddingModelId !== undefined
        ? patch.weknoraEmbeddingModelId.trim()
        : current.weknoraEmbeddingModelId,
    weknoraChatModelId:
      patch.weknoraChatModelId !== undefined
        ? patch.weknoraChatModelId.trim()
        : current.weknoraChatModelId,
    weknoraRerankModelId:
      patch.weknoraRerankModelId !== undefined
        ? patch.weknoraRerankModelId.trim()
        : current.weknoraRerankModelId,
    weknoraVlmModelId:
      patch.weknoraVlmModelId !== undefined
        ? patch.weknoraVlmModelId.trim()
        : current.weknoraVlmModelId,
  };

  const db = await getDb();
  await db.run(
    `INSERT INTO kb_settings (
      id, engine_mode, external_base_url, external_api_key,
      embedding_source, embedding_api_base, embedding_api_key, embedding_model, embedding_dimensions,
      rerank_enabled, rerank_source, rerank_api_base, rerank_api_key, rerank_model,
      vlm_enabled, vlm_api_base, vlm_api_key, vlm_model,
      ollama_base_url, sys_notes_kb_id, sys_sessions_kb_id,
      weknora_embedding_model_id, weknora_chat_model_id, weknora_rerank_model_id, weknora_vlm_model_id,
      updated_at
    ) VALUES (
      1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')
    )
    ON CONFLICT(id) DO UPDATE SET
      engine_mode = excluded.engine_mode,
      external_base_url = excluded.external_base_url,
      external_api_key = excluded.external_api_key,
      embedding_source = excluded.embedding_source,
      embedding_api_base = excluded.embedding_api_base,
      embedding_api_key = excluded.embedding_api_key,
      embedding_model = excluded.embedding_model,
      embedding_dimensions = excluded.embedding_dimensions,
      rerank_enabled = excluded.rerank_enabled,
      rerank_source = excluded.rerank_source,
      rerank_api_base = excluded.rerank_api_base,
      rerank_api_key = excluded.rerank_api_key,
      rerank_model = excluded.rerank_model,
      vlm_enabled = excluded.vlm_enabled,
      vlm_api_base = excluded.vlm_api_base,
      vlm_api_key = excluded.vlm_api_key,
      vlm_model = excluded.vlm_model,
      ollama_base_url = excluded.ollama_base_url,
      sys_notes_kb_id = excluded.sys_notes_kb_id,
      sys_sessions_kb_id = excluded.sys_sessions_kb_id,
      weknora_embedding_model_id = excluded.weknora_embedding_model_id,
      weknora_chat_model_id = excluded.weknora_chat_model_id,
      weknora_rerank_model_id = excluded.weknora_rerank_model_id,
      weknora_vlm_model_id = excluded.weknora_vlm_model_id,
      updated_at = datetime('now')`,
    [
      next.engineMode,
      next.externalBaseUrl,
      encryptSecret(next.externalApiKey),
      next.embeddingSource,
      next.embeddingApiBase,
      encryptSecret(next.embeddingApiKey),
      next.embeddingModel,
      next.embeddingDimensions,
      next.rerankEnabled ? 1 : 0,
      next.rerankSource,
      next.rerankApiBase,
      encryptSecret(next.rerankApiKey),
      next.rerankModel,
      next.vlmEnabled ? 1 : 0,
      next.vlmApiBase,
      encryptSecret(next.vlmApiKey),
      next.vlmModel,
      next.ollamaBaseUrl,
      next.sysNotesKbId,
      next.sysSessionsKbId,
      next.weknoraEmbeddingModelId,
      next.weknoraChatModelId,
      next.weknoraRerankModelId,
      next.weknoraVlmModelId,
    ]
  );

  bumpDomainVersion('kb_settings', 'kb');
  return next;
}

export type KbPermissionInfo = {
  mcpAccess: KbMcpAccess;
  kbRole: KbRole;
  isHiddenInUi: boolean;
  sortOrder: number;
};

export async function getAllKbPermissions(): Promise<Map<string, KbPermissionInfo>> {
  const db = await getDb();
  const rows = (await db.all(
    'SELECT kb_id, mcp_access, kb_role, is_hidden_in_ui, sort_order FROM kb_permissions'
  )) as Array<{
    kb_id: string;
    mcp_access: string;
    kb_role?: string;
    is_hidden_in_ui?: number | boolean;
    sort_order?: number;
  }>;

  const map = new Map<string, KbPermissionInfo>();
  for (const r of rows) {
    map.set(r.kb_id, {
      mcpAccess: normalizeMcpAccess(r.mcp_access),
      kbRole: normalizeKbRole(r.kb_role),
      isHiddenInUi: Boolean(r.is_hidden_in_ui),
      sortOrder: Number(r.sort_order ?? 0),
    });
  }
  return map;
}

export async function reorderKnowledgeBasePermissions(orderedIds: string[]): Promise<void> {
  const db = await getDb();
  const seen = new Set<string>();
  let order = 1;
  await db.transaction(async (tx) => {
    for (const rawId of orderedIds) {
      const kbId = String(rawId || '').trim();
      if (!kbId || seen.has(kbId)) continue;
      seen.add(kbId);
      await tx.run(
        `INSERT INTO kb_permissions (kb_id, mcp_access, kb_role, is_hidden_in_ui, sort_order, updated_at)
         VALUES (?, 'readonly', 'user', 0, ?, datetime('now'))
         ON CONFLICT(kb_id) DO UPDATE SET
           sort_order = excluded.sort_order,
           updated_at = datetime('now')`,
        [kbId, order]
      );
      order += 1;
    }
  });
  bumpDomainVersion('kb', 'kb_settings');
}

export async function getKbPermission(kbId: string): Promise<KbPermissionInfo> {
  const db = await getDb();
  const row = (await db.get(
    'SELECT mcp_access, kb_role, is_hidden_in_ui, sort_order FROM kb_permissions WHERE kb_id = ?',
    [kbId]
  )) as
    | {
        mcp_access: string;
        kb_role?: string;
        is_hidden_in_ui?: number | boolean;
        sort_order?: number;
      }
    | undefined;
  return {
    mcpAccess: row ? normalizeMcpAccess(row.mcp_access) : 'readonly',
    kbRole: normalizeKbRole(row?.kb_role),
    isHiddenInUi: Boolean(row?.is_hidden_in_ui),
    sortOrder: Number(row?.sort_order ?? 0),
  };
}

export async function setKbPermission(
  kbId: string,
  mcpAccess: KbMcpAccess,
  options?: { kbRole?: KbRole; isHiddenInUi?: boolean }
): Promise<void> {
  const db = await getDb();
  const existing = await getKbPermission(kbId);
  const nextRole = options?.kbRole !== undefined ? normalizeKbRole(options.kbRole) : existing.kbRole;
  const nextHidden =
    options?.isHiddenInUi !== undefined ? options.isHiddenInUi : existing.isHiddenInUi;
  await db.run(
    `INSERT INTO kb_permissions (kb_id, mcp_access, kb_role, is_hidden_in_ui, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(kb_id) DO UPDATE SET
       mcp_access = excluded.mcp_access,
       kb_role = excluded.kb_role,
       is_hidden_in_ui = excluded.is_hidden_in_ui,
       updated_at = datetime('now')`,
    [kbId, normalizeMcpAccess(mcpAccess), nextRole, nextHidden ? 1 : 0]
  );
  bumpDomainVersion('kb');
}

export async function deleteKbPermission(kbId: string): Promise<void> {
  const db = await getDb();
  await db.run('DELETE FROM kb_permissions WHERE kb_id = ?', [kbId]);
  await db.run('DELETE FROM kb_document_meta WHERE kb_id = ?', [kbId]);
  bumpDomainVersion('kb');
}

export async function recordDocumentMeta(params: {
  knowledgeId: string;
  kbId: string;
  sourceOrigin: KbDocumentOrigin;
  title?: string;
  fileType?: string;
  contentHash?: string;
}): Promise<void> {
  const db = await getDb();
  await db.run(
    `INSERT INTO kb_document_meta (knowledge_id, kb_id, source_origin, title, file_type, content_hash, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(knowledge_id) DO UPDATE SET
       kb_id = excluded.kb_id,
       source_origin = excluded.source_origin,
       title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE kb_document_meta.title END,
       file_type = CASE WHEN excluded.file_type <> '' THEN excluded.file_type ELSE kb_document_meta.file_type END,
       content_hash = CASE WHEN excluded.content_hash <> '' THEN excluded.content_hash ELSE kb_document_meta.content_hash END,
       updated_at = datetime('now')`,
    [
      params.knowledgeId,
      params.kbId,
      params.sourceOrigin,
      (params.title || '').trim(),
      (params.fileType || '').trim(),
      (params.contentHash || '').trim(),
    ]
  );
  bumpDomainVersion('kb');
}

export async function getDocumentMetaMap(
  kbId?: string
): Promise<Map<string, { sourceOrigin: KbDocumentOrigin; title: string; fileType: string }>> {
  const db = await getDb();
  const rows = (kbId
    ? await db.all(
        'SELECT knowledge_id, source_origin, title, file_type FROM kb_document_meta WHERE kb_id = ?',
        [kbId]
      )
    : await db.all('SELECT knowledge_id, source_origin, title, file_type FROM kb_document_meta')) as Array<{
    knowledge_id: string;
    source_origin: string;
    title?: string;
    file_type?: string;
  }>;

  const map = new Map<string, { sourceOrigin: KbDocumentOrigin; title: string; fileType: string }>();
  for (const r of rows) {
    const origin: KbDocumentOrigin = r.source_origin === 'mcp' ? 'mcp' : 'ui';
    map.set(r.knowledge_id, {
      sourceOrigin: origin,
      title: String(r.title || ''),
      fileType: String(r.file_type || ''),
    });
  }
  return map;
}

export async function deleteDocumentMeta(knowledgeId: string): Promise<void> {
  const db = await getDb();
  await db.run('DELETE FROM kb_document_meta WHERE knowledge_id = ?', [knowledgeId]);
  bumpDomainVersion('kb');
}

export async function updateDocumentMetaKb(
  knowledgeIds: string[],
  targetKbId: string
): Promise<void> {
  if (knowledgeIds.length === 0) return;
  const db = await getDb();
  const placeholders = knowledgeIds.map(() => '?').join(', ');
  await db.run(
    `UPDATE kb_document_meta SET kb_id = ?, updated_at = datetime('now') WHERE knowledge_id IN (${placeholders})`,
    [targetKbId, ...knowledgeIds]
  );
  bumpDomainVersion('kb');
}
