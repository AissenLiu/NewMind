import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDb, getNoteAssetsDir } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import {
  buildFolderPathMap,
  countNoteWords,
  extractNoteTags,
  normalizeFolderName,
  normalizeNoteTitle,
  sortNotes,
  type NoteDetail,
  type NoteFolder,
  type NoteRecord,
  type NoteTagCount,
} from '@/lib/notes';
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

  await db.run('DELETE FROM note_tags WHERE note_id = ?', [noteId]);
  for (const tag of tags) {
    await db.run('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)', [noteId, tag]);
  }

  return tags;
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
    const movedNotes = (await db.all(
      'SELECT id, title, content FROM notes WHERE folder_id = ?',
      [id]
    )) as Array<{ id: string; title: string; content: string }>;

    await db.transaction(async (tx) => {
      await tx.run('UPDATE note_folders SET parent_id = ?, updated_at = ? WHERE parent_id = ?', [
        existing.parent_id,
        now,
        id,
      ]);
      await tx.run('UPDATE notes SET folder_id = ?, updated_at = ? WHERE folder_id = ?', [
        existing.parent_id,
        now,
        id,
      ]);
      await tx.run('DELETE FROM note_folders WHERE id = ?', [id]);
    });

    for (const moved of movedNotes) {
      const tags = extractNoteTags(moved.content || '');
      await upsertFtsNote({
        id: moved.id,
        folder_id: existing.parent_id,
        title: moved.title || '',
        content: moved.content || '',
        tags,
      }).catch(() => {});
    }
  }

  bumpDomainVersion('notes', 'brain');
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
    includeContent?: boolean;
  } = {}
): Promise<NoteRecord[]> {
  const db = await getDb();
  const keyword = query.keyword?.trim();
  const tag = query.tag?.trim().replace(/^#+/, '');
  const includeContent = query.includeContent !== false;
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

  const contentCol = includeContent ? 'n.content' : `'' AS content`;
  const sql = `
    SELECT n.id, n.title, ${contentCol}, n.folder_id, n.is_pinned, n.word_count, n.created_at, n.updated_at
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

export async function getNote(id: string): Promise<NoteDetail | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT id, title, content, folder_id, is_pinned, word_count, created_at, updated_at
     FROM notes WHERE id = ?`,
    [id]
  )) as NoteRow | undefined;
  if (!row) return null;

  const tagsMap = await getTagsMapForNotes([id]);
  return mapNoteRow(row, tagsMap.get(id) ?? []);
}

