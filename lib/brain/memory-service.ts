import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getDb } from '@/lib/db';
import { createNote, ensureFolderPath } from '@/lib/services/notes';
import { deleteFtsMemory, searchFtsLayer, upsertFtsMemory } from '@/lib/brain/fts';
import { enqueueLakeSync } from '@/lib/brain/lake-sync';
import { containsHardSecret, redactHardSecrets } from '@/lib/brain/privacy';
import { deriveProjectDisplayName } from '@/lib/brain/sessions/project';
import {
  GLOBAL_DEFAULT_KINDS,
  HIGH_AUTHORITY_KINDS,
  MEMORY_KIND_META,
  type BrainMemoryRecord,
  type BrainProjectSummary,
  type BrainPromotionSuggestion,
  type MemoryKind,
  type MemoryOrigin,
  type MemoryPrivacyLevel,
  type MemoryScope,
  type MemorySourceLayer,
  type MemoryStatus,
} from '@/lib/brain/types';
import {
  computeMemoryStrength,
  isMemoryAlike,
  normalizeMemoryText,
  todayDateKey,
} from '@/lib/brain/strength';

const VALID_KINDS = new Set<MemoryKind>([
  'profile',
  'preference',
  'rule',
  'reference',
  'fact',
  'procedure',
  'episode',
]);

function safeParseArray<T = string>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function normalizeProjectKey(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned || cleaned === 'global' || cleaned === 'all') return '';
  return cleaned.replace(/^project:/i, '');
}

function computeContentHash(parts: {
  projectKey: string;
  kind: string;
  text: string;
  why: string;
  tags: string[];
}): string {
  return createHash('sha256')
    .update(
      `${parts.projectKey}|${parts.kind}|${parts.text}|${parts.why}|${parts.tags.join(',')}`
    )
    .digest('hex')
    .slice(0, 24);
}

function hydrateMemoryRow(row: Record<string, unknown>): BrainMemoryRecord {
  const reinforcedDays = safeParseArray<string>(row.reinforced_days_json);
  const updatedAt = String(row.updated_at || row.created_at || new Date().toISOString());
  const useCount = Number(row.use_count || 0);
  const rawSourceLayer = typeof row.source_layer === 'string' ? row.source_layer : '';
  const inferredSourceLayer: MemorySourceLayer =
    rawSourceLayer && rawSourceLayer !== 'manual'
      ? (rawSourceLayer as MemorySourceLayer)
      : row.source_session_id
      ? 'sessions'
      : row.origin === 'agent'
      ? 'agent'
      : row.origin === 'imported'
      ? 'imported'
      : 'manual';

  const projectKey = normalizeProjectKey(
    typeof row.project_key === 'string' ? row.project_key : ''
  );
  const projectName = deriveProjectDisplayName(
    projectKey,
    typeof row.project_name === 'string' ? row.project_name : ''
  );

  return {
    id: String(row.id),
    project_key: projectKey,
    project_name: projectKey ? projectName : '',
    project_root: String(row.project_root || ''),
    kind: (VALID_KINDS.has(row.kind as MemoryKind) ? row.kind : 'fact') as MemoryKind,
    scope: (row.scope === 'agent'
      ? 'agent'
      : projectKey
      ? 'project'
      : 'global') as MemoryScope,
    agent_id: row.agent_id ? String(row.agent_id) : null,
    text: String(row.text || ''),
    why: String(row.why || ''),
    tags: safeParseArray<string>(row.tags_json),
    origin: (row.origin || 'user') as MemoryOrigin,
    status: (row.status || 'active') as MemoryStatus,
    privacy_level: (row.privacy_level === 'local_only' ? 'local_only' : 'normal') as MemoryPrivacyLevel,
    content_hash: String(row.content_hash || ''),
    is_pinned: Boolean(row.is_pinned),
    is_user_edited: Boolean(row.is_user_edited),
    source_layer: inferredSourceLayer,
    source_ref_id: row.source_ref_id
      ? String(row.source_ref_id)
      : row.source_session_id
      ? String(row.source_session_id)
      : null,
    source_title: String(row.source_title || ''),
    source_session_id: row.source_session_id ? String(row.source_session_id) : null,
    source_excerpt: String(row.source_excerpt || ''),
    superseded_by: row.superseded_by ? String(row.superseded_by) : null,
    promoted_note_id: row.promoted_note_id ? String(row.promoted_note_id) : null,
    use_count: useCount,
    last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    reinforced_days: reinforcedDays,
    strength: computeMemoryStrength({ reinforcedDays, updatedAt, useCount }),
    created_at: String(row.created_at || updatedAt),
    updated_at: updatedAt,
  };
}

export function isFixedMemory(
  mem: Pick<BrainMemoryRecord, 'is_pinned' | 'is_user_edited' | 'origin'>
): boolean {
  return mem.is_pinned || mem.is_user_edited || mem.origin === 'user';
}

