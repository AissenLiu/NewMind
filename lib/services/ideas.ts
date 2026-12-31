import { randomUUID } from 'node:crypto';
import { getDb, type NewMindDb } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import { buildBilingualSearchTokens, deleteFtsIdea, upsertFtsIdea } from '@/lib/brain/fts';
import type {
  IdeaBoardKind,
  IdeaBoardListItem,
  IdeaBoardMeta,
  IdeaBoardRecord,
  IdeaBoardVersionRecord,
  IdeaFolder,
  IdeaVersionSource,
} from '@/lib/ideas/types';
import {
  compileSketchInput,
  createEmptySketchContent,
  extractSketchSummaryText,
} from '@/lib/ideas/excalidraw-schema';
import {
  createEmptyDiagramXml,
  extractDiagramSummaryText,
  normalizeAndValidateDrawioXml,
} from '@/lib/ideas/drawio-xml';
import { STARTER_IDEA_DEMOS } from '@/lib/ideas/starter-demos';

const MAX_VERSIONS_PER_BOARD = 30;
const AUTO_CHECKPOINT_INTERVAL_MS = 10 * 60 * 1000;
const STARTER_IDEAS_MIGRATION_KEY = 'seed_starter_ideas_v2';
const LEGACY_V1_STARTER_TITLES = new Set([
  '欢迎使用手绘白板',
  'NewMind 灵感协作架构',
]);

type FolderRow = {
  id: string;
  kind: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  is_expanded: number | boolean;
  created_at: string;
  updated_at: string;
};

type BoardRow = {
  id: string;
  kind: string;
  title: string;
  content: string;
  summary_text: string;
  folder_id?: string | null;
  is_pinned: number | boolean;
  version: number;
  sync_rev?: number;
  created_at: string;
  updated_at: string;
};

type VersionRow = {
  id: string;
  board_id: string;
  version: number;
  source: string;
  note: string;
  content: string;
  created_at: string;
};

function normalizeKind(raw: unknown): IdeaBoardKind {
  return raw === 'diagram' ? 'diagram' : 'sketch';
}

function normalizeSource(raw: unknown): IdeaVersionSource {
  if (raw === 'ai' || raw === 'mcp' || raw === 'manual') return raw;
  return 'manual';
}

export function normalizeIdeaTitle(raw?: string | null, kind?: IdeaBoardKind): string {
  const cleaned = String(raw ?? '').trim().slice(0, 120);
  if (cleaned) return cleaned;
  return kind === 'diagram' ? '未命名思维图' : '未命名手绘';
}

export function computeIdeaSummaryText(kind: IdeaBoardKind, content: string): string {
  if (kind === 'sketch') return extractSketchSummaryText(content);
  return extractDiagramSummaryText(content);
}

function normalizeIdeaFolderName(raw?: string | null): string {
  const cleaned = String(raw ?? '').trim().slice(0, 60);
  return cleaned || '未命名文件夹';
}

