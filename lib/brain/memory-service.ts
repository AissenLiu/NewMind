import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { createNote, ensureFolderPath } from '@/lib/services/notes';
import {
  GLOBAL_DEFAULT_KINDS,
  HIGH_AUTHORITY_KINDS,
  MEMORY_KIND_META,
  type BrainMemoryRecord,
  type BrainPromotionSuggestion,
  type BrainSpaceKind,
  type BrainSpaceRecord,
  type MemoryKind,
  type MemoryOrigin,
  type MemoryScope,
  type MemorySourceLayer,
  type MemoryStatus,
} from '@/lib/brain/types';
import {
  computeMemoryStrength,
  isMemoryAlike,
  normalizeMemoryText,
  scoreTextMatch,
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

  return {
    id: String(row.id),
    space_key: String(row.space_key || 'global'),
    kind: (VALID_KINDS.has(row.kind as MemoryKind) ? row.kind : 'fact') as MemoryKind,
    scope: (row.scope === 'global' || row.scope === 'agent' ? row.scope : 'project') as MemoryScope,
    agent_id: row.agent_id ? String(row.agent_id) : null,
    text: String(row.text || ''),
    why: String(row.why || ''),
    tags: safeParseArray<string>(row.tags_json),
    origin: (row.origin || 'user') as MemoryOrigin,
    status: (row.status || 'active') as MemoryStatus,
    is_pinned: Boolean(row.is_pinned),
    is_user_edited: Boolean(row.is_user_edited),
    source_layer: inferredSourceLayer,
    source_ref_id: row.source_ref_id ? String(row.source_ref_id) : row.source_session_id ? String(row.source_session_id) : null,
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

export function isFixedMemory(mem: Pick<BrainMemoryRecord, 'is_pinned' | 'is_user_edited' | 'origin'>): boolean {
  return mem.is_pinned || mem.is_user_edited || mem.origin === 'user';
}

/** ===================== Spaces (全局自我 + 项目/领域空间) ===================== */

export async function listBrainSpaces(): Promise<BrainSpaceRecord[]> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT s.*,
      (SELECT COUNT(*) FROM brain_memories m WHERE m.space_key = s.space_key AND m.status = 'active') AS memory_count,
      (SELECT COUNT(*) FROM brain_memories m WHERE m.space_key = s.space_key AND m.status = 'candidate') AS candidate_count,
      (SELECT COUNT(*) FROM agent_sessions a WHERE a.space_key = s.space_key) AS session_count
     FROM brain_spaces s
     ORDER BY CASE WHEN s.kind = 'global' THEN 0 ELSE 1 END, s.updated_at DESC`
  )) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    space_key: String(r.space_key),
    name: String(r.name),
    description: String(r.description || ''),
    kind: (r.kind || 'project') as BrainSpaceKind,
    root_paths: safeParseArray<string>(r.root_paths_json),
    linked_kb_ids: safeParseArray<string>(r.linked_kb_ids_json),
    linked_folder_ids: safeParseArray<string>(r.linked_folder_ids_json),
    created_at: String(r.created_at || ''),
    updated_at: String(r.updated_at || ''),
    memory_count: Number(r.memory_count || 0),
    candidate_count: Number(r.candidate_count || 0),
    session_count: Number(r.session_count || 0),
  }));
}

export async function createBrainSpace(input: {
  name: string;
  description?: string;
  kind?: 'project' | 'domain';
  spaceKey?: string;
  rootPaths?: string[];
  linkedKbIds?: string[];
  linkedFolderIds?: string[];
}): Promise<BrainSpaceRecord> {
  const name = input.name.trim();
  if (!name) throw new Error('空间名称不能为空');

  const db = await getDb();
  const kind: BrainSpaceKind = input.kind === 'domain' ? 'domain' : 'project';
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-|-$/g, '') || randomUUID().slice(0, 8);
  const spaceKey = (input.spaceKey || `${kind}:${slug}`).trim();
  const id = randomUUID();
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO brain_spaces
     (id, space_key, name, description, kind, root_paths_json, linked_kb_ids_json, linked_folder_ids_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      spaceKey,
      name,
      (input.description || '').trim(),
      kind,
      JSON.stringify(input.rootPaths ?? []),
      JSON.stringify(input.linkedKbIds ?? []),
      JSON.stringify(input.linkedFolderIds ?? []),
      now,
      now,
    ]
  );

  const all = await listBrainSpaces();
  return all.find((s) => s.id === id)!;
}

export async function updateBrainSpace(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    root_paths: string[];
    linked_kb_ids: string[];
    linked_folder_ids: string[];
  }>
): Promise<BrainSpaceRecord | null> {
  const db = await getDb();
  const existing = (await db.get(`SELECT * FROM brain_spaces WHERE id = ?`, [id])) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return null;

  const now = new Date().toISOString();
  await db.run(
    `UPDATE brain_spaces
     SET name = ?, description = ?, root_paths_json = ?, linked_kb_ids_json = ?, linked_folder_ids_json = ?, updated_at = ?
     WHERE id = ?`,
    [
      patch.name?.trim() || String(existing.name),
      patch.description !== undefined ? patch.description.trim() : String(existing.description || ''),
      patch.root_paths !== undefined
        ? JSON.stringify(patch.root_paths)
        : String(existing.root_paths_json || '[]'),
      patch.linked_kb_ids !== undefined
        ? JSON.stringify(patch.linked_kb_ids)
        : String(existing.linked_kb_ids_json || '[]'),
      patch.linked_folder_ids !== undefined
        ? JSON.stringify(patch.linked_folder_ids)
        : String(existing.linked_folder_ids_json || '[]'),
      now,
      id,
    ]
  );

  const all = await listBrainSpaces();
  return all.find((s) => s.id === id) ?? null;
}

export async function deleteBrainSpace(id: string): Promise<boolean> {
  const db = await getDb();
  const existing = (await db.get(`SELECT space_key, kind FROM brain_spaces WHERE id = ?`, [id])) as
    | { space_key: string; kind: string }
    | undefined;
  if (!existing || existing.kind === 'global') return false;

  // Move orphaned memories back to global so deleting a space never loses user knowledge
  await db.run(
    `UPDATE brain_memories SET space_key = 'global', scope = 'global' WHERE space_key = ?`,
    [existing.space_key]
  );
  await db.run(`UPDATE agent_sessions SET space_key = 'global' WHERE space_key = ?`, [
    existing.space_key,
  ]);
  await db.run(`DELETE FROM brain_spaces WHERE id = ?`, [id]);
  return true;
}

/** ===================== Memories (分级治理、强化衰减、跨层晋升) ===================== */

export async function listBrainMemories(options: {
  spaceKey?: string;
  kind?: MemoryKind | 'all';
  status?: MemoryStatus | 'all';
  query?: string;
  limit?: number;
} = {}): Promise<BrainMemoryRecord[]> {
  const db = await getDb();
  const where: string[] = [];
  const params: unknown[] = [];

  if (options.spaceKey && options.spaceKey !== 'all') {
    where.push('space_key = ?');
    params.push(options.spaceKey);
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

  const limit = Math.min(500, Math.max(1, options.limit ?? 200));
  const rows = (await db.all(
    `SELECT * FROM brain_memories
     ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY is_pinned DESC, updated_at DESC
     LIMIT ?`,
    [...params, limit]
  )) as Array<Record<string, unknown>>;

  let items = rows.map(hydrateMemoryRow);

  if (options.query && options.query.trim()) {
    const q = options.query.trim();
    items = items
      .map((item) => {
        const hay = `${item.text} ${item.why} ${item.tags.join(' ')}`;
        const score = scoreTextMatch(q, hay);
        return { item, score };
      })
      .filter((x) => x.score > 0.12)
      .sort((a, b) => b.score * (b.item.is_pinned ? 1.25 : 1) - a.score * (a.item.is_pinned ? 1.25 : 1))
      .map((x) => x.item);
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

export async function isDismissedText(text: string, spaceKey: string): Promise<boolean> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT text FROM brain_dismissed
     WHERE space_key = 'global' OR space_key = ?
     ORDER BY created_at DESC LIMIT 200`,
    [spaceKey]
  )) as Array<{ text: string }>;

  return rows.some((r) => isMemoryAlike(text, r.text, 0.6));
}