/**
 * 自动从记忆与会话聚合轻量项目清单（One Brain 模型：无需手动建空间，零管理负担）。
 */
export async function listBrainProjects(): Promise<BrainProjectSummary[]> {
  const db = await getDb();
  const [memRows, sessRows] = await Promise.all([
    db.all<
      Array<{
        project_key: string;
        project_name: string;
        project_root: string;
        active_count: number;
        candidate_count: number;
      }>
    >(
      `SELECT project_key,
              MAX(project_name) AS project_name,
              MAX(project_root) AS project_root,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_count,
              SUM(CASE WHEN status = 'candidate' THEN 1 ELSE 0 END) AS candidate_count
       FROM brain_memories
       WHERE project_key <> '' AND status IN ('active', 'candidate')
       GROUP BY project_key`
    ),
    db.all<
      Array<{
        project_key: string;
        project_name: string;
        project_cwd: string;
        session_count: number;
      }>
    >(
      `SELECT project_key,
              MAX(project_name) AS project_name,
              MAX(project_cwd) AS project_cwd,
              COUNT(*) AS session_count
       FROM agent_sessions
       WHERE project_key <> ''
       GROUP BY project_key`
    ),
  ]);

  const map = new Map<string, BrainProjectSummary>();

  for (const r of memRows) {
    const key = normalizeProjectKey(r.project_key);
    if (!key) continue;
    map.set(key, {
      project_key: key,
      name: deriveProjectDisplayName(key, r.project_name),
      root_paths: r.project_root ? [r.project_root] : [],
      memory_count: Number(r.active_count || 0),
      candidate_count: Number(r.candidate_count || 0),
      session_count: 0,
    });
  }

  for (const r of sessRows) {
    const key = normalizeProjectKey(r.project_key);
    if (!key) continue;
    const existing = map.get(key);
    if (existing) {
      existing.session_count = Number(r.session_count || 0);
      if (r.project_cwd && !existing.root_paths.includes(r.project_cwd)) {
        existing.root_paths.push(r.project_cwd);
      }
      if (!existing.name && r.project_name) {
        existing.name = deriveProjectDisplayName(key, r.project_name);
      }
    } else {
      map.set(key, {
        project_key: key,
        name: deriveProjectDisplayName(key, r.project_name),
        root_paths: r.project_cwd ? [r.project_cwd] : [],
        memory_count: 0,
        candidate_count: 0,
        session_count: Number(r.session_count || 0),
      });
    }
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      b.memory_count + b.candidate_count - (a.memory_count + a.candidate_count) ||
      b.session_count - a.session_count ||
      a.name.localeCompare(b.name)
  );
}

/** 一键归档某个已完结旧项目的全部记忆 */
export async function archiveProjectMemories(projectKey: string): Promise<number> {
  const key = normalizeProjectKey(projectKey);
  if (!key) return 0;
  const db = await getDb();
  const rows = (await db.all(
    `SELECT id FROM brain_memories WHERE project_key = ? AND status IN ('active', 'candidate')`,
    [key]
  )) as Array<{ id: string }>;

  const now = new Date().toISOString();
  await db.run(
    `UPDATE brain_memories SET status = 'archived', updated_at = ?
     WHERE project_key = ? AND status IN ('active', 'candidate')`,
    [now, key]
  );

  for (const r of rows) {
    await deleteFtsMemory(r.id).catch(() => {});
    void enqueueLakeSync({ entityType: 'memory', entityId: r.id, op: 'soft_delete', priority: 3, debounceSec: 0 });
  }

  return rows.length;
}

/** ===================== Memories (One Brain 分级治理、FTS5 全量检索与强化衰减) ===================== */

