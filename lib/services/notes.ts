import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDb, getNoteAssetsDir } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import {
  buildFolderPathMap,
  countNoteWords,
  extractNoteTags,
  extractWikilinks,
  formatLocalDateYmd,
  normalizeFolderName,
  normalizeNoteTitle,
  sortNotes,
  type NoteBacklink,
  type NoteDetail,
  type NoteFolder,
  type NoteGraphData,
  type NoteGraphEdge,
  type NoteGraphNode,
  type NoteOutgoingLink,
  type NoteRecord,
  type NoteTagCount,
} from '@/lib/notes';
import { formatTaskGroupDate, parseTaskGroupDate } from '@/lib/taskDates';
import { deleteFtsNote, upsertFtsNote } from '@/lib/brain/fts';
import { enqueueLakeSync } from '@/lib/brain/lake-sync';

type FolderRow = {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  is_expanded: number | boolean;
  created_at: string;
  updated_at: string;
};

type NoteRow = {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  is_pinned: number | boolean;
  is_daily: number | boolean;
  daily_date: string | null;
  word_count: number;
  created_at: string;
  updated_at: string;
};

function mapFolderRow(row: FolderRow): NoteFolder {
  return {
    id: String(row.id),
    name: String(row.name),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    sort_order: Number(row.sort_order ?? 0),
    is_expanded: Boolean(row.is_expanded),
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

function mapNoteRow(row: NoteRow, tags: string[] = []): NoteRecord {
  return {
    id: String(row.id),
    title: String(row.title ?? '未命名笔记'),
    content: String(row.content ?? ''),
    folder_id: row.folder_id ? String(row.folder_id) : null,
    is_pinned: Boolean(row.is_pinned),
    is_daily: Boolean(row.is_daily),
    daily_date: row.daily_date ? String(row.daily_date) : null,
    word_count: Number(row.word_count ?? countNoteWords(String(row.content ?? ''))),
    tags,
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

async function getTagsMapForNotes(noteIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (noteIds.length === 0) return map;
  const db = await getDb();
  const placeholders = noteIds.map(() => '?').join(', ');
  const rows = (await db.all(
    `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders}) ORDER BY tag ASC`,
    noteIds
  )) as Array<{ note_id: string; tag: string }>;

  for (const row of rows) {
    const list = map.get(row.note_id) ?? [];
    list.push(row.tag);
    map.set(row.note_id, list);
  }
  return map;
}

async function syncNoteIndexes(noteId: string, content: string): Promise<string[]> {
  const db = await getDb();
  const tags = extractNoteTags(content);
  const wikilinks = extractWikilinks(content);

  await db.run('DELETE FROM note_tags WHERE note_id = ?', [noteId]);
  for (const tag of tags) {
    await db.run('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)', [noteId, tag]);
  }

  await db.run('DELETE FROM note_links WHERE source_id = ?', [noteId]);
  if (wikilinks.length > 0) {
    const allNotes = (await db.all('SELECT id, title FROM notes')) as Array<{
      id: string;
      title: string;
    }>;
    const titleToId = new Map<string, string>();
    for (const row of allNotes) {
      titleToId.set(row.title.toLowerCase(), row.id);
    }

    for (const link of wikilinks) {
      const targetId = titleToId.get(link.targetTitle.toLowerCase()) ?? null;
      if (targetId === noteId) continue;
      await db.run(
        `INSERT INTO note_links (source_id, target_id, target_title, context_snippet)
         VALUES (?, ?, ?, ?)`,
        [noteId, targetId, link.targetTitle, link.contextSnippet]
      );
    }
  }

  return tags;
}

async function resolveIncomingLinksForTitle(noteId: string, title: string) {
  const db = await getDb();
  await db.run(
    `UPDATE note_links
     SET target_id = ?
     WHERE target_id IS NULL AND LOWER(target_title) = LOWER(?) AND source_id != ?`,
    [noteId, title, noteId]
  );
}

/**
 * When a note is renamed, update `[[OldTitle]]` references across other notes
 * so backlinks never silently break (Obsidian auto-update internal links).
 */
async function rewriteWikilinksOnRename(noteId: string, oldTitle: string, newTitle: string) {
  if (!oldTitle || !newTitle || oldTitle.toLowerCase() === newTitle.toLowerCase()) return;
  const db = await getDb();
  const referencing = (await db.all(
    `SELECT DISTINCT n.id, n.content
     FROM note_links l
     JOIN notes n ON n.id = l.source_id
     WHERE l.target_id = ? OR LOWER(l.target_title) = LOWER(?)`,
    [noteId, oldTitle]
  )) as Array<{ id: string; content: string }>;

  const escaped = oldTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<!!)\\[\\[${escaped}((?:#[^[\\]|]+)?(?:\\|[^[\\]]+)?)\\]\\]`, 'gi');
  const now = new Date().toISOString();

  for (const row of referencing) {
    if (row.id === noteId) continue;
    const updatedContent = row.content.replace(re, `[[${newTitle}$1]]`);
    if (updatedContent !== row.content) {
      await db.run('UPDATE notes SET content = ?, word_count = ?, updated_at = ? WHERE id = ?', [
        updatedContent,
        countNoteWords(updatedContent),
        now,
        row.id,
      ]);
      await syncNoteIndexes(row.id, updatedContent);
    }
  }

  // Also re-resolve any remaining unresolved links pointing to newTitle
  await db.run(
    `UPDATE note_links
     SET target_id = ?
     WHERE LOWER(target_title) = LOWER(?) AND source_id != ?`,
    [noteId, newTitle, noteId]
  );
}

// ==================== Folders ====================

export async function listNoteFolders(): Promise<NoteFolder[]> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT id, name, parent_id, sort_order, is_expanded, created_at, updated_at
     FROM note_folders
     ORDER BY sort_order ASC, name COLLATE NOCASE ASC`
  )) as FolderRow[];
  return rows.map(mapFolderRow);
}

export async function createNoteFolder(input: {
  name: string;
  parent_id?: string | null;
}): Promise<NoteFolder> {
  const db = await getDb();
  const now = new Date().toISOString();
  const id = randomUUID();
  const name = normalizeFolderName(input.name);
  let parentId: string | null = input.parent_id ? String(input.parent_id) : null;

  if (parentId) {
    const parent = await db.get('SELECT id FROM note_folders WHERE id = ?', [parentId]);
    if (!parent) parentId = null;
  }

  const maxOrder = await db.get<{ max_order: number | null }>(
    `SELECT MAX(sort_order) AS max_order FROM note_folders WHERE ${
      parentId ? 'parent_id = ?' : 'parent_id IS NULL'
    }`,
    parentId ? [parentId] : []
  );
  const sortOrder = (maxOrder?.max_order ?? -1) + 1;

  await db.run(
    `INSERT INTO note_folders (id, name, parent_id, sort_order, is_expanded, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
    [id, name, parentId, sortOrder, now, now]
  );

  return {
    id,
    name,
    parent_id: parentId,
    sort_order: sortOrder,
    is_expanded: true,
    created_at: now,
    updated_at: now,
  };
}

async function isDescendantFolder(folderId: string, candidateParentId: string): Promise<boolean> {
  if (folderId === candidateParentId) return true;
  const folders = await listNoteFolders();
  const byId = new Map(folders.map((f) => [f.id, f]));
  const visited = new Set<string>();
  let cur = byId.get(candidateParentId);
  while (cur && !visited.has(cur.id)) {
    if (cur.id === folderId) return true;
    visited.add(cur.id);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return false;
}

export async function updateNoteFolder(
  id: string,
  patch: {
    name?: string;
    parent_id?: string | null;
    sort_order?: number;
    is_expanded?: boolean;
  }
): Promise<NoteFolder | null> {
  const db = await getDb();
  const existing = (await db.get(
    `SELECT id, name, parent_id, sort_order, is_expanded, created_at, updated_at
     FROM note_folders WHERE id = ?`,
    [id]
  )) as FolderRow | undefined;
  if (!existing) return null;

  const name = patch.name !== undefined ? normalizeFolderName(patch.name) : existing.name;
  let parentId = existing.parent_id;
  if (patch.parent_id !== undefined) {
    if (patch.parent_id === null || patch.parent_id === '') {
      parentId = null;
    } else {
      const targetParent = String(patch.parent_id);
      if (await isDescendantFolder(id, targetParent)) {
        throw new Error('不能将文件夹移动到自身或子文件夹内');
      }
      const exists = await db.get('SELECT id FROM note_folders WHERE id = ?', [targetParent]);
      if (!exists) throw new Error('目标父文件夹不存在');
      parentId = targetParent;
    }
  }
  const sortOrder =
    patch.sort_order !== undefined && Number.isFinite(patch.sort_order)
      ? Math.trunc(patch.sort_order)
      : existing.sort_order;
  const isExpanded =
    patch.is_expanded !== undefined ? Boolean(patch.is_expanded) : Boolean(existing.is_expanded);
  const updatedAt = new Date().toISOString();

  await db.run(
    `UPDATE note_folders
     SET name = ?, parent_id = ?, sort_order = ?, is_expanded = ?, updated_at = ?
     WHERE id = ?`,
    [name, parentId, sortOrder, isExpanded ? 1 : 0, updatedAt, id]
  );

  return {
    id,
    name,
    parent_id: parentId,
    sort_order: sortOrder,
    is_expanded: isExpanded,
    created_at: existing.created_at,
    updated_at: updatedAt,
  };
}

export async function deleteNoteFolder(
  id: string,
  options: { deleteNotes?: boolean } = {}
): Promise<boolean> {
  const db = await getDb();
  const existing = (await db.get('SELECT id, parent_id FROM note_folders WHERE id = ?', [id])) as
    | { id: string; parent_id: string | null }
    | undefined;
  if (!existing) return false;

  if (options.deleteNotes) {
    // Collect folder and all descendants
    const allFolders = await listNoteFolders();
    const toDelete = new Set<string>([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of allFolders) {
        if (f.parent_id && toDelete.has(f.parent_id) && !toDelete.has(f.id)) {
          toDelete.add(f.id);
          changed = true;
        }
      }
    }
    const folderIds = Array.from(toDelete);
    const placeholders = folderIds.map(() => '?').join(', ');
    const notesInFolders = (await db.all(
      `SELECT id FROM notes WHERE folder_id IN (${placeholders})`,
      folderIds
    )) as Array<{ id: string }>;

    for (const n of notesInFolders) {
      await deleteNote(n.id);
    }
    await db.run(`DELETE FROM note_folders WHERE id IN (${placeholders})`, folderIds);
  } else {
    // Move child folders and notes up to parent folder (safe non-destructive delete)
    const now = new Date().toISOString();
    await db.run('UPDATE note_folders SET parent_id = ?, updated_at = ? WHERE parent_id = ?', [
      existing.parent_id,
      now,
      id,
    ]);
    await db.run('UPDATE notes SET folder_id = ?, updated_at = ? WHERE folder_id = ?', [
      existing.parent_id,
      now,
      id,
    ]);
    await db.run('DELETE FROM note_folders WHERE id = ?', [id]);
  }

  return true;
}

export async function ensureFolderPath(segments: string[]): Promise<string | null> {
  const cleaned = segments.map((s) => s.trim()).filter(Boolean);
  if (cleaned.length === 0) return null;

  const db = await getDb();
  let parentId: string | null = null;

  for (const rawName of cleaned) {
    const name = normalizeFolderName(rawName);
    const existing = (await db.get(
      `SELECT id FROM note_folders WHERE LOWER(name) = LOWER(?) AND ${
        parentId ? 'parent_id = ?' : 'parent_id IS NULL'
      }`,
      parentId ? [name, parentId] : [name]
    )) as { id: string } | undefined;

    if (existing) {
      parentId = existing.id;
    } else {
      const created = await createNoteFolder({ name, parent_id: parentId });
      parentId = created.id;
    }
  }

  return parentId;
}

// ==================== Notes ====================

function normalizeLimit(value: unknown, fallback: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(1, Math.min(500, Math.trunc(parsed)));
}

export async function listNotes(
  query: {
    keyword?: string;
    folderId?: string | null;
    tag?: string;
    pinnedOnly?: boolean;
    limit?: number;
  } = {}
): Promise<NoteRecord[]> {
  const db = await getDb();
  const keyword = query.keyword?.trim();
  const tag = query.tag?.trim().replace(/^#+/, '');
  const params: Array<string | number> = [];
  const clauses: string[] = [];

  if (keyword) {
    clauses.push(
      `(n.title LIKE ? OR n.content LIKE ? OR EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id AND t.tag LIKE ?))`
    );
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  if (query.folderId === 'root') {
    clauses.push('n.folder_id IS NULL');
  } else if (typeof query.folderId === 'string' && query.folderId.trim()) {
    clauses.push('n.folder_id = ?');
    params.push(query.folderId.trim());
  }

  if (tag) {
    clauses.push(
      `EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id AND (t.tag = ? OR t.tag LIKE ?))`
    );
    params.push(tag, `${tag}/%`);
  }

  if (query.pinnedOnly) {
    clauses.push('n.is_pinned = 1');
  }

  const sql = `
    SELECT n.id, n.title, n.content, n.folder_id, n.is_pinned, n.is_daily, n.daily_date, n.word_count, n.created_at, n.updated_at
    FROM notes n
    ${clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY n.is_pinned DESC, n.updated_at DESC
  `;

  const rows = (await db.all(sql, params)) as NoteRow[];
  const tagsMap = await getTagsMapForNotes(rows.map((r) => r.id));
  const mapped = rows.map((row) => mapNoteRow(row, tagsMap.get(row.id) ?? []));
  const limit = query.limit !== undefined ? normalizeLimit(query.limit, 200) : mapped.length;
  return sortNotes(mapped).slice(0, limit);
}

export async function getNoteBacklinks(noteId: string, title?: string): Promise<NoteBacklink[]> {
  const db = await getDb();
  let resolvedTitle = title;
  if (!resolvedTitle) {
    const row = (await db.get('SELECT title FROM notes WHERE id = ?', [noteId])) as
      | { title: string }
      | undefined;
    resolvedTitle = row?.title ?? '';
  }

  const rows = (await db.all(
    `SELECT l.source_id, n.title AS source_title, n.folder_id AS source_folder_id, l.context_snippet, n.updated_at
     FROM note_links l
     JOIN notes n ON n.id = l.source_id
     WHERE (l.target_id = ? OR (l.target_id IS NULL AND LOWER(l.target_title) = LOWER(?)))
       AND l.source_id != ?
     ORDER BY n.updated_at DESC`,
    [noteId, resolvedTitle, noteId]
  )) as Array<{
    source_id: string;
    source_title: string;
    source_folder_id: string | null;
    context_snippet: string;
    updated_at: string;
  }>;

  const seen = new Set<string>();
  const unique: NoteBacklink[] = [];
  for (const row of rows) {
    if (seen.has(row.source_id)) continue;
    seen.add(row.source_id);
    unique.push({
      source_id: row.source_id,
      source_title: row.source_title,
      source_folder_id: row.source_folder_id ? String(row.source_folder_id) : null,
      context_snippet: row.context_snippet || '',
      updated_at: row.updated_at,
    });
  }
  return unique;
}

export async function getNoteOutgoingLinks(noteId: string): Promise<NoteOutgoingLink[]> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT l.target_id, l.target_title, n.title AS resolved_title
     FROM note_links l
     LEFT JOIN notes n ON n.id = l.target_id
     WHERE l.source_id = ?
     ORDER BY l.target_title COLLATE NOCASE ASC`,
    [noteId]
  )) as Array<{ target_id: string | null; target_title: string; resolved_title: string | null }>;

  return rows.map((row) => ({
    target_id: row.target_id ? String(row.target_id) : null,
    target_title: row.resolved_title || row.target_title,
    exists: Boolean(row.target_id && row.resolved_title),
  }));
}

export async function getNote(id: string): Promise<NoteDetail | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT id, title, content, folder_id, is_pinned, is_daily, daily_date, word_count, created_at, updated_at
     FROM notes WHERE id = ?`,
    [id]
  )) as NoteRow | undefined;
  if (!row) return null;

  const tagsMap = await getTagsMapForNotes([id]);
  const [backlinks, outgoingLinks] = await Promise.all([
    getNoteBacklinks(id, row.title),
    getNoteOutgoingLinks(id),
  ]);

  return {
    ...mapNoteRow(row, tagsMap.get(id) ?? []),
    backlinks,
    outgoing_links: outgoingLinks,
  };
}

export async function findNoteByTitle(title: string): Promise<NoteDetail | null> {
  const db = await getDb();
  const cleaned = title.trim();
  if (!cleaned) return null;
  const row = (await db.get(
    `SELECT id FROM notes WHERE LOWER(title) = LOWER(?) ORDER BY updated_at DESC LIMIT 1`,
    [cleaned]
  )) as { id: string } | undefined;
  return row ? getNote(row.id) : null;
}

export async function createNote(input: {
  id?: string;
  title?: string;
  content?: string;
  folder_id?: string | null;
  is_pinned?: boolean;
  is_daily?: boolean;
  daily_date?: string | null;
}): Promise<NoteDetail> {
  const db = await getDb();
  const now = new Date().toISOString();
  const id = input.id && input.id.trim() ? input.id.trim() : randomUUID();
  const content = typeof input.content === 'string' ? input.content : '';
  const title = normalizeNoteTitle(input.title, content);
  let folderId: string | null = input.folder_id ? String(input.folder_id) : null;
  if (folderId) {
    const folder = await db.get('SELECT id FROM note_folders WHERE id = ?', [folderId]);
    if (!folder) folderId = null;
  }
  const isPinned = Boolean(input.is_pinned);
  const isDaily = Boolean(input.is_daily);
  const dailyDate = input.daily_date ? String(input.daily_date).slice(0, 10) : null;
  const wordCount = countNoteWords(content);

  await db.run(
    `INSERT INTO notes
     (id, title, content, folder_id, is_pinned, is_daily, daily_date, word_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      title,
      content,
      folderId,
      isPinned ? 1 : 0,
      isDaily ? 1 : 0,
      dailyDate,
      wordCount,
      now,
      now,
    ]
  );

  await syncNoteIndexes(id, content);
  await resolveIncomingLinksForTitle(id, title);
  await upsertFtsNote({
    id,
    folder_id: folderId,
    title,
    content,
    tags: extractNoteTags(content),
  }).catch(() => {});
  void enqueueLakeSync({ entityType: 'note', entityId: id, op: 'upsert', priority: 2, debounceSec: 15 });
  bumpDomainVersion('notes');

  const created = await getNote(id);
  return created!;
}

export async function updateNote(
  id: string,
  patch: {
    title?: string;
    content?: string;
    folder_id?: string | null;
    is_pinned?: boolean;
    rename_links?: boolean;
  }
): Promise<NoteDetail | null> {
  const db = await getDb();
  const existing = (await db.get(
    `SELECT id, title, content, folder_id, is_pinned, is_daily, daily_date, word_count, created_at, updated_at
     FROM notes WHERE id = ?`,
    [id]
  )) as NoteRow | undefined;
  if (!existing) return null;

  const content = patch.content !== undefined ? patch.content : existing.content;
  const title =
    patch.title !== undefined ? normalizeNoteTitle(patch.title, content) : existing.title;
  let folderId = existing.folder_id;
  if (patch.folder_id !== undefined) {
    if (patch.folder_id === null || patch.folder_id === '') {
      folderId = null;
    } else {
      const folder = await db.get('SELECT id FROM note_folders WHERE id = ?', [patch.folder_id]);
      folderId = folder ? String(patch.folder_id) : null;
    }
  }
  const isPinned =
    patch.is_pinned !== undefined ? Boolean(patch.is_pinned) : Boolean(existing.is_pinned);
  const wordCount = countNoteWords(content);
  const updatedAt = new Date().toISOString();

  await db.run(
    `UPDATE notes
     SET title = ?, content = ?, folder_id = ?, is_pinned = ?, word_count = ?, updated_at = ?
     WHERE id = ?`,
    [title, content, folderId, isPinned ? 1 : 0, wordCount, updatedAt, id]
  );

  if (patch.content !== undefined) {
    await syncNoteIndexes(id, content);
  }

  if (title !== existing.title) {
    if (patch.rename_links !== false) {
      await rewriteWikilinksOnRename(id, existing.title, title);
    }
    await resolveIncomingLinksForTitle(id, title);
  }

  await upsertFtsNote({
    id,
    folder_id: folderId,
    title,
    content,
    tags: extractNoteTags(content),
  }).catch(() => {});
  void enqueueLakeSync({ entityType: 'note', entityId: id, op: 'upsert', priority: 2, debounceSec: 15 });
  bumpDomainVersion('notes');
  return getNote(id);
}

export async function deleteNote(id: string): Promise<boolean> {
  const db = await getDb();
  await db.run('DELETE FROM note_tags WHERE note_id = ?', [id]);
  await db.run('DELETE FROM note_links WHERE source_id = ?', [id]);
  await db.run('UPDATE note_links SET target_id = NULL WHERE target_id = ?', [id]);
  const res = await db.run('DELETE FROM notes WHERE id = ?', [id]);
  if ((res.changes ?? 0) > 0) {
    await deleteFtsNote(id).catch(() => {});
    bumpDomainVersion('notes');
    void enqueueLakeSync({ entityType: 'note', entityId: id, op: 'hard_delete', priority: 2, debounceSec: 0 });
    return true;
  }
  return false;
}

// ==================== Tags ====================

export async function listNoteTags(): Promise<NoteTagCount[]> {
  const db = await getDb();
  const rows = (await db.all(
    `SELECT tag, COUNT(DISTINCT note_id) AS count
     FROM note_tags
     GROUP BY tag
     ORDER BY count DESC, tag COLLATE NOCASE ASC`
  )) as Array<{ tag: string; count: number }>;

  return rows.map((r) => ({ tag: r.tag, count: Number(r.count) }));
}

// ==================== Graph View ====================

export async function getNoteGraph(options: { centerId?: string | null; depth?: number } = {}): Promise<NoteGraphData> {
  const db = await getDb();
  const noteRows = (await db.all(
    `SELECT id, title, folder_id, is_pinned, is_daily FROM notes`
  )) as Array<{
    id: string;
    title: string;
    folder_id: string | null;
    is_pinned: number | boolean;
    is_daily: number | boolean;
  }>;

  const tagsMap = await getTagsMapForNotes(noteRows.map((n) => n.id));
  const linkRows = (await db.all(
    `SELECT source_id, target_id, target_title FROM note_links`
  )) as Array<{ source_id: string; target_id: string | null; target_title: string }>;

  const nodesMap = new Map<string, NoteGraphNode>();
  for (const row of noteRows) {
    nodesMap.set(row.id, {
      id: row.id,
      title: row.title,
      folder_id: row.folder_id ? String(row.folder_id) : null,
      is_daily: Boolean(row.is_daily),
      is_pinned: Boolean(row.is_pinned),
      exists: true,
      tags: tagsMap.get(row.id) ?? [],
      link_count: 0,
    });
  }

  const edges: NoteGraphEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const link of linkRows) {
    if (!nodesMap.has(link.source_id)) continue;
    let targetNodeId = link.target_id;
    if (!targetNodeId || !nodesMap.has(targetNodeId)) {
      targetNodeId = `ghost:${link.target_title.toLowerCase()}`;
      if (!nodesMap.has(targetNodeId)) {
        nodesMap.set(targetNodeId, {
          id: targetNodeId,
          title: link.target_title,
          folder_id: null,
          is_daily: false,
          is_pinned: false,
          exists: false,
          tags: [],
          link_count: 0,
        });
      }
    }

    if (targetNodeId === link.source_id) continue;
    const key = `${link.source_id}->${targetNodeId}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);

    edges.push({ source: link.source_id, target: targetNodeId });
    nodesMap.get(link.source_id)!.link_count += 1;
    nodesMap.get(targetNodeId)!.link_count += 1;
  }

  // Optional local graph BFS filter around centerId
  if (options.centerId && nodesMap.has(options.centerId)) {
    const maxDepth = Math.max(1, Math.min(3, options.depth ?? 1));
    const adjacency = new Map<string, Set<string>>();
    for (const edge of edges) {
      if (!adjacency.has(edge.source)) adjacency.set(edge.source, new Set());
      if (!adjacency.has(edge.target)) adjacency.set(edge.target, new Set());
      adjacency.get(edge.source)!.add(edge.target);
      adjacency.get(edge.target)!.add(edge.source);
    }

    const visited = new Set<string>([options.centerId]);
    let frontier = [options.centerId];
    for (let d = 0; d < maxDepth; d++) {
      const nextFrontier: string[] = [];
      for (const nodeId of frontier) {
        for (const neighbor of adjacency.get(nodeId) ?? []) {
          if (!visited.has(neighbor)) {
            visited.add(neighbor);
            nextFrontier.push(neighbor);
          }
        }
      }
      frontier = nextFrontier;
    }

    return {
      nodes: Array.from(visited)
        .map((id) => nodesMap.get(id)!)
        .filter(Boolean),
      edges: edges.filter((e) => visited.has(e.source) && visited.has(e.target)),
    };
  }

  return {
    nodes: Array.from(nodesMap.values()),
    edges,
  };
}

// ==================== Daily Notes ====================

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export async function getOrCreateDailyNote(dateInput?: string): Promise<{
  note: NoteDetail;
  created: boolean;
}> {
  const db = await getDb();
  const parsed = dateInput ? parseTaskGroupDate(dateInput) ?? new Date() : new Date();
  const dateYmd = formatLocalDateYmd(parsed);

  const existing = (await db.get(
    `SELECT id FROM notes WHERE daily_date = ? OR (is_daily = 1 AND title = ?) LIMIT 1`,
    [dateYmd, dateYmd]
  )) as { id: string } | undefined;

  if (existing) {
    const note = await getNote(existing.id);
    if (note) return { note, created: false };
  }

  // Ensure "日记" folder exists
  const dailyFolderId = await ensureFolderPath(['日记']);

  // Fetch today's tasks to include a helpful initial snapshot
  const dateLabel = formatTaskGroupDate(parsed);
  const taskRows = (await db.all(
    `SELECT text, completed FROM tasks WHERE date = ? ORDER BY is_pinned DESC, sort_order ASC`,
    [dateLabel]
  )) as Array<{ text: string; completed: number | boolean }>;

  const weekday = WEEKDAYS_ZH[parsed.getDay()];
  const taskLines =
    taskRows.length > 0
      ? taskRows.map((t) => `- [${t.completed ? 'x' : ' '}] ${t.text}`).join('\n')
      : '- [ ] ';

  const template = [
    `# ${dateYmd} ${weekday}`,
    '',
    '#日记',
    '',
    '## 今日聚焦',
    taskLines,
    '',
    '## 随记与思考',
    '',
    '',
    '## 复盘',
    '- 今日收获：',
    '- 明日计划：',
  ].join('\n');

  const note = await createNote({
    title: dateYmd,
    content: template,
    folder_id: dailyFolderId,
    is_daily: true,
    daily_date: dateYmd,
  });

  return { note, created: true };
}

// ==================== Vault Export & Import ====================

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名';
}

export async function collectVaultExportData(): Promise<{
  markdownFiles: Array<{ path: string; content: string }>;
  assetFiles: Array<{ path: string; data: Uint8Array }>;
}> {
  const [folders, notes] = await Promise.all([listNoteFolders(), listNotes()]);
  const folderPaths = buildFolderPathMap(folders);
  const usedPaths = new Set<string>();
  const referencedAssets = new Set<string>();

  const markdownFiles: Array<{ path: string; content: string }> = [];

  for (const note of notes) {
    const segments = note.folder_id ? folderPaths.get(note.folder_id) ?? [] : [];
    const safeSegments = segments.map(sanitizeFilename);
    const baseName = sanitizeFilename(note.title);

    let filePath = [...safeSegments, `${baseName}.md`].join('/');
    let suffix = 2;
    while (usedPaths.has(filePath.toLowerCase())) {
      filePath = [...safeSegments, `${baseName} (${suffix++}).md`].join('/');
    }
    usedPaths.add(filePath.toLowerCase());

    // Rewrite `/api/notes/assets/<file>` to relative path to `assets/<file>`
    const depth = safeSegments.length;
    const assetPrefix = depth > 0 ? `${'../'.repeat(depth)}assets/` : 'assets/';
    const rewrittenContent = note.content.replace(
      /\/api\/notes\/assets\/([A-Za-z0-9._-]+)/g,
      (_match, filename: string) => {
        referencedAssets.add(filename);
        return `${assetPrefix}${filename}`;
      }
    );

    markdownFiles.push({ path: filePath, content: rewrittenContent });
  }

  const assetFiles: Array<{ path: string; data: Uint8Array }> = [];
  const assetsDir = getNoteAssetsDir();
  for (const filename of referencedAssets) {
    if (!/^[A-Za-z0-9._-]+$/.test(filename)) continue;
    try {
      const buf = await fs.readFile(path.join(assetsDir, filename));
      assetFiles.push({ path: `assets/${filename}`, data: new Uint8Array(buf) });
    } catch {
      // Skip missing asset silently
    }
  }

  return { markdownFiles, assetFiles };
}

export async function importVaultEntries(input: {
  markdownFiles: Array<{ relativePath: string; content: string }>;
  assetFiles?: Array<{ relativePath: string; data: Uint8Array }>;
  targetFolderId?: string | null;
}): Promise<{ importedNotes: number; importedAssets: number; foldersCreated: number }> {
  const assetsDir = getNoteAssetsDir();
  await fs.mkdir(assetsDir, { recursive: true });

  // 1. Save imported assets and build basename -> api url map
  const assetUrlByBasename = new Map<string, string>();
  let importedAssets = 0;

  for (const asset of input.assetFiles ?? []) {
    const ext = path.extname(asset.relativePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) continue;
    const savedName = `${randomUUID()}${ext}`;
    await fs.writeFile(path.join(assetsDir, savedName), asset.data);
    const basename = path.basename(asset.relativePath);
    assetUrlByBasename.set(basename.toLowerCase(), `/api/notes/assets/${savedName}`);
    importedAssets++;
  }

  // Strip common top-level wrapper folder if all files share one (typical of ZIP exports)
  const normalizedPaths = input.markdownFiles.map((f) => ({
    ...f,
    segments: f.relativePath
      .replace(/\\/g, '/')
      .split('/')
      .filter((s) => s && s !== '.' && s !== '..' && !s.startsWith('__MACOSX')),
  })).filter((f) => f.segments.length > 0 && !f.segments[f.segments.length - 1].startsWith('.'));

  let stripRoot = false;
  if (normalizedPaths.length > 1) {
    const firstRoot = normalizedPaths[0].segments[0];
    if (
      normalizedPaths[0].segments.length > 1 &&
      normalizedPaths.every((f) => f.segments.length > 1 && f.segments[0] === firstRoot)
    ) {
      stripRoot = true;
    }
  }

  const foldersBefore = (await listNoteFolders()).length;
  const createdIds: string[] = [];

  for (const file of normalizedPaths) {
    const segs = stripRoot ? file.segments.slice(1) : file.segments;
    const fileName = segs[segs.length - 1];
    const folderSegs = segs.slice(0, -1);

    let folderId: string | null = input.targetFolderId ?? null;
    if (folderSegs.length > 0) {
      if (folderId) {
        const allFolders = await listNoteFolders();
        const folderMap = buildFolderPathMap(allFolders);
        const prefix = folderMap.get(folderId) ?? [];
        folderId = await ensureFolderPath([...prefix, ...folderSegs]);
      } else {
        folderId = await ensureFolderPath(folderSegs);
      }
    }

    const rawTitle = fileName.replace(/\.md$/i, '');
    let content = file.content;

    // Rewrite relative markdown/Obsidian image links to saved local asset URLs
    if (assetUrlByBasename.size > 0) {
      content = content.replace(
        /!\[([^\]]*)\]\(([^)]+)\)/g,
        (full, alt: string, rawHref: string) => {
          const cleanHref = rawHref.trim().replace(/^<|>$/g, '');
          if (/^https?:\/\//i.test(cleanHref) || cleanHref.startsWith('/api/notes/assets/')) {
            return full;
          }
          const base = path.basename(decodeURIComponent(cleanHref.split('?')[0])).toLowerCase();
          const mapped = assetUrlByBasename.get(base);
          return mapped ? `![${alt}](${mapped})` : full;
        }
      );
      content = content.replace(/!\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (full, target: string, alt?: string) => {
        const base = path.basename(target.trim()).toLowerCase();
        const mapped = assetUrlByBasename.get(base);
        return mapped ? `![${alt || target.trim()}](${mapped})` : full;
      });
    }

    const isDaily = /^\d{4}-\d{2}-\d{2}$/.test(rawTitle);
    const created = await createNote({
      title: rawTitle,
      content,
      folder_id: folderId,
      is_daily: isDaily,
      daily_date: isDaily ? rawTitle : null,
    });
    createdIds.push(created.id);
  }

  // Re-index wikilinks across all newly imported notes now that every target exists
  const db = await getDb();
  for (const id of createdIds) {
    const row = (await db.get('SELECT content FROM notes WHERE id = ?', [id])) as
      | { content: string }
      | undefined;
    if (row) {
      await syncNoteIndexes(id, row.content);
    }
  }

  const foldersAfter = (await listNoteFolders()).length;

  return {
    importedNotes: createdIds.length,
    importedAssets,
    foldersCreated: Math.max(0, foldersAfter - foldersBefore),
  };
}
