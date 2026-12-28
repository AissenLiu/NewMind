import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { getBrainSettings } from '@/lib/brain/settings';
import { isNotePrivate, isPathBlocked, redactForExternalLlm } from '@/lib/brain/privacy';
import { resolveModelForScene } from '@/lib/models/registry';
import {
  wkCreateKnowledgeBase,
  wkCreateManualKnowledge,
  wkDeleteKnowledge,
  wkGetKnowledgeBase,
  wkListKnowledgeBases,
  wkPatchKnowledgeBase,
  wkUpdateManualKnowledge,
} from '@/lib/weknora/client';
import { isEngineWarm, resolveWeKnoraRuntimeDir } from '@/lib/weknora/runtime';
import { getKbSettings, setKbPermission, updateKbSettings } from '@/lib/weknora/settings';
import { syncModelsToWeKnora } from '@/lib/weknora/service';
import type { KbRole } from '@/lib/weknora/types';

export type LakeEntityType = 'note' | 'session_summary';
export type LakeSyncOp = 'upsert' | 'soft_delete' | 'restore' | 'hard_delete';
export type SystemKbRole = Exclude<KbRole, 'user'>;

const SYSTEM_KB_SPECS: Record<
  SystemKbRole,
  {
    name: string;
    description: string;
    chunkSize: number;
    chunkOverlap: number;
    wikiEnabled?: boolean;
    settingsKey: 'sysNotesKbId' | 'sysSessionsKbId';
  }