export async function listBrainMemories(
  options: {
    projectKey?: string;
    kind?: MemoryKind | 'all';
    status?: MemoryStatus | 'all';
    tag?: string;
    query?: string;
    limit?: number;
  } = {}
): Promise<BrainMemoryRecord[]> {
  const db = await getDb();
  const limit = Math.min(500, Math.max(1, options.limit ?? 200));

  // 有搜索词且查询 active 时，优先走原生双语 FTS5 倒排索引（彻底告别截断）
  if (
    options.query &&
    options.query.trim() &&
    (!options.status || options.status === 'active')
  ) {
    const ftsHits = await searchFtsLayer('brain', options.query.trim(), {
      limit: Math.min(100, limit * 2),
      projectKey:
        options.projectKey && options.projectKey !== 'all' && options.projectKey !== 'global'
          ? normalizeProjectKey(options.projectKey)
          : undefined,
    });

    if (ftsHits.length > 0) {
      const ids = ftsHits.map((h) => h.entity_id);
      const placeholders = ids.map(() => '?').join(', ');
      const rows = (await db.all(
        `SELECT * FROM brain_memories WHERE id IN (${placeholders})`,
        ids
      )) as Array<Record<string, unknown>>;

      const scoreMap = new Map(ftsHits.map((h) => [h.entity_id, h.score]));
      let hydrated = rows
        .map(hydrateMemoryRow)
        .filter((m) => m.status === 'active');

      if (options.projectKey === 'global') {
        hydrated = hydrated.filter((m) => m.project_key === '');
      } else if (options.projectKey && options.projectKey !== 'all') {
        const key = normalizeProjectKey(options.projectKey);
        hydrated = hydrated.filter((m) => m.project_key === key);
      }
      if (options.kind && options.kind !== 'all') {
        hydrated = hydrated.filter((m) => m.kind === options.kind);
      }
      if (options.tag && options.tag.trim()) {
        const tLower = options.tag.trim().toLowerCase();
        hydrated = hydrated.filter((m) => m.tags.some((t) => t.toLowerCase() === tLower));
      }

      hydrated.sort((a, b) => {
        const sA = (scoreMap.get(a.id) ?? 0.2) * (a.is_pinned ? 1.25 : 1);
        const sB = (scoreMap.get(b.id) ?? 0.2) * (b.is_pinned ? 1.25 : 1);
        return sB - sA;
      });
      return hydrated.slice(0, limit);
    }
  }

  const where: string[] = [];
  const params: unknown[] = [];

  if (options.projectKey === 'global') {
    where.push(`project_key = ''`);
  } else if (options.projectKey && options.projectKey !== 'all') {
    where.push('project_key = ?');
    params.push(normalizeProjectKey(options.projectKey));
  }
  if (options.kind && options.kind !== 'all') {
    where.push('kind = ?');
    params.push(options.kind);
  }
  if (options.status && options.status !== 'all') {
    where.push('status = ?');
    params.push(options.status);
  } else if (!options.status) {
    where.push(`status IN ('active', 'candidate')`);
  }
  if (options.query && options.query.trim()) {
    const like = `%${options.query.trim()}%`;
    where.push(`(text LIKE ? OR why LIKE ? OR tags_json LIKE ? OR project_name LIKE ?)`);
    params.push(like, like, like, like);
  }

  const rows = (await db.all(
    `SELECT * FROM brain_memories
     ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY is_pinned DESC, updated_at DESC
     LIMIT ?`,
    [...params, limit]
  )) as Array<Record<string, unknown>>;

  let items = rows.map(hydrateMemoryRow);
  if (options.tag && options.tag.trim()) {
    const tLower = options.tag.trim().toLowerCase();
    items = items.filter((m) => m.tags.some((t) => t.toLowerCase() === tLower));
  }
  return items;
}

export async function getBrainMemory(id: string): Promise<BrainMemoryRecord | null> {
  const db = await getDb();
  const row = (await db.get(`SELECT * FROM brain_memories WHERE id = ?`, [id])) as
    | Record<string, unknown>
    | undefined;
  return row ? hydrateMemoryRow(row) : null;
}

export async function getBrainMemoriesByIds(ids: string[]): Promise<Map<string, BrainMemoryRecord>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const map = new Map<string, BrainMemoryRecord>();
  if (unique.length === 0) return map;

  const db = await getDb();
  const placeholders = unique.map(() => '?').join(', ');
  const rows = (await db.all(
    `SELECT * FROM brain_memories WHERE id IN (${placeholders})`,
    unique
  )) as Array<Record<string, unknown>>;

  for (const r of rows) {
    const hydrated = hydrateMemoryRow(r);
    map.set(hydrated.id, hydrated);
  }
  return map;
}

export async function isDismissedText(text: string, projectKey = ''): Promise<boolean> {
  const db = await getDb();
  const key = normalizeProjectKey(projectKey);
  const rows = (await db.all(
    `SELECT text FROM brain_dismissed
     WHERE project_key = '' OR project_key = ?
     ORDER BY created_at DESC LIMIT 200`,
    [key]
  )) as Array<{ text: string }>;

  return rows.some((r) => isMemoryAlike(text, r.text, 0.6));
}

export async function listRecentDismissed(projectKey = '', limit = 30): Promise<string[]> {
  const db = await getDb();
  const key = normalizeProjectKey(projectKey);
  const rows = (await db.all(
    `SELECT text FROM brain_dismissed
     WHERE project_key = '' OR project_key = ?
     ORDER BY created_at DESC LIMIT ?`,
    [key, limit]
  )) as Array<{ text: string }>;
  return rows.map((r) => r.text);
}