export async function listRecentDismissed(spaceKey: string, limit = 30): Promise<string[]> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT text FROM brain_dismissed
     WHERE space_key = 'global' OR space_key = ?
     ORDER BY created_at DESC LIMIT ?`,
    [spaceKey, limit]
  )) as Array<{ text: string }>;
  return rows.map((r) => r.text);
}

export async function saveBrainMemory(input: {
  text: string;
  kind?: MemoryKind;
  scope?: MemoryScope;
  spaceKey?: string;
  agentId?: string | null;
  why?: string;
  tags?: string[];
  origin?: MemoryOrigin;
  status?: MemoryStatus;
  isPinned?: boolean;
  sourceLayer?: MemorySourceLayer;
  sourceRefId?: string | null;
  sourceTitle?: string;
  sourceSessionId?: string | null;
  sourceExcerpt?: string;
}): Promise<{ memory: BrainMemoryRecord; action: 'created' | 'reinforced' | 'skipped_dismissed' }> {
  const text = input.text.trim();
  if (!text) throw new Error('记忆内容不能为空');
  if (text.length > 1200) throw new Error('单条原子记忆过长（建议不超过 1200 字），长文建议沉淀为笔记');

  const kind: MemoryKind = input.kind && VALID_KINDS.has(input.kind) ? input.kind : 'fact';
  const origin: MemoryOrigin = input.origin ?? 'user';

  // Determine default scope & space following kind semantics
  let scope: MemoryScope = input.scope ?? (GLOBAL_DEFAULT_KINDS.has(kind) ? 'global' : 'project');
  let spaceKey = (input.spaceKey || '').trim();
  if (scope === 'global' || !spaceKey) {
    spaceKey = 'global';
    if (!input.scope) scope = 'global';
  }

  // Respect dismissed blacklist for automatic distillation
  if (origin === 'distilled') {
    if (await isDismissedText(text, spaceKey)) {
      const dummy = hydrateMemoryRow({
        id: '',
        space_key: spaceKey,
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

  // Ensure space exists if not global
  if (spaceKey !== 'global') {
    const sp = await db.get(`SELECT id FROM brain_spaces WHERE space_key = ?`, [spaceKey]);
    if (!sp) {
      const displayName = spaceKey.split('/').pop()?.replace(/^project:dir:/, '') || spaceKey;
      await db.run(
        `INSERT OR IGNORE INTO brain_spaces (id, space_key, name, kind, created_at, updated_at)
         VALUES (?, ?, ?, 'project', ?, ?)`,
        [randomUUID(), spaceKey, displayName, now, now]
      );
    }
  }

  // Check duplicate / reinforcement in same space
  const existingRows = (await db.all(
    `SELECT * FROM brain_memories
     WHERE space_key = ? AND status IN ('active', 'candidate')
     ORDER BY updated_at DESC LIMIT 300`,
    [spaceKey]
  )) as Array<Record<string, unknown>>;

  for (const row of existingRows) {
    const existing = hydrateMemoryRow(row);
    if (isMemoryAlike(text, existing.text, 0.72)) {
      const days = Array.from(new Set([...existing.reinforced_days, today])).slice(-60);
      // Second distinct conversation confirms a candidate!
      const shouldPromoteCandidate =
        existing.status === 'candidate' &&
        input.sourceSessionId &&
        existing.source_session_id &&
        input.sourceSessionId !== existing.source_session_id;

      const nextStatus: MemoryStatus = shouldPromoteCandidate ? 'active' : existing.status;
      // Never overwrite user-fixed text from agent/distill save
      const nextText =
        origin === 'user' || !isFixedMemory(existing) ? existing.text : existing.text;
      const mergedTags = Array.from(
        new Set([...existing.tags, ...(input.tags ?? []).map((t) => t.trim()).filter(Boolean)])
      ).slice(0, 12);

      await db.run(
        `UPDATE brain_memories
         SET status = ?, text = ?, tags_json = ?, reinforced_days_json = ?,
             use_count = use_count + 1, last_used_at = ?, updated_at = ?
         WHERE id = ?`,
        [nextStatus, nextText, JSON.stringify(mergedTags), JSON.stringify(days), now, now, existing.id]
      );

      const refreshed = (await getBrainMemory(existing.id))!;
      return { memory: refreshed, action: 'reinforced' };
    }
  }

  // Tiered governance for newly created memories:
  // - User & imported & explicit agent saves -> active immediately
  // - Distilled high-authority (profile / preference / rule) -> candidate (Inbox for human approval)
  // - Distilled low-risk (fact / episode / reference / procedure) -> active immediately with provenance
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
     (id, space_key, kind, scope, agent_id, text, why, tags_json, origin, status,
      is_pinned, is_user_edited, source_layer, source_ref_id, source_title, source_session_id, source_excerpt, use_count, reinforced_days_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      id,
      spaceKey,
      kind,
      scope,
      input.agentId ?? null,
      text,
      (input.why || '').trim().slice(0, 400),
      JSON.stringify(cleanTags),
      origin,
      status,
      input.isPinned ? 1 : 0,
      origin === 'user' ? 1 : 0,
      resolvedSourceLayer,
      input.sourceRefId ?? input.sourceSessionId ?? null,
      (input.sourceTitle || '').trim().slice(0, 140),
      input.sourceSessionId ?? null,
      (input.sourceExcerpt || '').slice(0, 500),
      JSON.stringify([today]),
      now,
      now,
    ]
  );

  const created = (await getBrainMemory(id))!;
  return { memory: created, action: 'created' };
}

export async function updateBrainMemory(
  id: string,
  patch: Partial<{
    text: string;
    why: string;
    kind: MemoryKind;
    scope: MemoryScope;
    space_key: string;
    tags: string[];
    status: MemoryStatus;
    is_pinned: boolean;
  }>,
  actor: 'user' | 'system' = 'user'
): Promise<BrainMemoryRecord | null> {
  const existing = await getBrainMemory(id);
  if (!existing) return null;

  const db = await getDb();
  const now = new Date().toISOString();

  // If user discards a candidate memory -> record in dismissed blacklist
  if (
    actor === 'user' &&
    existing.status === 'candidate' &&
    patch.status === 'archived'
  ) {
    await db.run(
      `INSERT INTO brain_dismissed (id, space_key, text, norm_text, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [randomUUID(), existing.space_key, existing.text, normalizeMemoryText(existing.text), now]
    );
  }

  const nextText = patch.text !== undefined ? patch.text.trim() : existing.text;
  if (!nextText) throw new Error('记忆内容不能为空');
  const nextKind = patch.kind && VALID_KINDS.has(patch.kind) ? patch.kind : existing.kind;
  const nextSpace = patch.space_key !== undefined ? patch.space_key.trim() || 'global' : existing.space_key;
  const nextScope =
    patch.scope !== undefined
      ? patch.scope
      : nextSpace === 'global'
      ? 'global'
      : 'project';

  const markUserEdited =
    actor === 'user' && (patch.text !== undefined || patch.why !== undefined || patch.status === 'active');

  await db.run(
    `UPDATE brain_memories
     SET text = ?, why = ?, kind = ?, scope = ?, space_key = ?,
         tags_json = ?, status = ?, is_pinned = ?,
         is_user_edited = CASE WHEN ? = 1 THEN 1 ELSE is_user_edited END,
         updated_at = ?
     WHERE id = ?`,
    [
      nextText,
      patch.why !== undefined ? patch.why.trim() : existing.why,
      nextKind,
      nextScope,
      nextSpace,
      patch.tags !== undefined ? JSON.stringify(patch.tags) : JSON.stringify(existing.tags),
      patch.status ?? existing.status,
      (patch.is_pinned ?? existing.is_pinned) ? 1 : 0,
      markUserEdited ? 1 : 0,
      now,
      id,
    ]
  );

  return getBrainMemory(id);
}