> = {
  system_notes: {
    name: '__nm_sys_l5_notes__',
    description: 'NewMind 系统托管笔记索引库（可随时重建）',
    chunkSize: 640,
    chunkOverlap: 120,
    settingsKey: 'sysNotesKbId',
  },
  system_sessions: {
    name: '__nm_sys_l5_sessions__',
    description: 'NewMind 系统托管 AI 对话摘要索引库（可随时重建）',
    chunkSize: 900,
    chunkOverlap: 100,
    settingsKey: 'sysSessionsKbId',
  },
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

function entityToRole(entityType: LakeEntityType): SystemKbRole {
  return entityType === 'note' ? 'system_notes' : 'system_sessions';
}

const SYSTEM_KB_CACHE_TTL_MS = 5 * 60 * 1000;

const globalForLakeSync = globalThis as unknown as {
  __newmindSystemKbCache?: Partial<Record<SystemKbRole, { id: string; verifiedAt: number }>>;
  __newmindSystemKbLocks?: Partial<Record<SystemKbRole, Promise<string>>>;
  __newmindLakeBatchPromise?: Promise<{
    processed: number;
    skipped: number;
    failed: number;
    pausedReason?: string;
  }> | null;
  __newmindStaleRunningRecovered?: boolean;
};

function invalidateSystemKbCache(role?: SystemKbRole): void {
  if (!globalForLakeSync.__newmindSystemKbCache) return;
  if (role) {
    delete globalForLakeSync.__newmindSystemKbCache[role];
  } else {
    globalForLakeSync.__newmindSystemKbCache = {};
  }
}

/**
 * 幂等确保某个 UI 隐藏的 WeKnora L5 系统托管库已创建并打上隐藏角色标记。
 * 绝不暴露给 L3 资料知识库列表。内置 Single-Flight 锁与 5 分钟内存缓存，防止并发建重库或重复请求。
 */
export async function ensureSystemKb(role: SystemKbRole): Promise<string> {
  const cache = (globalForLakeSync.__newmindSystemKbCache ??= {});
  const cachedEntry = cache[role];
  if (cachedEntry && Date.now() - cachedEntry.verifiedAt < SYSTEM_KB_CACHE_TTL_MS) {
    return cachedEntry.id;
  }

  const locks = (globalForLakeSync.__newmindSystemKbLocks ??= {});
  if (locks[role]) {
    return locks[role]!;
  }

  const task = (async () => {
    const spec = SYSTEM_KB_SPECS[role];
    const kbSettings = await getKbSettings();
    const cachedId = kbSettings[spec.settingsKey];

    if (cachedId) {
      try {
        const existing = await wkGetKnowledgeBase(cachedId);
        if (existing?.id) {
          await setKbPermission(existing.id, 'readonly', {
            kbRole: role,
            isHiddenInUi: true,
          });
          cache[role] = { id: existing.id, verifiedAt: Date.now() };
          return existing.id;
        }
      } catch {
        // Cached KB missing in WeKnora, fall through to find/recreate
      }
    }

    const allKbs = await wkListKnowledgeBases();
    const matched = allKbs.find((kb) => kb.name === spec.name);
    if (matched?.id) {
      await setKbPermission(matched.id, 'readonly', {
        kbRole: role,
        isHiddenInUi: true,
      });
      await updateKbSettings({ [spec.settingsKey]: matched.id });
      cache[role] = { id: matched.id, verifiedAt: Date.now() };
      return matched.id;
    }

    const syncedModels = await syncModelsToWeKnora();
    if (!syncedModels.embeddingModelId) {
      throw new Error('尚未配置向量模型，暂无法初始化智能索引库');
    }

    const created = await wkCreateKnowledgeBase({
      name: spec.name,
      description: spec.description,
      type: 'document',
      embedding_model_id: syncedModels.embeddingModelId,
      summary_model_id: syncedModels.chatModelId || undefined,
      chunking_config: {
        chunk_size: spec.chunkSize,
        chunk_overlap: spec.chunkOverlap,
        separators: ['\n\n', '\n', '。', '！', '？', ';', ' '],
      },
    });

    if (spec.wikiEnabled) {
      await wkPatchKnowledgeBase(created.id, {
        indexing_strategy: {
          vector_enabled: true,
          keyword_enabled: true,
          wiki_enabled: true,
        },
        wiki_config: {
          auto_generate: true,
          synthesis_model_id: syncedModels.chatModelId || undefined,
        },
      }).catch(() => {});
    }

    await setKbPermission(created.id, 'readonly', {
      kbRole: role,
      isHiddenInUi: true,
    });
    await updateKbSettings({ [spec.settingsKey]: created.id });
    cache[role] = { id: created.id, verifiedAt: Date.now() };
    return created.id;
  })().finally(() => {
    delete locks[role];
  });

  locks[role] = task;
  return task;
}

/**
 * 将单条实体的同步意图写入 Transactional Outbox (`brain_sync_queue`)。
 * 写库极快且幂等，多次修改在防抖窗口内自动合并为最后一次变更。
 */
export async function enqueueLakeSync(input: {
  entityType: LakeEntityType;
  entityId: string;
  op: LakeSyncOp;
  priority?: number;
  debounceSec?: number;
  payloadHash?: string;
}): Promise<void> {
  if (!input.entityId) return;
  try {
    const db = await getDb();
    const now = new Date();
    const debounceUntil = new Date(now.getTime() + Math.max(0, input.debounceSec ?? 3) * 1000);
    const nowIso = now.toISOString();
    const debounceIso = debounceUntil.toISOString();
    const priority = input.priority ?? 2;

    await db.run(
      `INSERT INTO brain_sync_queue (
        id, entity_type, entity_id, op, priority, payload_hash,
        status, attempts, debounce_until, next_retry_at, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        op = excluded.op,
        priority = MIN(brain_sync_queue.priority, excluded.priority),
        payload_hash = CASE WHEN excluded.payload_hash != '' THEN excluded.payload_hash ELSE brain_sync_queue.payload_hash END,
        status = 'pending',
        attempts = 0,
        debounce_until = excluded.debounce_until,
        next_retry_at = NULL,
        last_error = NULL,
        updated_at = excluded.updated_at`,
      [
        randomUUID(),
        input.entityType,
        input.entityId,
        input.op,
        priority,
        input.payloadHash || '',
        debounceIso,
        nowIso,
        nowIso,
      ]
    );
  } catch (err) {
    console.error('[lake-sync] 入队 Outbox 失败:', err);
  }
}

interface SyncPayload {
  title: string;
  content: string;
  contentHash: string;
  shouldRemove: boolean;
}

async function buildEntityPayload(
  entityType: LakeEntityType,
  entityId: string,
  isLocalEmbedding: boolean
): Promise<SyncPayload | null> {
  const db = await getDb();
  const settings = await getBrainSettings();

  if (entityType === 'note') {
    const row = (await db.get(`SELECT id, title, content FROM notes WHERE id = ?`, [entityId])) as
      | { id: string; title: string; content: string }
      | undefined;
    if (!row || !(row.content || '').trim()) {
      return { title: '', content: '', contentHash: '', shouldRemove: true };
    }
    const tagRows = (await db.all(`SELECT tag FROM note_tags WHERE note_id = ?`, [
      entityId,
    ])) as Array<{ tag: string }>;
    const tags = tagRows.map((t) => t.tag);

    if (
      !isLocalEmbedding &&
      isNotePrivate({ content: row.content, tags }, settings.privacy_rules)
    ) {
      return { title: '', content: '', contentHash: '', shouldRemove: true };
    }

    const rawBody = [
      `# ${row.title || '未命名笔记'}`,
      tags.length > 0 ? `标签: ${tags.map((t) => `#${t}`).join(' ')}` : '',
      '',
      (row.content || '').slice(0, 32_000),
    ]
      .filter((s) => s !== undefined)
      .join('\n');

    const safe = redactForExternalLlm(rawBody, {
      enabled: settings.privacy_redact_enabled,
      rules: settings.privacy_rules,
      isLocalModel: isLocalEmbedding,
    }).text;

    const title = `NOTE:${entityId.slice(0, 8)} ${(row.title || '未命名笔记').slice(0, 80)}`;
    return {
      title,
      content: safe,
      contentHash: sha256(`${title}\n${safe}`),
      shouldRemove: false,
    };
  }

  if (entityType === 'session_summary') {
    const row = (await db.get(
      `SELECT id, agent_type, title, project_name, project_cwd, file_path, summary_text FROM agent_sessions WHERE id = ?`,
      [entityId]
    )) as Record<string, unknown> | undefined;
    const summaryText = String(row?.summary_text || '').trim();
    if (!row || !summaryText) {
      return { title: '', content: '', contentHash: '', shouldRemove: true };
    }
    if (
      isPathBlocked(String(row.project_cwd || ''), settings.privacy_rules) ||
      isPathBlocked(String(row.file_path || ''), settings.privacy_rules)
    ) {
      return { title: '', content: '', contentHash: '', shouldRemove: true };
    }

    const rawBody = [
      `AI 对话摘要 (${String(row.agent_type || 'agent')})`,
      row.project_name ? `所属项目: ${String(row.project_name)}` : '通用对话',
      `标题: ${String(row.title || '')}`,
      '',
      summaryText,
    ].join('\n');

    const safe = redactForExternalLlm(rawBody, {
      enabled: settings.privacy_redact_enabled,
      rules: settings.privacy_rules,
      isLocalModel: isLocalEmbedding,
    }).text;

    const title = `SESS:${entityId.slice(0, 8)} ${String(row.title || '对话摘要').slice(0, 72)}`;
    return {
      title,
      content: safe,
      contentHash: sha256(`${title}\n${safe}`),
      shouldRemove: false,
    };
  }

  return null;
}

async function processSingleQueueItem(
  item: {
    id: string;
    entity_type: LakeEntityType;
    entity_id: string;
    op: LakeSyncOp;
    attempts: number;
  },
  embedModelName: string,
  isLocalEmbedding: boolean
): Promise<'done' | 'skipped' | 'failed'> {
  const db = await getDb();
  const claimAt = new Date().toISOString();

  await db.run(
    `UPDATE brain_sync_queue SET status = 'running', updated_at = ? WHERE id = ?`,
    [claimAt, item.id]
  );

  const finishQueueItem = () =>
    db.run(
      `DELETE FROM brain_sync_queue WHERE id = ? AND status = 'running' AND updated_at = ?`,
      [item.id, claimAt]
    );

  try {
    const existingBinding = (await db.get(
      `SELECT * FROM brain_index_bindings WHERE entity_type = ? AND entity_id = ?`,
      [item.entity_type, item.entity_id]
    )) as
      | {
          weknora_kb_id: string;
          weknora_knowledge_id: string;
          content_hash: string;
          sync_state: string;
        }
      | undefined;

    if (item.op === 'soft_delete') {
      if (existingBinding) {
        await db.run(
          `UPDATE brain_index_bindings
           SET sync_state = 'soft_deleted', soft_deleted_at = ?, synced_at = ?
           WHERE entity_type = ? AND entity_id = ?`,
          [claimAt, claimAt, item.entity_type, item.entity_id]
        );
      }
      await finishQueueItem();
      return 'done';
    }

    if (item.op === 'hard_delete') {
      if (existingBinding?.weknora_knowledge_id) {
        await wkDeleteKnowledge(existingBinding.weknora_knowledge_id).catch(() => {});
        await db.run(
          `DELETE FROM brain_index_bindings
           WHERE entity_type = ? AND entity_id = ? AND weknora_knowledge_id = ?`,
          [item.entity_type, item.entity_id, existingBinding.weknora_knowledge_id]
        );
      }
      await finishQueueItem();
      return 'done';
    }

    const payload = await buildEntityPayload(item.entity_type, item.entity_id, isLocalEmbedding);
    if (!payload || payload.shouldRemove) {
      if (existingBinding) {
        await db.run(
          `UPDATE brain_index_bindings
           SET sync_state = 'soft_deleted', soft_deleted_at = ?, synced_at = ?
           WHERE entity_type = ? AND entity_id = ?`,
          [claimAt, claimAt, item.entity_type, item.entity_id]
        );
      }
      await finishQueueItem();
      return 'done';
    }

    // restore 或 upsert 命中完全相同的 Hash：零 Embedding 重算直接复原！
    if (existingBinding && existingBinding.content_hash === payload.contentHash) {
      if (existingBinding.sync_state !== 'synced') {
        await db.run(
          `UPDATE brain_index_bindings
           SET sync_state = 'synced', soft_deleted_at = NULL, synced_at = ?
           WHERE entity_type = ? AND entity_id = ?`,
          [claimAt, item.entity_type, item.entity_id]
        );
      }
      await finishQueueItem();
      return 'skipped';
    }

    const role = entityToRole(item.entity_type);
    const kbId = await ensureSystemKb(role);
    let wkKnowledgeId = existingBinding?.weknora_knowledge_id || '';

    try {
      if (wkKnowledgeId && existingBinding?.weknora_kb_id === kbId) {
        try {
          await wkUpdateManualKnowledge(wkKnowledgeId, {
            title: payload.title,
            content: payload.content,
          });
        } catch {
          // 原文档可能在 WeKnora 已被清理，回退重新创建
          const created = await wkCreateManualKnowledge(kbId, {
            title: payload.title,
            content: payload.content,
          });
          wkKnowledgeId = created.id;
        }
      } else {
        const created = await wkCreateManualKnowledge(kbId, {
          title: payload.title,
          content: payload.content,
        });
        wkKnowledgeId = created.id;
      }
    } catch (wkErr) {
      invalidateSystemKbCache(role);
      throw wkErr;
    }

    await db.run(
      `INSERT INTO brain_index_bindings (
        entity_type, entity_id, kb_role, weknora_kb_id, weknora_knowledge_id,
        content_hash, sync_state, soft_deleted_at, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'synced', NULL, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        kb_role = excluded.kb_role,
        weknora_kb_id = excluded.weknora_kb_id,
        weknora_knowledge_id = excluded.weknora_knowledge_id,
        content_hash = excluded.content_hash,
        sync_state = 'synced',
        soft_deleted_at = NULL,
        synced_at = excluded.synced_at`,
      [item.entity_type, item.entity_id, role, kbId, wkKnowledgeId, payload.contentHash, claimAt]
    );

    await finishQueueItem();
    return 'done';
  } catch (err) {
    const attempts = item.attempts + 1;
    const msg = err instanceof Error ? err.message : '同步失败';
    const backoffSec = Math.min(3600, Math.pow(2, attempts) * 15);
    const nextRetryIso = new Date(Date.now() + backoffSec * 1000).toISOString();
    const nextStatus = attempts >= 5 ? 'failed' : 'retry_wait';

    await db.run(
      `UPDATE brain_sync_queue
       SET status = ?, attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ?
       WHERE id = ? AND status = 'running' AND updated_at = ?`,
      [nextStatus, attempts, nextRetryIso, msg.slice(0, 300), new Date().toISOString(), item.id, claimAt]
    );
    return 'failed';
  }
}

/**
 * 消费一批 Outbox 同步任务：
 * - Single-Flight 批次锁防止后台心跳与手动触发并发抢占同一批任务
 * - 启动首检与超时回收僵尸 `running` 任务
 * - 最大并发固定为 2（为实时 MCP 留出 1 个 WeKnora 并发槽）
 * - 智能休眠攒批：引擎未唤醒且只有少量低优任务时暂不唤醒，凑满 5 条或等待满 10 分钟再批量同步
 * - 无 Embedding 配置或超每日预算时优雅暂停且避免重复写库空转
 */
export async function processLakeSyncBatch(options?: {
  maxItems?: number;
  forceWake?: boolean;
  isManual?: boolean;
}): Promise<{
  processed: number;
  skipped: number;
  failed: number;
  pausedReason?: string;
}> {
  if (globalForLakeSync.__newmindLakeBatchPromise) {
    return globalForLakeSync.__newmindLakeBatchPromise;
  }

  const task = runLakeSyncBatch(options).finally(() => {
    globalForLakeSync.__newmindLakeBatchPromise = null;
  });
  globalForLakeSync.__newmindLakeBatchPromise = task;
  return task;
}

async function runLakeSyncBatch(options?: {
  maxItems?: number;
  forceWake?: boolean;
  isManual?: boolean;
}): Promise<{
  processed: number;
  skipped: number;
  failed: number;
  pausedReason?: string;
}> {
  const db = await getDb();
  const nowIso = new Date().toISOString();
  const maxItems = Math.min(30, Math.max(1, options?.maxItems ?? 10));

  // 回收上次进程崩溃遗留或超时卡死的 running 任务
  if (!globalForLakeSync.__newmindStaleRunningRecovered) {
    globalForLakeSync.__newmindStaleRunningRecovered = true;
    await db.run(
      `UPDATE brain_sync_queue SET status = 'pending', updated_at = ? WHERE status = 'running'`,
      [nowIso]
    );
  } else {
    const staleCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    await db.run(
      `UPDATE brain_sync_queue SET status = 'pending', updated_at = ?
       WHERE status = 'running' AND updated_at <= ?`,
      [nowIso, staleCutoff]
    );
  }

  const dueRows = (await db.all(
    `SELECT id, entity_type, entity_id, op, priority, attempts, status, created_at
     FROM brain_sync_queue
     WHERE status IN ('pending', 'retry_wait', 'paused_no_engine')
       AND debounce_until <= ?
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
     ORDER BY priority ASC, updated_at ASC
     LIMIT ?`,
    [nowIso, nowIso, maxItems]
  )) as Array<{
    id: string;
    entity_type: LakeEntityType;
    entity_id: string;
    op: LakeSyncOp;
    priority: number;
    attempts: number;
    status: string;
    created_at: string;
  }>;

  if (dueRows.length === 0) {
    return { processed: 0, skipped: 0, failed: 0 };
  }

  // soft_delete 仅改本地 SQLite 状态，无需唤醒 WeKnora，优先瞬间消化
  const localOnlyRows = dueRows.filter((r) => r.op === 'soft_delete');
  const remoteRows = dueRows.filter((r) => r.op !== 'soft_delete');

  let processed = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of localOnlyRows) {
    const res = await processSingleQueueItem(row, '', true);
    if (res === 'done') processed++;
    else if (res === 'skipped') skipped++;
    else failed++;
  }

  if (remoteRows.length === 0) {
    return { processed, skipped, failed };
  }

  // 检查是否具备 WeKnora 运行条件与 Embedding 配置
  const kbSettings = await getKbSettings();
  const hasEngineBinary =
    kbSettings.engineMode === 'external'
      ? Boolean(kbSettings.externalBaseUrl)
      : Boolean(resolveWeKnoraRuntimeDir());
  const embedSpec = await resolveModelForScene('embedding');

  if (!hasEngineBinary || !embedSpec) {
    // 仅对尚未处于 paused_no_engine 的条目执行一次更新，彻底消除 15s 空转写库风暴
    const rowsToPause = remoteRows.filter((r) => r.status !== 'paused_no_engine');
    if (rowsToPause.length > 0) {
      await db.run(
        `UPDATE brain_sync_queue SET status = 'paused_no_engine', updated_at = ?
         WHERE id IN (${rowsToPause.map(() => '?').join(', ')}) AND status != 'paused_no_engine'`,
        [nowIso, ...rowsToPause.map((r) => r.id)]
      );
    }
    return {
      processed,
      skipped,
      failed,
      pausedReason: !embedSpec ? '尚未配置向量模型' : '本地智能搜索引擎未安装',
    };
  }

  // 智能攒批：引擎处于休眠且非强制唤醒时，若无高优任务且积压 < 5 条且最早任务 < 10 分钟，则暂不唤醒
  if (!options?.forceWake && !isEngineWarm()) {
    const hasHighPriority = remoteRows.some((r) => r.priority <= 1);
    const oldestMs = Math.min(...remoteRows.map((r) => Date.parse(r.created_at) || Date.now()));
    const ageMs = Date.now() - oldestMs;
    if (!hasHighPriority && remoteRows.length < 5 && ageMs < 10 * 60 * 1000) {
      return { processed, skipped, failed, pausedReason: 'waiting_for_batch_window' };
    }
  }

  // 固定并发 2，为实时 MCP 查询预留 1 个 WeKnora 并发槽
  const concurrency = 2;
  let cursor = 0;
  const worker = async () => {
    while (cursor < remoteRows.length) {
      const idx = cursor++;
      const row = remoteRows[idx];
      const res = await processSingleQueueItem(row, embedSpec.model, embedSpec.isLocal);
      if (res === 'done') processed++;
      else if (res === 'skipped') skipped++;
      else failed++;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, remoteRows.length) }, () => worker()));
  return { processed, skipped, failed };
}