export async function saveBrainMemory(input: {
  text: string;
  kind?: MemoryKind;
  scope?: MemoryScope;
  projectKey?: string;
  projectName?: string;
  projectRoot?: string;
  agentId?: string | null;
  why?: string;
  tags?: string[];
  origin?: MemoryOrigin;
  status?: MemoryStatus;
  privacyLevel?: MemoryPrivacyLevel;
  isPinned?: boolean;
  sourceLayer?: MemorySourceLayer;
  sourceRefId?: string | null;
  sourceTitle?: string;
  sourceSessionId?: string | null;
  sourceExcerpt?: string;
}): Promise<{ memory: BrainMemoryRecord; action: 'created' | 'reinforced' | 'skipped_dismissed' }> {
  const rawText = input.text.trim();
  if (!rawText) throw new Error('记忆内容不能为空');
  if (rawText.length > 1200) throw new Error('单条原子记忆过长（建议不超过 1200 字），长文建议沉淀为笔记');

  const origin: MemoryOrigin = input.origin ?? 'user';

  // L0 硬密钥安全护栏：显式写入含密钥直接拒绝；自动蒸馏自动脱敏
  if ((origin === 'agent' || origin === 'user') && containsHardSecret(rawText)) {
    throw new Error('检测到疑似 API Key / 私钥 / 数据库密码等敏感凭据，为保护隐私已拒绝写入记忆');
  }
  const text = origin === 'distilled' ? redactHardSecrets(rawText).text : rawText;

  const kind: MemoryKind = input.kind && VALID_KINDS.has(input.kind) ? input.kind : 'fact';

  let projectKey = normalizeProjectKey(input.projectKey);
  let scope: MemoryScope =
    input.scope ?? (GLOBAL_DEFAULT_KINDS.has(kind) || !projectKey ? 'global' : 'project');
  if (scope === 'global') {
    projectKey = '';
  }
  const projectName = projectKey ? deriveProjectDisplayName(projectKey, input.projectName) : '';
  const projectRoot = projectKey ? (input.projectRoot || '').trim() : '';

  // 尊重用户丢弃黑名单
  if (origin === 'distilled') {
    if (await isDismissedText(text, projectKey)) {
      const dummy = hydrateMemoryRow({
        id: '',
        project_key: projectKey,
        project_name: projectName,
        kind,
        scope,
        text,
        origin,
        status: 'archived',
      });
      return { memory: dummy, action: 'skipped_dismissed' };
    }
  }

  const db = await getDb();
  const now = new Date().toISOString();
  const today = todayDateKey();

  // 加速去重：先用 FTS5 取语义/词法近邻 Top-15 + 同项目最新 60 条（覆盖 candidate）
  const [ftsCandidates, recentRows] = await Promise.all([
    searchFtsLayer('brain', text.slice(0, 160), {
      limit: 15,
      projectKey: projectKey || undefined,
    }),
    db.all(
      `SELECT * FROM brain_memories
       WHERE project_key = ? AND status IN ('active', 'candidate')
       ORDER BY updated_at DESC LIMIT 60`,
      [projectKey]
    ) as Promise<Array<Record<string, unknown>>>,
  ]);

  const candidateMap = new Map<string, BrainMemoryRecord>();
  for (const r of recentRows) {
    const h = hydrateMemoryRow(r);
    candidateMap.set(h.id, h);
  }
  if (ftsCandidates.length > 0) {
    const extra = await getBrainMemoriesByIds(ftsCandidates.map((h) => h.entity_id));
    for (const [eid, mem] of extra.entries()) {
      if (mem.project_key === projectKey && (mem.status === 'active' || mem.status === 'candidate')) {
        candidateMap.set(eid, mem);
      }
    }
  }

  for (const existing of candidateMap.values()) {
    if (isMemoryAlike(text, existing.text, 0.72)) {
      const days = Array.from(new Set([...existing.reinforced_days, today])).slice(-60);
      const shouldPromoteCandidate =
        existing.status === 'candidate' &&
        input.sourceSessionId &&
        existing.source_session_id &&
        input.sourceSessionId !== existing.source_session_id;

      const nextStatus: MemoryStatus = shouldPromoteCandidate ? 'active' : existing.status;
      const mergedTags = Array.from(
        new Set([...existing.tags, ...(input.tags ?? []).map((t) => t.trim()).filter(Boolean)])
      ).slice(0, 12);
      const nextHash = computeContentHash({
        projectKey: existing.project_key,
        kind: existing.kind,
        text: existing.text,
        why: existing.why,
        tags: mergedTags,
      });

      await db.run(
        `UPDATE brain_memories
         SET status = ?, tags_json = ?, content_hash = ?, reinforced_days_json = ?,
             use_count = use_count + 1, last_used_at = ?, updated_at = ?
         WHERE id = ?`,
        [nextStatus, JSON.stringify(mergedTags), nextHash, JSON.stringify(days), now, now, existing.id]
      );

      const refreshed = (await getBrainMemory(existing.id))!;
      await upsertFtsMemory(refreshed).catch(() => {});
      if (refreshed.status === 'active') {
        void enqueueLakeSync({
          entityType: 'memory',
          entityId: refreshed.id,
          op: 'upsert',
          priority: 2,
          debounceSec: 5,
        });
      }
      return { memory: refreshed, action: 'reinforced' };
    }
  }

  // 分级治理：高权类型自动蒸馏先入 candidate 收件箱；其余自动生效
  let status: MemoryStatus;
  if (input.status) {
    status = input.status;
  } else if (origin === 'distilled') {
    status = HIGH_AUTHORITY_KINDS.has(kind) ? 'candidate' : 'active';
  } else {
    status = 'active';
  }

  const id = randomUUID();
  const cleanTags = Array.from(
    new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))
  ).slice(0, 12);
  const cleanWhy = (input.why || '').trim().slice(0, 400);
  const cleanExcerpt = redactHardSecrets((input.sourceExcerpt || '').slice(0, 500)).text;
  const privacyLevel: MemoryPrivacyLevel =
    input.privacyLevel === 'local_only' ? 'local_only' : 'normal';
  const contentHash = computeContentHash({
    projectKey,
    kind,
    text,
    why: cleanWhy,
    tags: cleanTags,
  });

  const resolvedSourceLayer: MemorySourceLayer =
    input.sourceLayer ??
    (input.sourceSessionId
      ? 'sessions'
      : origin === 'agent'
      ? 'agent'
      : origin === 'imported'
      ? 'imported'
      : 'manual');

  await db.run(
    `INSERT INTO brain_memories
     (id, project_key, project_name, project_root, kind, scope, agent_id, text, why, tags_json,
      origin, status, privacy_level, content_hash, is_pinned, is_user_edited,
      source_layer, source_ref_id, source_title, source_session_id, source_excerpt,
      use_count, reinforced_days_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      id,
      projectKey,
      projectName,
      projectRoot,
      kind,
      scope,
      input.agentId ?? null,
      text,
      cleanWhy,
      JSON.stringify(cleanTags),
      origin,
      status,
      privacyLevel,
      contentHash,
      input.isPinned ? 1 : 0,
      origin === 'user' ? 1 : 0,
      resolvedSourceLayer,
      input.sourceRefId ?? input.sourceSessionId ?? null,
      (input.sourceTitle || '').trim().slice(0, 140),
      input.sourceSessionId ?? null,
      cleanExcerpt,
      JSON.stringify([today]),
      now,
      now,
    ]
  );

  const created = (await getBrainMemory(id))!;
  await upsertFtsMemory(created).catch(() => {});
  if (created.status === 'active' && created.privacy_level !== 'local_only') {
    void enqueueLakeSync({
      entityType: 'memory',
      entityId: created.id,
      op: 'upsert',
      priority: origin === 'user' || origin === 'agent' ? 1 : 2,
      debounceSec: 3,
    });
  }
  return { memory: created, action: 'created' };
}

export async function updateBrainMemory(
  id: string,
  patch: Partial<{
    text: string;
    why: string;
    kind: MemoryKind;
    scope: MemoryScope;
    project_key: string;
    project_name: string;
    tags: string[];
    status: MemoryStatus;
    privacy_level: MemoryPrivacyLevel;
    is_pinned: boolean;
  }>,
  actor: 'user' | 'system' = 'user'
): Promise<BrainMemoryRecord | null> {
  const existing = await getBrainMemory(id);
  if (!existing) return null;

  const db = await getDb();
  const now = new Date().toISOString();

  // 用户丢弃待审核记忆 -> 加入防重复黑名单
  if (actor === 'user' && existing.status === 'candidate' && patch.status === 'archived') {
    await db.run(
      `INSERT INTO brain_dismissed (id, project_key, text, norm_text, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [randomUUID(), existing.project_key, existing.text, normalizeMemoryText(existing.text), now]
    );
  }

  const nextText = patch.text !== undefined ? patch.text.trim() : existing.text;
  if (!nextText) throw new Error('记忆内容不能为空');
  if (actor === 'user' && patch.text !== undefined && containsHardSecret(nextText)) {
    throw new Error('检测到疑似敏感密钥/密码，请移除后再保存');
  }

  const nextKind = patch.kind && VALID_KINDS.has(patch.kind) ? patch.kind : existing.kind;
  const nextProjectKey =
    patch.project_key !== undefined ? normalizeProjectKey(patch.project_key) : existing.project_key;
  const nextProjectName = nextProjectKey
    ? deriveProjectDisplayName(nextProjectKey, patch.project_name ?? existing.project_name)
    : '';
  const nextScope: MemoryScope =
    patch.scope !== undefined ? patch.scope : nextProjectKey ? 'project' : 'global';
  const nextWhy = patch.why !== undefined ? patch.why.trim() : existing.why;
  const nextTags = patch.tags !== undefined ? patch.tags : existing.tags;
  const nextStatus = patch.status ?? existing.status;
  const nextPrivacy: MemoryPrivacyLevel = patch.privacy_level ?? existing.privacy_level;
  const nextHash = computeContentHash({
    projectKey: nextProjectKey,
    kind: nextKind,
    text: nextText,
    why: nextWhy,
    tags: nextTags,
  });

  const markUserEdited =
    actor === 'user' &&
    (patch.text !== undefined || patch.why !== undefined || patch.status === 'active');

  await db.run(
    `UPDATE brain_memories
     SET text = ?, why = ?, kind = ?, scope = ?, project_key = ?, project_name = ?,
         tags_json = ?, status = ?, privacy_level = ?, content_hash = ?, is_pinned = ?,
         is_user_edited = CASE WHEN ? = 1 THEN 1 ELSE is_user_edited END,
         updated_at = ?
     WHERE id = ?`,
    [
      nextText,
      nextWhy,
      nextKind,
      nextScope,
      nextProjectKey,
      nextProjectName,
      JSON.stringify(nextTags),
      nextStatus,
      nextPrivacy,
      nextHash,
      (patch.is_pinned ?? existing.is_pinned) ? 1 : 0,
      markUserEdited ? 1 : 0,
      now,
      id,
    ]
  );

  const updated = await getBrainMemory(id);
  if (updated) {
    await upsertFtsMemory(updated).catch(() => {});
    const semanticChanged =
      nextText !== existing.text ||
      nextWhy !== existing.why ||
      nextKind !== existing.kind ||
      nextPrivacy !== existing.privacy_level ||
      JSON.stringify(nextTags) !== JSON.stringify(existing.tags);

    if (existing.status !== 'active' && nextStatus === 'active') {
      void enqueueLakeSync({
        entityType: 'memory',
        entityId: updated.id,
        op: existing.status === 'archived' && !semanticChanged ? 'restore' : 'upsert',
        priority: 1,
        debounceSec: 0,
      });
    } else if (existing.status === 'active' && nextStatus !== 'active') {
      void enqueueLakeSync({
        entityType: 'memory',
        entityId: updated.id,
        op: 'soft_delete',
        priority: 2,
        debounceSec: 0,
      });
    } else if (nextStatus === 'active' && semanticChanged) {
      void enqueueLakeSync({
        entityType: 'memory',
        entityId: updated.id,
        op: nextPrivacy === 'local_only' ? 'soft_delete' : 'upsert',
        priority: 2,
        debounceSec: 5,
      });
    }
    // 仅改 project_key / is_pinned 时不入队，0 Embedding 消耗！
  }
  return updated;
}