export async function createNote(input: {
  id?: string;
  title?: string;
  content?: string;
  folder_id?: string | null;
  is_pinned?: boolean;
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
  const wordCount = countNoteWords(content);

  await db.run(
    `INSERT INTO notes
     (id, title, content, folder_id, is_pinned, word_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, title, content, folderId, isPinned ? 1 : 0, wordCount, now, now]
  );

  const tags = await syncNoteIndexes(id, content);
  await upsertFtsNote({
    id,
    folder_id: folderId,
    title,
    content,
    tags,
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
  }
): Promise<NoteDetail | null> {
  const db = await getDb();
  const existing = (await db.get(
    `SELECT id, title, content, folder_id, is_pinned, word_count, created_at, updated_at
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

  const tags = patch.content !== undefined ? await syncNoteIndexes(id, content) : extractNoteTags(content);

  await upsertFtsNote({
    id,
    folder_id: folderId,
    title,
    content,
    tags,
  }).catch(() => {});
  void enqueueLakeSync({ entityType: 'note', entityId: id, op: 'upsert', priority: 2, debounceSec: 15 });
  bumpDomainVersion('notes');
  return getNote(id);
}

export async function deleteNote(id: string): Promise<boolean> {
  const db = await getDb();
  await db.run('DELETE FROM note_tags WHERE note_id = ?', [id]);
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

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitCleanSegments(rawPath: string): string[] {
  return rawPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..' && !s.startsWith('__MACOSX'));
}

export async function importVaultEntries(input: {
  markdownFiles: Array<{ relativePath: string; content: string }>;
  assetFiles?: Array<{ relativePath: string; data: Uint8Array }>;
  targetFolderId?: string | null;
}): Promise<{ importedNotes: number; importedAssets: number; foldersCreated: number }> {
  const assetsDir = getNoteAssetsDir();
  await fs.mkdir(assetsDir, { recursive: true });

  const normalizedPaths = input.markdownFiles
    .map((f) => ({
      ...f,
      segments: splitCleanSegments(f.relativePath),
    }))
    .filter((f) => f.segments.length > 0 && !f.segments[f.segments.length - 1].startsWith('.'));

  const normalizedAssets = (input.assetFiles ?? [])
    .map((a) => ({
      ...a,
      segments: splitCleanSegments(a.relativePath),
    }))
    .filter((a) => a.segments.length > 0 && !a.segments[a.segments.length - 1].startsWith('.'));

  // 1. Save imported assets and build relative-path + basename lookup maps
  const assetUrlByRelPath = new Map<string, string>();
  const assetUrlByBasename = new Map<string, string>();
  let importedAssets = 0;

  for (const asset of normalizedAssets) {
    const ext = path.extname(asset.relativePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) continue;
    const savedName = `${randomUUID()}${ext}`;
    await fs.writeFile(path.join(assetsDir, savedName), asset.data);
    const savedUrl = `/api/notes/assets/${savedName}`;
    const fullRel = asset.segments.join('/').toLowerCase();
    assetUrlByRelPath.set(fullRel, savedUrl);
    const basename = asset.segments[asset.segments.length - 1].toLowerCase();
    if (!assetUrlByBasename.has(basename)) {
      assetUrlByBasename.set(basename, savedUrl);
    }
    importedAssets++;
  }

  // 仅当所有 Markdown 与资源文件共享同一外层 ZIP 包装目录，且该包装目录下存在嵌套子目录/资源目录时才剥离外层目录；
  // 避免将用户仅含单个业务文件夹的导出（如 工作/a.md + assets/img.png）错误压平到根目录。
  let stripRoot = false;
  if (normalizedPaths.length > 0) {
    const firstRoot = normalizedPaths[0].segments[0];
    const allEntries = [...normalizedPaths, ...normalizedAssets];
    const allShareWrapper =
      allEntries.length > 1 &&
      allEntries.every((entry) => entry.segments.length > 1 && entry.segments[0] === firstRoot);
    const hasNestedStructure =
      normalizedPaths.some((f) => f.segments.length >= 3) ||
      normalizedAssets.some((a) => a.segments.length >= 3);
    if (allShareWrapper && hasNestedStructure) {
      stripRoot = true;
    }
  }

  const db = await getDb();
  const initialFolders = await listNoteFolders();
  const foldersBefore = initialFolders.length;
  const targetPrefix = input.targetFolderId
    ? buildFolderPathMap(initialFolders).get(input.targetFolderId) ?? []
    : [];

  // 内存缓存文件夹映射，避免导入 N 篇笔记时重复查全表
  const folderByParentAndName = new Map<string, string>();
  for (const folder of initialFolders) {
    folderByParentAndName.set(
      `${folder.parent_id ?? 'ROOT'}::${folder.name.toLowerCase()}`,
      folder.id
    );
  }

  const ensureCachedFolderPath = async (segments: string[]): Promise<string | null> => {
    const cleaned = segments.map((s) => s.trim()).filter(Boolean);
    if (cleaned.length === 0) return null;
    let parentId: string | null = null;
    for (const rawName of cleaned) {
      const name = normalizeFolderName(rawName);
      const cacheKey = `${parentId ?? 'ROOT'}::${name.toLowerCase()}`;
      const cached = folderByParentAndName.get(cacheKey);
      if (cached) {
        parentId = cached;
        continue;
      }
      const created = await createNoteFolder({ name, parent_id: parentId });
      folderByParentAndName.set(cacheKey, created.id);
      parentId = created.id;
    }
    return parentId;
  };

  const resolveAssetUrl = (fileDirPosix: string, rawHref: string): string | undefined => {
    const cleanHref = rawHref.trim().replace(/^<|>$/g, '');
    if (!cleanHref || /^https?:\/\//i.test(cleanHref) || cleanHref.startsWith('/api/notes/assets/')) {
      return undefined;
    }
    const decoded = safeDecodeURIComponent(cleanHref.split('?')[0].split('#')[0]).replace(/\\/g, '/');
    if (!decoded) return undefined;

    // 优先按当前 .md 文件所在相对路径精确匹配，再尝试仓库根路径，最后才按文件名回退
    const joined = path.posix
      .normalize(fileDirPosix ? `${fileDirPosix}/${decoded}` : decoded)
      .replace(/^(?:\.\.\/)+/, '')
      .replace(/^\/+/, '')
      .toLowerCase();
    const direct = decoded.replace(/^\.?\//, '').toLowerCase();
    const base = path.posix.basename(decoded).toLowerCase();

    return (
      assetUrlByRelPath.get(joined) ??
      assetUrlByRelPath.get(direct) ??
      assetUrlByBasename.get(base)
    );
  };

  const createdIds: string[] = [];
  await db.transaction(async () => {
    for (const file of normalizedPaths) {
      const segs = stripRoot ? file.segments.slice(1) : file.segments;
      const fileName = segs[segs.length - 1];
      const folderSegs = segs.slice(0, -1);

      let folderId: string | null = input.targetFolderId ?? null;
      if (folderSegs.length > 0) {
        folderId = await ensureCachedFolderPath([...targetPrefix, ...folderSegs]);
      }

      const rawTitle = fileName.replace(/\.md$/i, '');
      let content = file.content;

      // Rewrite relative markdown/Obsidian image links to saved local asset URLs
      if (assetUrlByBasename.size > 0) {
        const fileDirPosix = file.segments.slice(0, -1).join('/');
        content = content.replace(
          /!\[([^\]]*)\]\(([^)]+)\)/g,
          (full, alt: string, rawHref: string) => {
            const mapped = resolveAssetUrl(fileDirPosix, rawHref);
            return mapped ? `![${alt}](${mapped})` : full;
          }
        );
        content = content.replace(
          /!\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g,
          (full, target: string, alt?: string) => {
            const mapped = resolveAssetUrl(fileDirPosix, target.trim());
            return mapped ? `![${alt || target.trim()}](${mapped})` : full;
          }
        );
      }

      const created = await createNote({
        title: rawTitle,
        content,
        folder_id: folderId,
      });
      createdIds.push(created.id);
    }
  });

  const foldersAfter = folderByParentAndName.size;

  return {
    importedNotes: createdIds.length,
    importedAssets,
    foldersCreated: Math.max(0, foldersAfter - foldersBefore),
  };
}