/**
 * 清理超过 72 小时软删宽限期的派生向量记录。
 */
export async function gcSoftDeletedBindings(maxItems = 20): Promise<number> {
  const db = await getDb();
  const cutoffIso = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
  const expired = (await db.all(
    `SELECT entity_type, entity_id, weknora_knowledge_id
     FROM brain_index_bindings
     WHERE sync_state = 'soft_deleted' AND soft_deleted_at IS NOT NULL AND soft_deleted_at <= ?
     LIMIT ?`,
    [cutoffIso, maxItems]
  )) as Array<{ entity_type: string; entity_id: string; weknora_knowledge_id: string }>;

  if (expired.length === 0) return 0;

  let cleaned = 0;
  for (const row of expired) {
    try {
      if (row.weknora_knowledge_id) {
        await wkDeleteKnowledge(row.weknora_knowledge_id).catch(() => {});
      }
      const res = await db.run(
        `DELETE FROM brain_index_bindings
         WHERE entity_type = ? AND entity_id = ?
           AND sync_state = 'soft_deleted' AND weknora_knowledge_id = ?`,
        [row.entity_type, row.entity_id, row.weknora_knowledge_id]
      );
      if ((res.changes ?? 0) > 0) {
        cleaned++;
      }
    } catch {
      // 下轮重试
    }
  }
  return cleaned;
}