export async function deleteBrainMemory(id: string, recordDismissed = false): Promise<boolean> {
  const existing = await getBrainMemory(id);
  if (!existing) return false;
  const db = await getDb();
  if (recordDismissed || existing.status === 'candidate') {
    await db.run(
      `INSERT INTO brain_dismissed (id, project_key, text, norm_text, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        existing.project_key,
        existing.text,
        normalizeMemoryText(existing.text),
        new Date().toISOString(),
      ]
    );
  }
  await db.run(`DELETE FROM brain_memories WHERE id = ?`, [id]);
  await deleteFtsMemory(id).catch(() => {});
  void enqueueLakeSync({ entityType: 'memory', entityId: id, op: 'hard_delete', priority: 2, debounceSec: 0 });
  return true;
}

export async function touchMemoriesOnRecall(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const now = new Date().toISOString();
  const today = todayDateKey();

  for (const id of ids) {
    const row = (await db.get(
      `SELECT reinforced_days_json FROM brain_memories WHERE id = ?`,
      [id]
    )) as { reinforced_days_json?: string } | undefined;
    if (!row) continue;
    const days = safeParseArray<string>(row.reinforced_days_json);
    if (!days.includes(today)) {
      days.push(today);
    }
    await db.run(
      `UPDATE brain_memories
       SET use_count = use_count + 1, last_used_at = ?, reinforced_days_json = ?
       WHERE id = ?`,
      [now, JSON.stringify(days.slice(-60)), id]
    );
  }
}

/** 跨层晋升：将 L5 高价值记忆沉淀为 L2 双链笔记 */
export async function promoteMemoryToNote(memoryId: string): Promise<{
  memory: BrainMemoryRecord;
  noteId: string;
  noteTitle: string;
}> {
  const mem = await getBrainMemory(memoryId);
  if (!mem) throw new Error('记忆不存在');

  const folderId = await ensureFolderPath(['AI 中枢沉淀']);
  const kindMeta = MEMORY_KIND_META[mem.kind];
  const shortTitle = mem.text.split('\n')[0].trim().slice(0, 36);
  const noteTitle = `[${kindMeta.shortLabel}] ${shortTitle}`;
  const tagLine =
    mem.tags.length > 0 ? mem.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ') : '#AI中枢沉淀';

  const projectLabel = mem.project_name || '通用';
  const content = [
    `# ${shortTitle}`,
    '',
    `> 由 NewMind L5 中枢大脑跨层晋升沉淀 · 类型：${kindMeta.label} · 归属：\`${projectLabel}\``,
    '',
    '## 核心结论',
    '',
    mem.text,
    ...(mem.why ? ['', '## 背景与原因', '', mem.why] : []),
    ...(mem.source_excerpt ? ['', '## 原始摘录', '', `> ${mem.source_excerpt}`] : []),
    '',
    tagLine,
  ].join('\n');

  const note = await createNote({
    title: noteTitle,
    content,
    folder_id: folderId,
  });

  const db = await getDb();
  await db.run(`UPDATE brain_memories SET promoted_note_id = ?, updated_at = ? WHERE id = ?`, [
    note.id,
    new Date().toISOString(),
    mem.id,
  ]);

  return {
    memory: (await getBrainMemory(mem.id))!,
    noteId: note.id,
    noteTitle: note.title,
  };
}

/** 将多项目重复记忆合并升格为通用个人记忆 */
export async function promoteMemoriesToGlobal(memoryIds: string[]): Promise<BrainMemoryRecord> {
  if (memoryIds.length === 0) throw new Error('请选择要晋升的记忆');
  const memories = (await Promise.all(memoryIds.map((id) => getBrainMemory(id)))).filter(
    (m): m is BrainMemoryRecord => Boolean(m)
  );
  if (memories.length === 0) throw new Error('目标记忆不存在');

  memories.sort((a, b) => {
    const fixedDiff = Number(isFixedMemory(b)) - Number(isFixedMemory(a));
    if (fixedDiff !== 0) return fixedDiff;
    return b.strength - a.strength;
  });

  const primary = memories[0];
  const mergedTags = Array.from(new Set(memories.flatMap((m) => m.tags))).slice(0, 12);
  const mergedDays = Array.from(new Set(memories.flatMap((m) => m.reinforced_days))).slice(-60);
  const totalUses = memories.reduce((sum, m) => sum + m.use_count, 0);

  const db = await getDb();
  const now = new Date().toISOString();

  await db.run(
    `UPDATE brain_memories
     SET project_key = '', project_name = '', project_root = '', scope = 'global', status = 'active',
         tags_json = ?, reinforced_days_json = ?, use_count = ?, is_user_edited = 1, updated_at = ?
     WHERE id = ?`,
    [JSON.stringify(mergedTags), JSON.stringify(mergedDays), totalUses, now, primary.id]
  );

  for (const other of memories.slice(1)) {
    await db.run(
      `UPDATE brain_memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?`,
      [primary.id, now, other.id]
    );
    await deleteFtsMemory(other.id).catch(() => {});
    void enqueueLakeSync({ entityType: 'memory', entityId: other.id, op: 'soft_delete', priority: 2, debounceSec: 0 });
  }

  const updated = (await getBrainMemory(primary.id))!;
  await upsertFtsMemory(updated).catch(() => {});
  void enqueueLakeSync({ entityType: 'memory', entityId: updated.id, op: 'upsert', priority: 2, debounceSec: 5 });
  return updated;
}

export async function detectPromotionSuggestions(): Promise<BrainPromotionSuggestion[]> {
  const active = await listBrainMemories({ status: 'active', limit: 300 });
  const suggestions: BrainPromotionSuggestion[] = [];

  // 1. 跨 ≥2 个项目重复 -> 建议升格为通用个人规则
  const projectMemories = active.filter((m) => m.project_key !== '');
  const visited = new Set<string>();
  for (let i = 0; i < projectMemories.length; i++) {
    const a = projectMemories[i];
    if (visited.has(a.id)) continue;
    const group = [a];
    const projects = new Set([a.project_name || a.project_key]);
    for (let j = i + 1; j < projectMemories.length; j++) {
      const b = projectMemories[j];
      if (visited.has(b.id) || b.project_key === a.project_key) continue;
      if (isMemoryAlike(a.text, b.text, 0.58)) {
        group.push(b);
        projects.add(b.project_name || b.project_key);
      }
    }
    if (projects.size >= 2) {
      group.forEach((m) => visited.add(m.id));
      suggestions.push({
        id: `global-${a.id}`,
        type: 'to_global',
        title: `在 ${projects.size} 个项目中反复出现，建议升格为通用规则`,
        reason: `涉及项目：${Array.from(projects).join('、')}`,
        memory_ids: group.map((m) => m.id),
        preview_text: a.text,
      });
    }
    if (suggestions.length >= 5) break;
  }

  // 2. 高频流程/决策 -> 建议沉淀为 L2 双链笔记
  const noteCandidates = active
    .filter(
      (m) =>
        !m.promoted_note_id &&
        (m.kind === 'procedure' || m.kind === 'episode' || m.kind === 'rule') &&
        (m.use_count >= 3 || m.text.length >= 120)
    )
    .sort((a, b) => b.use_count - a.use_count)
    .slice(0, 4);

  for (const mem of noteCandidates) {
    suggestions.push({
      id: `note-${mem.id}`,
      type: 'to_note',
      title: `高频${MEMORY_KIND_META[mem.kind].label}，建议沉淀为 L2 双链笔记`,
      reason: `已被召回 ${mem.use_count} 次 · ${mem.project_name || '通用'}`,
      memory_ids: [mem.id],
      preview_text: mem.text,
    });
  }

  return suggestions;
}

/** ===================== 外部生态一键导入（Magpie Memory / claude-mem） ===================== */

function parseYamlFrontMatter(raw: string): { meta: Record<string, string>; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw.trim() };
  const meta: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    meta[key] = val;
  }
  return { meta, body: m[2].trim() };
}

