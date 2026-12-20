import { getDb } from '@/lib/db';
import type {
  KbCloudParserProvider,
  KbDocumentOrigin,
  KbEngineMode,
  KbMcpAccess,
  KbModelSource,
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

function normalizeCloudParser(v: unknown): KbCloudParserProvider {
  if (v === 'mineru_cloud' || v === 'weknora_cloud') return v;
  return 'none';
}

export async function getKbSettings(): Promise<KbSettings> {
  const db = await getDb();
  const row = (await db.get('SELECT * FROM kb_settings WHERE id = 1')) as
    | Record<string, unknown>
    | undefined;

  return {
    engineMode: normalizeEngineMode(row?.engine_mode),
    externalBaseUrl: String(row?.external_base_url ?? '').trim().replace(/\/+$/, ''),
    externalApiKey: String(row?.external_api_key ?? '').trim(),
    embeddingSource: normalizeModelSource(row?.embedding_source),
    embeddingApiBase: String(row?.embedding_api_base ?? '').trim().replace(/\/+$/, ''),
    embeddingApiKey: String(row?.embedding_api_key ?? '').trim(),
    embeddingModel: String(row?.embedding_model ?? '').trim(),
    embeddingDimensions: Number(row?.embedding_dimensions) > 0 ? Number(row?.embedding_dimensions) : 1536,
    rerankEnabled: Boolean(row?.rerank_enabled),
    rerankSource: normalizeModelSource(row?.rerank_source),
    rerankApiBase: String(row?.rerank_api_base ?? '').trim().replace(/\/+$/, ''),
    rerankApiKey: String(row?.rerank_api_key ?? '').trim(),
    rerankModel: String(row?.rerank_model ?? '').trim(),
    vlmEnabled: Boolean(row?.vlm_enabled),
    vlmApiBase: String(row?.vlm_api_base ?? '').trim().replace(/\/+$/, ''),
    vlmApiKey: String(row?.vlm_api_key ?? '').trim(),
    vlmModel: String(row?.vlm_model ?? '').trim(),
    cloudParserProvider: normalizeCloudParser(row?.cloud_parser_provider),
    cloudParserApiKey: String(row?.cloud_parser_api_key ?? '').trim(),
    ollamaBaseUrl: String(row?.ollama_base_url || 'http://127.0.0.1:11434').trim().replace(/\/+$/, ''),
    notesKbId: String(row?.notes_kb_id ?? '').trim(),
    notesAutoSync: Boolean(row?.notes_auto_sync),
    weknoraEmbeddingModelId: String(row?.weknora_embedding_model_id ?? '').trim(),
    weknoraChatModelId: String(row?.weknora_chat_model_id ?? '').trim(),
    weknoraRerankModelId: String(row?.weknora_rerank_model_id ?? '').trim(),
    weknoraVlmModelId: String(row?.weknora_vlm_model_id ?? '').trim(),
  };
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
    cloudParserProvider:
      patch.cloudParserProvider !== undefined
        ? normalizeCloudParser(patch.cloudParserProvider)
        : current.cloudParserProvider,
    cloudParserApiKey:
      patch.cloudParserApiKey !== undefined
        ? patch.cloudParserApiKey.trim()
        : current.cloudParserApiKey,
    ollamaBaseUrl:
      patch.ollamaBaseUrl !== undefined
        ? (patch.ollamaBaseUrl.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '')
        : current.ollamaBaseUrl,
    notesKbId: patch.notesKbId !== undefined ? patch.notesKbId.trim() : current.notesKbId,
    notesAutoSync:
      patch.notesAutoSync !== undefined ? Boolean(patch.notesAutoSync) : current.notesAutoSync,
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
      cloud_parser_provider, cloud_parser_api_key, ollama_base_url,
      notes_kb_id, notes_auto_sync,
      weknora_embedding_model_id, weknora_chat_model_id, weknora_rerank_model_id, weknora_vlm_model_id,
      updated_at
    ) VALUES (
      1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')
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
      cloud_parser_provider = excluded.cloud_parser_provider,
      cloud_parser_api_key = excluded.cloud_parser_api_key,
      ollama_base_url = excluded.ollama_base_url,
      notes_kb_id = excluded.notes_kb_id,
      notes_auto_sync = excluded.notes_auto_sync,
      weknora_embedding_model_id = excluded.weknora_embedding_model_id,
      weknora_chat_model_id = excluded.weknora_chat_model_id,
      weknora_rerank_model_id = excluded.weknora_rerank_model_id,
      weknora_vlm_model_id = excluded.weknora_vlm_model_id,
      updated_at = datetime('now')`,
    [
      next.engineMode,
      next.externalBaseUrl,
      next.externalApiKey,
      next.embeddingSource,
      next.embeddingApiBase,
      next.embeddingApiKey,
      next.embeddingModel,
      next.embeddingDimensions,
      next.rerankEnabled ? 1 : 0,
      next.rerankSource,
      next.rerankApiBase,
      next.rerankApiKey,
      next.rerankModel,
      next.vlmEnabled ? 1 : 0,
      next.vlmApiBase,
      next.vlmApiKey,
      next.vlmModel,
      next.cloudParserProvider,
      next.cloudParserApiKey,
      next.ollamaBaseUrl,
      next.notesKbId,
      next.notesAutoSync ? 1 : 0,
      next.weknoraEmbeddingModelId,
      next.weknoraChatModelId,
      next.weknoraRerankModelId,
      next.weknoraVlmModelId,
    ]
  );

  return next;
}

export async function getAllKbPermissions(): Promise<
  Map<string, { mcpAccess: KbMcpAccess; isNotesKb: boolean; sortOrder: number }>
> {
  const db = await getDb();
  const rows = (await db.all(
    'SELECT kb_id, mcp_access, is_notes_kb, sort_order FROM kb_permissions'
  )) as Array<{
    kb_id: string;
    mcp_access: string;
    is_notes_kb: number | boolean;
    sort_order?: number;
  }>;

  const map = new Map<string, { mcpAccess: KbMcpAccess; isNotesKb: boolean; sortOrder: number }>();
  for (const r of rows) {
    map.set(r.kb_id, {
      mcpAccess: normalizeMcpAccess(r.mcp_access),
      isNotesKb: Boolean(r.is_notes_kb),
      sortOrder: Number(r.sort_order ?? 0),
    });
  }
  return map;
}

export async function reorderKnowledgeBasePermissions(orderedIds: string[]): Promise<void> {
  const db = await getDb();
  const seen = new Set<string>();
  let order = 1;
  for (const rawId of orderedIds) {
    const kbId = String(rawId || '').trim();
    if (!kbId || seen.has(kbId)) continue;
    seen.add(kbId);
    await db.run(
      `INSERT INTO kb_permissions (kb_id, mcp_access, is_notes_kb, sort_order, updated_at)
       VALUES (?, 'readonly', 0, ?, datetime('now'))
       ON CONFLICT(kb_id) DO UPDATE SET
         sort_order = excluded.sort_order,
         updated_at = datetime('now')`,
      [kbId, order]
    );
    order += 1;
  }
}

export async function getKbPermission(
  kbId: string
): Promise<{ mcpAccess: KbMcpAccess; isNotesKb: boolean }> {
  const db = await getDb();
  const row = (await db.get('SELECT mcp_access, is_notes_kb FROM kb_permissions WHERE kb_id = ?', [
    kbId,
  ])) as { mcp_access: string; is_notes_kb: number | boolean } | undefined;
  return {
    mcpAccess: row ? normalizeMcpAccess(row.mcp_access) : 'readonly',
    isNotesKb: Boolean(row?.is_notes_kb),
  };
}

export async function setKbPermission(
  kbId: string,
  mcpAccess: KbMcpAccess,
  isNotesKb?: boolean
): Promise<void> {
  const db = await getDb();
  const existing = await getKbPermission(kbId);
  const nextIsNotes = isNotesKb !== undefined ? isNotesKb : existing.isNotesKb;
  await db.run(
    `INSERT INTO kb_permissions (kb_id, mcp_access, is_notes_kb, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(kb_id) DO UPDATE SET
       mcp_access = excluded.mcp_access,
       is_notes_kb = excluded.is_notes_kb,
       updated_at = datetime('now')`,
    [kbId, normalizeMcpAccess(mcpAccess), nextIsNotes ? 1 : 0]
  );
}

export async function deleteKbPermission(kbId: string): Promise<void> {
  const db = await getDb();
  await db.run('DELETE FROM kb_permissions WHERE kb_id = ?', [kbId]);
  await db.run('DELETE FROM kb_document_meta WHERE kb_id = ?', [kbId]);
  await db.run('DELETE FROM kb_note_sync WHERE kb_id = ?', [kbId]);
}

export async function recordDocumentMeta(params: {
  knowledgeId: string;
  kbId: string;
  sourceOrigin: KbDocumentOrigin;
  noteId?: string | null;
}): Promise<void> {
  const db = await getDb();
  await db.run(
    `INSERT INTO kb_document_meta (knowledge_id, kb_id, source_origin, note_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(knowledge_id) DO UPDATE SET
       kb_id = excluded.kb_id,
       source_origin = excluded.source_origin,
       note_id = COALESCE(excluded.note_id, kb_document_meta.note_id)`,
    [params.knowledgeId, params.kbId, params.sourceOrigin, params.noteId ?? null]
  );
}

export async function getDocumentMetaMap(
  kbId?: string
): Promise<Map<string, { sourceOrigin: KbDocumentOrigin; noteId: string | null }>> {
  const db = await getDb();
  const rows = (kbId
    ? await db.all(
        'SELECT knowledge_id, source_origin, note_id FROM kb_document_meta WHERE kb_id = ?',
        [kbId]
      )
    : await db.all('SELECT knowledge_id, source_origin, note_id FROM kb_document_meta')) as Array<{
    knowledge_id: string;
    source_origin: string;
    note_id: string | null;
  }>;

  const map = new Map<string, { sourceOrigin: KbDocumentOrigin; noteId: string | null }>();
  for (const r of rows) {
    const origin: KbDocumentOrigin =
      r.source_origin === 'mcp' || r.source_origin === 'note_sync' ? r.source_origin : 'ui';
    map.set(r.knowledge_id, { sourceOrigin: origin, noteId: r.note_id ?? null });
  }
  return map;
}

export async function deleteDocumentMeta(knowledgeId: string): Promise<void> {
  const db = await getDb();
  await db.run('DELETE FROM kb_document_meta WHERE knowledge_id = ?', [knowledgeId]);
  await db.run('DELETE FROM kb_note_sync WHERE weknora_knowledge_id = ?', [knowledgeId]);
}

export async function updateDocumentMetaKb(
  knowledgeIds: string[],
  targetKbId: string
): Promise<void> {
  if (knowledgeIds.length === 0) return;
  const db = await getDb();
  const placeholders = knowledgeIds.map(() => '?').join(', ');
  await db.run(
    `UPDATE kb_document_meta SET kb_id = ? WHERE knowledge_id IN (${placeholders})`,
    [targetKbId, ...knowledgeIds]
  );
}