/**
 * 将尚未建立 WeKnora 派生索引的笔记 / 会话摘要补录入 Outbox 队列（幂等）。
 */
export async function enqueueMissingLakeSyncs(limitPerLayer = 60): Promise<number> {
  const db = await getDb();
  let queued = 0;

  const [missingNotes, missingSessions] = await Promise.all([
    db.all(
      `SELECT n.id FROM notes n
       LEFT JOIN brain_index_bindings b ON b.entity_type = 'note' AND b.entity_id = n.id
       LEFT JOIN brain_sync_queue q ON q.entity_type = 'note' AND q.entity_id = n.id
       WHERE length(trim(n.content)) > 0 AND b.entity_id IS NULL AND q.entity_id IS NULL
       LIMIT ?`,
      [limitPerLayer]
    ) as Promise<Array<{ id: string }>>,
    db.all(
      `SELECT s.id FROM agent_sessions s
       LEFT JOIN brain_index_bindings b ON b.entity_type = 'session_summary' AND b.entity_id = s.id
       LEFT JOIN brain_sync_queue q ON q.entity_type = 'session_summary' AND q.entity_id = s.id
       WHERE length(trim(s.summary_text)) > 0 AND b.entity_id IS NULL AND q.entity_id IS NULL
       LIMIT ?`,
      [limitPerLayer]
    ) as Promise<Array<{ id: string }>>,
  ]);

  for (const r of missingNotes) {
    await enqueueLakeSync({ entityType: 'note', entityId: r.id, op: 'upsert', priority: 3, debounceSec: 0 });
    queued++;
  }
  for (const r of missingSessions) {
    await enqueueLakeSync({ entityType: 'session_summary', entityId: r.id, op: 'upsert', priority: 3, debounceSec: 0 });
    queued++;
  }

  return queued;
}