export async function importFromMagpieMemory(): Promise<{
  foundDir: string | null;
  imported: number;
  skipped: number;
}> {
  const home = os.homedir();
  const candidateDirs = [
    path.join(home, 'Library', 'Application Support', 'magpie', 'memory'),
    path.join(home, '.config', 'magpie', 'memory'),
    path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'magpie', 'memory'),
  ];

  let foundDir: string | null = null;
  for (const dir of candidateDirs) {
    try {
      const st = await fs.stat(dir);
      if (st.isDirectory()) {
        foundDir = dir;
        break;
      }
    } catch {}
  }

  if (!foundDir) {
    return { foundDir: null, imported: 0, skipped: 0 };
  }

  const entries = await fs.readdir(foundDir);
  const mdFiles = entries.filter((f) => f.endsWith('.md'));
  let imported = 0;
  let skipped = 0;

  for (const file of mdFiles.slice(0, 500)) {
    try {
      const raw = await fs.readFile(path.join(foundDir, file), 'utf8');
      const { meta, body } = parseYamlFrontMatter(raw);
      if (!body || meta.status === 'archived' || meta.status === 'superseded') {
        skipped++;
        continue;
      }
      const kind = VALID_KINDS.has(meta.kind as MemoryKind) ? (meta.kind as MemoryKind) : 'fact';
      const rawScope = meta.scope || 'global';
      const projectKey = rawScope.startsWith('project:') ? rawScope.slice('project:'.length) : '';
      const scope: MemoryScope = projectKey
        ? 'project'
        : rawScope.startsWith('agent:')
        ? 'agent'
        : 'global';

      const res = await saveBrainMemory({
        text: redactHardSecrets(body.slice(0, 1200)).text,
        why: meta.why || '',
        kind,
        scope,
        projectKey,
        tags: ['magpie-import'],
        origin: 'imported',
        status: meta.status === 'candidate' ? 'candidate' : 'active',
        isPinned: meta.pinned === 'true',
      });
      if (res.action === 'created') imported++;
      else skipped++;
    } catch {
      skipped++;
    }
  }

  return { foundDir, imported, skipped };
}

