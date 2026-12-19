import { type MemoRecord } from '@/lib/memos';
import { buildFolderPathMap } from '@/lib/notes';
import {
  createNote,
  deleteNote,
  ensureFolderPath,
  getNote,
  listNoteFolders,
  listNotes,
  updateNote,
} from '@/lib/services/notes';

export type { MemoRecord };

function toMemoRecord(
  note: {
    id: string;
    title: string;
    content: string;
    folder_id: string | null;
    is_pinned: boolean;
    created_at: string;
    updated_at: string;
  },
  folderPaths: Map<string, string[]>
): MemoRecord {
  const pathParts = note.folder_id ? folderPaths.get(note.folder_id) : undefined;
  return {
    id: note.id,
    title: note.title,
    content: note.content,
    category: pathParts && pathParts.length > 0 ? pathParts.join('/') : null,
    is_pinned: note.is_pinned,
    created_at: note.created_at,
    updated_at: note.updated_at,
  };
}

export async function listMemos(
  query: { keyword?: string; category?: string; limit?: number } = {}
): Promise<MemoRecord[]> {
  const [folders, notes] = await Promise.all([
    listNoteFolders(),
    listNotes({ keyword: query.keyword, limit: query.limit ?? 50 }),
  ]);
  const folderPaths = buildFolderPathMap(folders);
  const mapped = notes.map((n) => toMemoRecord(n, folderPaths));
  const categoryFilter = query.category?.trim();
  if (!categoryFilter) return mapped;
  return mapped.filter((m) => m.category === categoryFilter);
}

export async function getMemo(id: string): Promise<MemoRecord | null> {
  const [folders, note] = await Promise.all([listNoteFolders(), getNote(id)]);
  if (!note) return null;
  const folderPaths = buildFolderPathMap(folders);
  return toMemoRecord(note, folderPaths);
}

export async function createMemo(input: {
  title?: string;
  content?: string;
  category?: string | null;
  is_pinned?: boolean;
}): Promise<MemoRecord> {
  const folderId =
    input.category && input.category.trim()
      ? await ensureFolderPath(input.category.split('/'))
      : null;
  const created = await createNote({
    title: input.title,
    content: input.content,
    folder_id: folderId,
    is_pinned: input.is_pinned,
  });
  const folders = await listNoteFolders();
  return toMemoRecord(created, buildFolderPathMap(folders));
}

export async function updateMemo(
  id: string,
  patch: { title?: string; content?: string; category?: string | null; is_pinned?: boolean }
): Promise<MemoRecord | null> {
  let folderId: string | null | undefined = undefined;
  if (patch.category !== undefined) {
    folderId =
      patch.category && patch.category.trim()
        ? await ensureFolderPath(patch.category.split('/'))
        : null;
  }
  const updated = await updateNote(id, {
    title: patch.title,
    content: patch.content,
    folder_id: folderId,
    is_pinned: patch.is_pinned,
  });
  if (!updated) return null;
  const folders = await listNoteFolders();
  return toMemoRecord(updated, buildFolderPathMap(folders));
}

export async function deleteMemo(id: string): Promise<boolean> {
  return deleteNote(id);
}