function mapFolderRow(row: FolderRow): IdeaFolder {
  return {
    id: String(row.id),
    kind: normalizeKind(row.kind),
    name: String(row.name || '未命名文件夹'),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    sort_order: Number(row.sort_order ?? 0),
    is_expanded: Boolean(row.is_expanded),
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

function mapBoardRow(row: BoardRow): IdeaBoardRecord {
  const kind = normalizeKind(row.kind);
  const version = Number(row.version ?? 1);
  return {
    id: String(row.id),
    kind,
    title: String(row.title || normalizeIdeaTitle('', kind)),
    content: String(row.content ?? ''),
    summary_text: String(row.summary_text ?? ''),
    folder_id: row.folder_id ? String(row.folder_id) : null,
    is_pinned: Boolean(row.is_pinned),
    version,
    sync_rev: Number(row.sync_rev ?? version),
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

function mapBoardListItem(row: Omit<BoardRow, 'content'>): IdeaBoardListItem {
  const kind = normalizeKind(row.kind);
  const version = Number(row.version ?? 1);
  return {
    id: String(row.id),
    kind,
    title: String(row.title || normalizeIdeaTitle('', kind)),
    summary_text: String(row.summary_text ?? ''),
    folder_id: row.folder_id ? String(row.folder_id) : null,
    is_pinned: Boolean(row.is_pinned),
    version,
    sync_rev: Number(row.sync_rev ?? version),
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

function mapVersionRow(row: VersionRow): IdeaBoardVersionRecord {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    version: Number(row.version ?? 1),
    source: normalizeSource(row.source),
    note: String(row.note ?? ''),
    content: String(row.content ?? ''),
    created_at: String(row.created_at ?? ''),
  };
}

async function getLatestSnapshot(
  db: NewMindDb,
  boardId: string
): Promise<{ id: string; version: number; content: string; created_at: string } | null> {
  const row = (await db.get(
    `SELECT id, version, content, created_at
     FROM idea_board_versions
     WHERE board_id = ?
     ORDER BY version DESC, rowid DESC
     LIMIT 1`,
    [boardId]
  )) as { id: string; version: number; content: string; created_at: string } | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    version: Number(row.version ?? 1),
    content: String(row.content ?? ''),
    created_at: String(row.created_at ?? ''),
  };
}

function parseSnapshotTimeMs(raw: string): number {
  if (!raw) return 0;
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

async function pruneVersions(db: NewMindDb, boardId: string): Promise<void> {
  await db.run(
    `DELETE FROM idea_board_versions
     WHERE board_id = ?
       AND id NOT IN (
         SELECT id FROM idea_board_versions
         WHERE board_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?
       )`,
    [boardId, boardId, MAX_VERSIONS_PER_BOARD]
  );
}

let starterIdeasChecked = false;
let starterIdeasPromise: Promise<boolean> | null = null;

export function resetStarterIdeasSeedFlag(): void {
  starterIdeasChecked = false;
  starterIdeasPromise = null;
}

export async function ensureStarterIdeasSeeded(existingDb?: NewMindDb): Promise<boolean> {
  if (starterIdeasChecked) return false;
  if (starterIdeasPromise) return starterIdeasPromise;

  starterIdeasPromise = (async () => {
    const db = existingDb ?? (await getDb());
    const migrated = await db.get<{ key: string }>(
      `SELECT key FROM app_migrations WHERE key = ?`,
      [STARTER_IDEAS_MIGRATION_KEY]
    );
    if (migrated?.key === STARTER_IDEAS_MIGRATION_KEY) {
      starterIdeasChecked = true;
      return false;
    }

    const existingRows = (await db.all(
      `SELECT kind, title FROM idea_boards`
    )) as Array<{ kind: string; title: string }>;

    // 全新库直接写入全部演示数据；从 v1 升级且仅含未改动旧示例时安全补齐，绝不触碰用户自建白板
    const isFreshDb = existingRows.length === 0;
    const onlyLegacyStarters =
      existingRows.length > 0 &&
      existingRows.every((r) => LEGACY_V1_STARTER_TITLES.has(String(r.title)));

    let seededAny = false;
    if (isFreshDb || onlyLegacyStarters) {
      const existingKeys = new Set(existingRows.map((r) => `${r.kind}::${r.title}`));
      const baseMs = Date.now();

      for (let i = 0; i < STARTER_IDEA_DEMOS.length; i++) {
        const spec = STARTER_IDEA_DEMOS[i];
        if (existingKeys.has(`${spec.kind}::${spec.title}`)) continue;

        let content: string;
        if (spec.kind === 'sketch') {
          content = spec.sketchElements
            ? compileSketchInput(spec.sketchElements).content
            : createEmptySketchContent();
        } else {
          const normalized = normalizeAndValidateDrawioXml(spec.diagramXml || '');
          content = normalized.ok ? normalized.xml : createEmptyDiagramXml(spec.title);
        }

        const id = randomUUID();
        const ts = new Date(baseMs - i * 1000).toISOString();
        const summaryText = computeIdeaSummaryText(spec.kind, content);

        await db.run(
          `INSERT INTO idea_boards (id, kind, title, content, summary_text, is_pinned, version, sync_rev, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
          [id, spec.kind, spec.title, content, summaryText, spec.is_pinned ? 1 : 0, ts, ts]
        );
        await db.run(
          `INSERT INTO idea_board_versions (id, board_id, version, source, note, content, created_at)
           VALUES (?, ?, 1, 'manual', '初始化演示', ?, ?)`,
          [randomUUID(), id, content, ts]
        );
        const ftsTitle = spec.title;
        const modeLabel = spec.kind === 'sketch' ? '手绘 白板 excalidraw' : '思维 图表 流程图 架构图 drawio';
        const searchTokens = buildBilingualSearchTokens(
          `${ftsTitle} ${modeLabel} ${summaryText}`
        );
        const ftsRes = await db.run(
          `INSERT INTO fts_ideas (entity_id, kind, title_text, body_text, search_tokens)
           VALUES (?, ?, ?, ?, ?)`,
          [id, spec.kind, ftsTitle, summaryText.slice(0, 12000), searchTokens]
        );
        const ftsRowid =
          typeof ftsRes.lastID === 'bigint' ? Number(ftsRes.lastID) : Number(ftsRes.lastID ?? 0);
        if (Number.isFinite(ftsRowid) && ftsRowid > 0) {
          await db.run(
            `INSERT OR REPLACE INTO fts_rowids (layer, entity_id, fts_rowid) VALUES ('ideas', ?, ?)`,
            [id, ftsRowid]
          );
        }
        seededAny = true;
      }
    }

    await db.run(
      `INSERT OR REPLACE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
      [STARTER_IDEAS_MIGRATION_KEY]
    );
    if (seededAny) {
      bumpDomainVersion('ideas', 'brain');
    }
    starterIdeasChecked = true;
    return seededAny;
  })().finally(() => {
    starterIdeasPromise = null;
  });

  return starterIdeasPromise;
}

export async function listIdeaBoards(options?: {
  kind?: IdeaBoardKind;
  query?: string;
  limit?: number;
}): Promise<IdeaBoardListItem[]> {
  await ensureStarterIdeasSeeded();
  const db = await getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (options?.kind === 'sketch' || options?.kind === 'diagram') {
    conditions.push('kind = ?');
    params.push(options.kind);
  }

  const q = options?.query?.trim();
  if (q) {
    conditions.push('(title LIKE ? OR summary_text LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
  params.push(limit);

  const rows = (await db.all(
    `SELECT id, kind, title, summary_text, folder_id, is_pinned, version, sync_rev, created_at, updated_at
     FROM idea_boards
     ${where}
     ORDER BY is_pinned DESC, updated_at DESC
     LIMIT ?`,
    params
  )) as Array<Omit<BoardRow, 'content'>>;

  return rows.map(mapBoardListItem);
}

// ==================== Folders ====================

export async function listIdeaFolders(kind?: IdeaBoardKind): Promise<IdeaFolder[]> {
  const db = await getDb();
  if (kind === 'sketch' || kind === 'diagram') {
    const rows = (await db.all(
      `SELECT id, kind, name, parent_id, sort_order, is_expanded, created_at, updated_at
       FROM idea_folders
       WHERE kind = ?
       ORDER BY sort_order ASC, name COLLATE NOCASE ASC`,
      [kind]
    )) as FolderRow[];
    return rows.map(mapFolderRow);
  }
  const rows = (await db.all(
    `SELECT id, kind, name, parent_id, sort_order, is_expanded, created_at, updated_at
     FROM idea_folders
     ORDER BY sort_order ASC, name COLLATE NOCASE ASC`
  )) as FolderRow[];
  return rows.map(mapFolderRow);
}

export async function createIdeaFolder(input: {
  kind: IdeaBoardKind;
  name: string;
  parent_id?: string | null;
}): Promise<IdeaFolder> {
  const db = await getDb();
  const kind = normalizeKind(input.kind);
  const name = normalizeIdeaFolderName(input.name);
  const now = new Date().toISOString();
  const id = randomUUID();
  let parentId: string | null = input.parent_id ? String(input.parent_id) : null;

  if (parentId) {
    const parent = (await db.get(
      `SELECT id, kind FROM idea_folders WHERE id = ?`,
      [parentId]
    )) as { id: string; kind: string } | undefined;
    if (!parent || normalizeKind(parent.kind) !== kind) {
      parentId = null;
    }
  }

  const maxOrder = await db.get<{ max_order: number | null }>(
    `SELECT MAX(sort_order) AS max_order FROM idea_folders WHERE kind = ? AND ${
      parentId ? 'parent_id = ?' : 'parent_id IS NULL'
    }`,
    parentId ? [kind, parentId] : [kind]
  );
  const sortOrder = (maxOrder?.max_order ?? -1) + 1;

  await db.run(
    `INSERT INTO idea_folders (id, kind, name, parent_id, sort_order, is_expanded, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    [id, kind, name, parentId, sortOrder, now, now]
  );
  bumpDomainVersion('ideas');

  return {
    id,
    kind,
    name,
    parent_id: parentId,
    sort_order: sortOrder,
    is_expanded: true,
    created_at: now,
    updated_at: now,
  };
}

async function isDescendantIdeaFolder(
  folderId: string,
  candidateParentId: string
): Promise<boolean> {
  const db = await getDb();
  let cursor: string | null = candidateParentId;
  const visited = new Set<string>();
  while (cursor) {
    if (cursor === folderId) return true;
    if (visited.has(cursor)) return false;
    visited.add(cursor);
    const row = (await db.get(
      `SELECT parent_id FROM idea_folders WHERE id = ?`,
      [cursor]
    )) as { parent_id: string | null } | undefined;
    cursor = row?.parent_id ?? null;
  }
  return false;
}

export async function updateIdeaFolder(
  id: string,
  patch: {
    name?: string;
    parent_id?: string | null;
    is_expanded?: boolean;
    sort_order?: number;
  }
): Promise<IdeaFolder | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT id, kind, name, parent_id, sort_order, is_expanded, created_at, updated_at
     FROM idea_folders
     WHERE id = ?`,
    [id]
  )) as FolderRow | undefined;
  if (!row) return null;

  const existing = mapFolderRow(row);
  const nextName =
    patch.name !== undefined ? normalizeIdeaFolderName(patch.name) : existing.name;
  let nextParentId = existing.parent_id;

  if (patch.parent_id !== undefined) {
    const candidate = patch.parent_id ? String(patch.parent_id) : null;
    if (candidate === null) {
      nextParentId = null;
    } else if (candidate !== id) {
      const parentRow = (await db.get(
        `SELECT id, kind FROM idea_folders WHERE id = ?`,
        [candidate]
      )) as { id: string; kind: string } | undefined;
      if (parentRow && normalizeKind(parentRow.kind) === existing.kind) {
        const createsCycle = await isDescendantIdeaFolder(id, candidate);
        if (!createsCycle) {
          nextParentId = candidate;
        }
      }
    }
  }

  const nextExpanded =
    patch.is_expanded !== undefined ? Boolean(patch.is_expanded) : existing.is_expanded;
  const nextSortOrder =
    patch.sort_order !== undefined && Number.isFinite(patch.sort_order)
      ? Math.round(patch.sort_order)
      : existing.sort_order;
  const now = new Date().toISOString();

  await db.run(
    `UPDATE idea_folders
     SET name = ?, parent_id = ?, is_expanded = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`,
    [nextName, nextParentId, nextExpanded ? 1 : 0, nextSortOrder, now, id]
  );
  bumpDomainVersion('ideas');

  return {
    ...existing,
    name: nextName,
    parent_id: nextParentId,
    is_expanded: nextExpanded,
    sort_order: nextSortOrder,
    updated_at: now,
  };
}

export async function deleteIdeaFolder(id: string): Promise<boolean> {
  const db = await getDb();
  const existing = (await db.get(
    `SELECT id, parent_id FROM idea_folders WHERE id = ?`,
    [id]
  )) as { id: string; parent_id: string | null } | undefined;
  if (!existing) return false;

  const now = new Date().toISOString();
  await db.transaction(async (tx) => {
    // 安全非破坏性删除：将子文件夹与白板移至上一级目录
    await tx.run(
      `UPDATE idea_folders SET parent_id = ?, updated_at = ? WHERE parent_id = ?`,
      [existing.parent_id, now, id]
    );
    await tx.run(
      `UPDATE idea_boards SET folder_id = ?, sync_rev = sync_rev + 1, updated_at = ? WHERE folder_id = ?`,
      [existing.parent_id, now, id]
    );
    await tx.run(`DELETE FROM idea_folders WHERE id = ?`, [id]);
  });

  bumpDomainVersion('ideas');
  return true;
}

export async function getIdeaBoard(id: string): Promise<IdeaBoardRecord | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT id, kind, title, content, summary_text, folder_id, is_pinned, version, sync_rev, created_at, updated_at
     FROM idea_boards
     WHERE id = ?`,
    [id]
  )) as BoardRow | undefined;
  return row ? mapBoardRow(row) : null;
}

export async function getIdeaBoardMeta(id: string): Promise<IdeaBoardMeta | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT id, kind, title, version, sync_rev, updated_at
     FROM idea_boards
     WHERE id = ?`,
    [id]
  )) as
    | { id: string; kind: string; title: string; version: number; sync_rev?: number; updated_at: string }
    | undefined;
  if (!row) return null;
  const version = Number(row.version ?? 1);
  return {
    id: String(row.id),
    kind: normalizeKind(row.kind),
    title: String(row.title ?? ''),
    version,
    sync_rev: Number(row.sync_rev ?? version),
    updated_at: String(row.updated_at ?? ''),
  };
}

export async function createIdeaBoard(input: {
  kind: IdeaBoardKind;
  title?: string;
  content?: string;
  folder_id?: string | null;
  is_pinned?: boolean;
  source?: IdeaVersionSource;
  note?: string;
}): Promise<IdeaBoardRecord> {
  const db = await getDb();
  const id = randomUUID();
  const kind = normalizeKind(input.kind);
  const title = normalizeIdeaTitle(input.title, kind);
  const now = new Date().toISOString();
  const source = normalizeSource(input.source);

  let folderId: string | null = input.folder_id ? String(input.folder_id) : null;
  if (folderId) {
    const folderRow = (await db.get(
      `SELECT id, kind FROM idea_folders WHERE id = ?`,
      [folderId]
    )) as { id: string; kind: string } | undefined;
    if (!folderRow || normalizeKind(folderRow.kind) !== kind) {
      folderId = null;
    }
  }

  let content = input.content?.trim() || '';
  if (!content) {
    content = kind === 'sketch' ? createEmptySketchContent() : createEmptyDiagramXml(title);
  } else if (kind === 'diagram') {
    const validated = normalizeAndValidateDrawioXml(content);
    content = validated.ok ? validated.xml : createEmptyDiagramXml(title);
  }

  const summaryText = computeIdeaSummaryText(kind, content);
  const isPinned = input.is_pinned ? 1 : 0;

  await db.run(
    `INSERT INTO idea_boards (id, kind, title, content, summary_text, folder_id, is_pinned, version, sync_rev, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
    [id, kind, title, content, summaryText, folderId, isPinned, now, now]
  );

  await db.run(
    `INSERT INTO idea_board_versions (id, board_id, version, source, note, content, created_at)
     VALUES (?, ?, 1, ?, ?, ?, ?)`,
    [randomUUID(), id, source, (input.note ?? '').slice(0, 160) || '初始版本', content, now]
  );

  await upsertFtsIdea({ id, kind, title, summary_text: summaryText });
  bumpDomainVersion('ideas', 'brain');

  return {
    id,
    kind,
    title,
    content,
    summary_text: summaryText,
    folder_id: folderId,
    is_pinned: Boolean(isPinned),
    version: 1,
    sync_rev: 1,
    created_at: now,
    updated_at: now,
  };
}

export async function updateIdeaBoard(
  id: string,
  patch: {
    title?: string;
    content?: string;
    folder_id?: string | null;
    is_pinned?: boolean;
    source?: IdeaVersionSource;
    note?: string;
    recordVersion?: boolean;
  }
): Promise<IdeaBoardRecord | null> {
  const db = await getDb();
  const existing = await getIdeaBoard(id);
  if (!existing) return null;

  const source = normalizeSource(patch.source);
  const nextTitle =
    patch.title !== undefined ? normalizeIdeaTitle(patch.title, existing.kind) : existing.title;
  const nextContent = patch.content !== undefined ? patch.content : existing.content;
  const nextPinned = patch.is_pinned !== undefined ? patch.is_pinned : existing.is_pinned;
  let nextFolderId = existing.folder_id;
  if (patch.folder_id !== undefined) {
    const candidate = patch.folder_id ? String(patch.folder_id) : null;
    if (candidate === null) {
      nextFolderId = null;
    } else {
      const folderRow = (await db.get(
        `SELECT id, kind FROM idea_folders WHERE id = ?`,
        [candidate]
      )) as { id: string; kind: string } | undefined;
      if (folderRow && normalizeKind(folderRow.kind) === existing.kind) {
        nextFolderId = candidate;
      }
    }
  }
  const contentChanged = patch.content !== undefined && patch.content !== existing.content;
  const nextSummary = contentChanged
    ? computeIdeaSummaryText(existing.kind, nextContent)
    : existing.summary_text;
  const nextSyncRev = existing.sync_rev + 1;
  const now = new Date().toISOString();

  const latest = await getLatestSnapshot(db, id);
  let nextVersion = latest ? latest.version : existing.version;
  let wroteSnapshot = false;

  const forceSnapshot =
    patch.recordVersion === true ||
    (patch.recordVersion !== false && contentChanged && (source === 'ai' || source === 'mcp'));

  if (forceSnapshot) {
    // 若用户在上次快照后做了手动修改，在被 AI / MCP / 恢复覆盖前自动先保底存档
    if (contentChanged && latest && existing.content !== latest.content) {
      nextVersion += 1;
      const backupNote =
        source === 'ai'
          ? '对话修改前自动备份'
          : source === 'mcp'
          ? 'MCP 修改前自动备份'
          : '变更前自动备份';
      await db.run(
        `INSERT INTO idea_board_versions (id, board_id, version, source, note, content, created_at)
         VALUES (?, ?, ?, 'manual', ?, ?, ?)`,
        [randomUUID(), id, nextVersion, backupNote, existing.content, now]
      );
      wroteSnapshot = true;
    }

    nextVersion += 1;
    await db.run(
      `INSERT INTO idea_board_versions (id, board_id, version, source, note, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), id, nextVersion, source, (patch.note ?? '').slice(0, 160), nextContent, now]
    );
    wroteSnapshot = true;
  } else if (source === 'manual' && patch.recordVersion !== false && contentChanged) {
    // 普通手动自动保存：默认不增加版本号；距上次快照满 10 分钟且内容有差异时自动存一个检查点
    const elapsedMs = latest ? Date.now() - parseSnapshotTimeMs(latest.created_at) : Infinity;
    const differsFromLatest = !latest || nextContent !== latest.content;
    if (differsFromLatest && elapsedMs >= AUTO_CHECKPOINT_INTERVAL_MS) {
      nextVersion += 1;
      await db.run(
        `INSERT INTO idea_board_versions (id, board_id, version, source, note, content, created_at)
         VALUES (?, ?, ?, 'manual', '自动存档', ?, ?)`,
        [randomUUID(), id, nextVersion, nextContent, now]
      );
      wroteSnapshot = true;
    }
  }

  if (wroteSnapshot) {
    await pruneVersions(db, id);
  }

  await db.run(
    `UPDATE idea_boards
     SET title = ?, content = ?, summary_text = ?, folder_id = ?, is_pinned = ?, version = ?, sync_rev = ?, updated_at = ?
     WHERE id = ?`,
    [
      nextTitle,
      nextContent,
      nextSummary,
      nextFolderId,
      nextPinned ? 1 : 0,
      nextVersion,
      nextSyncRev,
      now,
      id,
    ]
  );

  await upsertFtsIdea({
    id,
    kind: existing.kind,
    title: nextTitle,
    summary_text: nextSummary,
  });
  bumpDomainVersion('ideas', 'brain');

  return {
    ...existing,
    title: nextTitle,
    content: nextContent,
    summary_text: nextSummary,
    folder_id: nextFolderId,
    is_pinned: nextPinned,
    version: nextVersion,
    sync_rev: nextSyncRev,
    updated_at: now,
  };
}

export async function saveIdeaBoardSnapshot(
  boardId: string,
  note?: string
): Promise<{
  created: boolean;
  board: IdeaBoardRecord;
  versions: IdeaBoardVersionRecord[];
  message: string;
} | null> {
  const db = await getDb();
  const board = await getIdeaBoard(boardId);
  if (!board) return null;

  const latest = await getLatestSnapshot(db, boardId);
  const trimmedNote = (note ?? '').trim().slice(0, 160);

  if (latest && latest.content === board.content && !trimmedNote) {
    const versions = await listIdeaBoardVersions(boardId, 30);
    return {
      created: false,
      board,
      versions,
      message: '当前画布与最新版本一致，无需重复存档',
    };
  }

  const nextVersion = (latest?.version ?? board.version ?? 0) + 1;
  const nextSyncRev = board.sync_rev + 1;
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO idea_board_versions (id, board_id, version, source, note, content, created_at)
     VALUES (?, ?, ?, 'manual', ?, ?, ?)`,
    [randomUUID(), boardId, nextVersion, trimmedNote || '手动存档', board.content, now]
  );
  await pruneVersions(db, boardId);

  await db.run(
    `UPDATE idea_boards
     SET version = ?, sync_rev = ?, updated_at = ?
     WHERE id = ?`,
    [nextVersion, nextSyncRev, now, boardId]
  );
  bumpDomainVersion('ideas', 'brain');

  const updatedBoard: IdeaBoardRecord = {
    ...board,
    version: nextVersion,
    sync_rev: nextSyncRev,
    updated_at: now,
  };
  const versions = await listIdeaBoardVersions(boardId, 30);
  return {
    created: true,
    board: updatedBoard,
    versions,
    message: `已保存版本 v${nextVersion}`,
  };
}

export async function deleteIdeaBoard(id: string): Promise<boolean> {
  const db = await getDb();
  const res = await db.run(`DELETE FROM idea_boards WHERE id = ?`, [id]);
  if (!res.changes) return false;
  await deleteFtsIdea(id);
  bumpDomainVersion('ideas', 'brain');
  return true;
}

export async function listIdeaBoardVersions(
  boardId: string,
  limit = 25
): Promise<IdeaBoardVersionRecord[]> {
  const db = await getDb();
  const safeLimit = Math.min(50, Math.max(1, limit));
  const rows = (await db.all(
    `SELECT id, board_id, version, source, note, content, created_at
     FROM idea_board_versions
     WHERE board_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    [boardId, safeLimit]
  )) as VersionRow[];
  return rows.map(mapVersionRow);
}

export async function restoreIdeaBoardVersion(
  boardId: string,
  versionId: string
): Promise<IdeaBoardRecord | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT id, board_id, version, source, note, content, created_at
     FROM idea_board_versions
     WHERE id = ? AND board_id = ?`,
    [versionId, boardId]
  )) as VersionRow | undefined;
  if (!row) return null;

  return updateIdeaBoard(boardId, {
    content: String(row.content ?? ''),
    source: 'manual',
    note: `恢复至版本 v${row.version}`,
    recordVersion: true,
  });
}