export async function importFromClaudeMem(): Promise<{
  foundDb: string | null;
  imported: number;
  skipped: number;
}> {
  const home = os.homedir();
  const dataDir = process.env.CLAUDE_MEM_DATA_DIR || path.join(home, '.claude-mem');
  const dbFile = path.join(dataDir, 'claude-mem.db');

  try {
    const st = await fs.stat(dbFile);
    if (!st.isFile()) return { foundDb: null, imported: 0, skipped: 0 };
  } catch {
    return { foundDb: null, imported: 0, skipped: 0 };
  }

  const sqlite3 = (await import('sqlite3')).default;
  const { open } = await import('sqlite');
  let conn;
  let imported = 0;
  let skipped = 0;

  try {
    conn = await open({
      filename: dbFile,
      driver: sqlite3.Database,
      mode: sqlite3.OPEN_READONLY,
    });

    const rows = (await conn.all(
      `SELECT title, narrative, facts, subtitle, type, project FROM observations ORDER BY created_at_epoch DESC LIMIT 300`
    )) as Array<Record<string, unknown>>;

    for (const r of rows) {
      const title = String(r.title || '').trim();
      const body = String(r.narrative || r.facts || r.subtitle || '').trim();
      const text = redactHardSecrets([title, body].filter(Boolean).join('：').slice(0, 1200)).text;
      if (!text) {
        skipped++;
        continue;
      }
      const obsType = String(r.type || '').toLowerCase();
      const kind: MemoryKind = ['decision', 'bugfix', 'feature', 'change', 'refactor'].includes(
        obsType
      )
        ? 'episode'
        : 'fact';
      const proj = String(r.project || '').trim();
      const projectKey = proj ? `dir:${proj.toLowerCase()}` : '';

      const res = await saveBrainMemory({
        text,
        kind,
        scope: proj ? 'project' : 'global',
        projectKey,
        projectName: proj,
        tags: ['claude-mem', ...(obsType ? [obsType] : [])],
        origin: 'imported',
        status: 'active',
      });
      if (res.action === 'created') imported++;
      else skipped++;
    }
  } catch {
    // Table structure may differ or db locked
  } finally {
    if (conn) {
      try {
        await conn.close();
      } catch {}
    }
  }

  return { foundDb: dbFile, imported, skipped };
}