export async function deleteBrainMemory(id: string, recordDismissed = false): Promise<boolean> {
  const existing = await getBrainMemory(id);
  if (!existing) return false;
  const db = await getDb();
  if (recordDismissed || existing.status === 'candidate') {
    await db.run(
      `INSERT INTO brain_dismissed (id, space_key, text, norm_text, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        existing.space_key,
        existing.text,
        normalizeMemoryText(existing.text),
        new Date().toISOString(),
      ]
    );
  }
  await db.run(`DELETE FROM brain_memories WHERE id = ?`, [id]);
  return true;
}

/** 记录被召回命中（每日最多强化一次，不改写用户文本） */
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
  const tagLine = mem.tags.length > 0 ? mem.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ') : '#AI中枢沉淀';

  const content = [
    `# ${shortTitle}`,
    '',
    `> 由 NewMind L5 中枢大脑跨层晋升沉淀 · 类型：${kindMeta.label} · 归属空间：\`${mem.space_key}\``,
    '',
    '## 核心结论',
    '',
    mem.text,
    ...(mem.why ? ['', '## 背景与原因', '', mem.why] : []),
    ...(mem.source_excerpt ? ['', '## 原始对话摘录', '', `> ${mem.source_excerpt}`] : []),
    '',
    tagLine,
  ].join('\n');

  const note = await createNote({
    title: noteTitle,
    content,
    folder_id: folderId,
  });

  const db = await getDb();
  await db.run(
    `UPDATE brain_memories SET promoted_note_id = ?, updated_at = ? WHERE id = ?`,
    [note.id, new Date().toISOString(), mem.id]
  );

  return {
    memory: (await getBrainMemory(mem.id))!,
    noteId: note.id,
    noteTitle: note.title,
  };
}

/** 跨层晋升：将多项目重复记忆合并升格为全局记忆 */
export async function promoteMemoriesToGlobal(memoryIds: string[]): Promise<BrainMemoryRecord> {
  if (memoryIds.length === 0) throw new Error('请选择要晋升的记忆');
  const memories = (await Promise.all(memoryIds.map((id) => getBrainMemory(id)))).filter(
    (m): m is BrainMemoryRecord => Boolean(m)
  );
  if (memories.length === 0) throw new Error('目标记忆不存在');

  // Keep user-fixed or strongest memory as canonical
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
     SET space_key = 'global', scope = 'global', status = 'active',
         tags_json = ?, reinforced_days_json = ?, use_count = ?, is_user_edited = 1, updated_at = ?
     WHERE id = ?`,
    [JSON.stringify(mergedTags), JSON.stringify(mergedDays), totalUses, now, primary.id]
  );

  for (const other of memories.slice(1)) {
    await db.run(
      `UPDATE brain_memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?`,
      [primary.id, now, other.id]
    );
  }

  return (await getBrainMemory(primary.id))!;
}

/** 检测跨层晋升建议（参考 Magpie Promotion：跨 ≥2 项目重复 -> 建议升全局；高频流程/决策 -> 建议转 L2 笔记） */
export async function detectPromotionSuggestions(): Promise<BrainPromotionSuggestion[]> {
  const active = await listBrainMemories({ status: 'active', limit: 300 });
  const suggestions: BrainPromotionSuggestion[] = [];

  // 1. Cross-project duplicates -> suggest promoting to global
  const projectMemories = active.filter((m) => m.space_key !== 'global');
  const visited = new Set<string>();
  for (let i = 0; i < projectMemories.length; i++) {
    const a = projectMemories[i];
    if (visited.has(a.id)) continue;
    const group = [a];
    const spaces = new Set([a.space_key]);
    for (let j = i + 1; j < projectMemories.length; j++) {
      const b = projectMemories[j];
      if (visited.has(b.id) || b.space_key === a.space_key) continue;
      if (isMemoryAlike(a.text, b.text, 0.58)) {
        group.push(b);
        spaces.add(b.space_key);
      }
    }
    if (spaces.size >= 2) {
      group.forEach((m) => visited.add(m.id));
      suggestions.push({
        id: `global-${a.id}`,
        type: 'to_global',
        title: `在 ${spaces.size} 个项目中反复出现，建议晋升为全局规则`,
        reason: `涉及空间：${Array.from(spaces).map((s) => s.replace(/^project:/, '')).join('、')}`,
        memory_ids: group.map((m) => m.id),
        preview_text: a.text,
      });
    }
    if (suggestions.length >= 5) break;
  }

  // 2. High-use procedures/episodes not yet promoted -> suggest promoting to L2 Note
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
      reason: `已被召回 ${mem.use_count} 次 · 归属 ${mem.space_key}`,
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
      const spaceKey = rawScope.startsWith('project:') ? rawScope : 'global';
      const scope: MemoryScope = rawScope.startsWith('project:')
        ? 'project'
        : rawScope.startsWith('agent:')
        ? 'agent'
        : 'global';

      const res = await saveBrainMemory({
        text: body.slice(0, 1200),
        why: meta.why || '',
        kind,
        scope,
        spaceKey,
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
      const text = [title, body].filter(Boolean).join('：').slice(0, 1200);
      if (!text) {
        skipped++;
        continue;
      }
      const obsType = String(r.type || '').toLowerCase();
      const kind: MemoryKind = ['decision', 'bugfix', 'feature', 'change', 'refactor'].includes(obsType)
        ? 'episode'
        : 'fact';
      const proj = String(r.project || '').trim();
      const spaceKey = proj ? `project:dir:${proj.toLowerCase()}` : 'global';

      const res = await saveBrainMemory({
        text,
        kind,
        scope: proj ? 'project' : 'global',
        spaceKey,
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