export async function getLakeSyncStatus(): Promise<{
  pending: number;
  running: number;
  retryWait: number;
  pausedNoEngine: number;
  failed: number;
  syncedNotes: number;
  syncedSessions: number;
  softDeleted: number;
}> {
  const db = await getDb();
  const [qRows, bRows] = await Promise.all([
    db.all(`SELECT status, COUNT(*) AS c FROM brain_sync_queue GROUP BY status`) as Promise<
      Array<{ status: string; c: number }>
    >,
    db.all(
      `SELECT entity_type, sync_state, COUNT(*) AS c FROM brain_index_bindings GROUP BY entity_type, sync_state`
    ) as Promise<Array<{ entity_type: string; sync_state: string; c: number }>>,
  ]);

  const qMap = new Map(qRows.map((r) => [r.status, Number(r.c || 0)]));
  let syncedNotes = 0;
  let syncedSessions = 0;
  let softDeleted = 0;
  for (const r of bRows) {
    const c = Number(r.c || 0);
    if (r.sync_state === 'soft_deleted') {
      softDeleted += c;
    } else if (r.sync_state === 'synced') {
      if (r.entity_type === 'note') syncedNotes += c;
      else if (r.entity_type === 'session_summary') syncedSessions += c;
    }
  }

  return {
    pending: qMap.get('pending') ?? 0,
    running: qMap.get('running') ?? 0,
    retryWait: qMap.get('retry_wait') ?? 0,
    pausedNoEngine: qMap.get('paused_no_engine') ?? 0,
    failed: qMap.get('failed') ?? 0,
    syncedNotes,
    syncedSessions,
    softDeleted,
  };
}

/**
 * 批量通过 WeKnora knowledge_id 反查 SQLite entity_id（供 Tier 2 召回回表水合）。
 */
export async function mapWeKnoraKnowledgeToEntities(
  entityType: LakeEntityType,
  knowledgeIds: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (knowledgeIds.length === 0) return map;
  const db = await getDb();
  const unique = Array.from(new Set(knowledgeIds.filter(Boolean)));
  const placeholders = unique.map(() => '?').join(', ');
  const rows = (await db.all(
    `SELECT entity_id, weknora_knowledge_id
     FROM brain_index_bindings
     WHERE entity_type = ? AND sync_state = 'synced' AND weknora_knowledge_id IN (${placeholders})`,
    [entityType, ...unique]
  )) as Array<{ entity_id: string; weknora_knowledge_id: string }>;

  for (const r of rows) {
    map.set(r.weknora_knowledge_id, r.entity_id);
  }
  return map;
}
