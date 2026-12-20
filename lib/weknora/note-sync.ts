import { createHash } from 'node:crypto';
import { getDb } from '@/lib/db';
import {
  wkCreateManualKnowledge,
  wkDeleteKnowledge,
  wkGetKnowledgeBase,
  wkUpdateManualKnowledge,
} from '@/lib/weknora/client';
import {
  createKnowledgeBaseWithMeta,
  syncModelsToWeKnora,
} from '@/lib/weknora/service';
import {
  deleteDocumentMeta,
  getKbSettings,
  recordDocumentMeta,
  setKbPermission,
  updateKbSettings,
} from '@/lib/weknora/settings';

const NOTES_KB_NAME = '我的笔记';
const NOTES_KB_DESCRIPTION = '由 NewMind「笔记」模块自动增量同步的专属知识库';

type LocalNoteRow = {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  updated_at: string;
};

type SyncMapRow = {
  note_id: string;
  kb_id: string;
  weknora_knowledge_id: string;
  content_hash: string;
  note_title: string;
  synced_at: string;
};

export type NoteSyncSummary = {
  kbId: string;
  totalNotes: number;
  created: number;
  updated: number;
  deleted: number;
  skipped: number;
  failed: number;
  errors: string[];
};

function computeNoteHash(title: string, content: string, tags: string[]): string {
  const payload = JSON.stringify({
    title: title.trim(),
    content,
    tags: [...tags].sort(),
  });
  return createHash('sha256').update(payload).digest('hex');
}

function formatNoteMarkdown(note: LocalNoteRow, folderName: string | null, tags: string[]): string {
  const metaLines: string[] = [];
  if (folderName) metaLines.push(`目录：${folderName}`);
  if (tags.length > 0) metaLines.push(`标签：${tags.map((t) => `#${t}`).join(' ')}`);
  const header = metaLines.length > 0 ? `> ${metaLines.join(' | ')}\n\n` : '';
  return `${header}${note.content || ''}`.trim() || note.title;
}

export async function ensureNotesKnowledgeBase(): Promise<string> {
  const kbSettings = await getKbSettings();
  if (kbSettings.notesKbId) {
    try {
      await wkGetKnowledgeBase(kbSettings.notesKbId);
      return kbSettings.notesKbId;
    } catch {
      // 远端知识库已被删，重新创建并清空旧映射
      const db = await getDb();
      await db.run('DELETE FROM kb_note_sync');
    }
  }

  await syncModelsToWeKnora();
  const created = await createKnowledgeBaseWithMeta({
    name: NOTES_KB_NAME,
    description: NOTES_KB_DESCRIPTION,
    mcpAccess: 'readonly',
    isNotesKb: true,
  });

  await updateKbSettings({ notesKbId: created.id });
  await setKbPermission(created.id, 'readonly', true);
  return created.id;
}

export async function getNoteSyncStatus(): Promise<{
  notesKbId: string;
  autoSync: boolean;
  totalNotes: number;
  syncedNotes: number;
  pendingNotes: number;
  lastSyncedAt: string | null;
}> {
  const db = await getDb();
  const kbSettings = await getKbSettings();

  const notes = (await db.all(
    'SELECT id, title, content, folder_id, updated_at FROM notes'
  )) as LocalNoteRow[];
  const tagRows = (await db.all('SELECT note_id, tag FROM note_tags')) as Array<{
    note_id: string;
    tag: string;
  }>;
  const syncRows = (await db.all('SELECT * FROM kb_note_sync')) as SyncMapRow[];

  const tagsByNote = new Map<string, string[]>();
  for (const r of tagRows) {
    const arr = tagsByNote.get(r.note_id) || [];
    arr.push(r.tag);
    tagsByNote.set(r.note_id, arr);
  }

  const syncMap = new Map(syncRows.map((r) => [r.note_id, r]));
  let syncedNotes = 0;
  let pendingNotes = 0;
  let lastSyncedAt: string | null = null;

  for (const r of syncRows) {
    if (!lastSyncedAt || r.synced_at > lastSyncedAt) {
      lastSyncedAt = r.synced_at;
    }
  }

  for (const note of notes) {
    const hash = computeNoteHash(note.title, note.content, tagsByNote.get(note.id) || []);
    const existing = syncMap.get(note.id);
    if (existing && existing.content_hash === hash) {
      syncedNotes += 1;
    } else {
      pendingNotes += 1;
    }
  }

  const noteIdSet = new Set(notes.map((n) => n.id));
  for (const r of syncRows) {
    if (!noteIdSet.has(r.note_id)) {
      pendingNotes += 1;
    }
  }

  return {
    notesKbId: kbSettings.notesKbId,
    autoSync: kbSettings.notesAutoSync,
    totalNotes: notes.length,
    syncedNotes,
    pendingNotes,
    lastSyncedAt,
  };
}

export async function syncSingleNoteToKb(noteId: string): Promise<'created' | 'updated' | 'deleted' | 'skipped'> {
  const db = await getDb();
  const kbId = await ensureNotesKnowledgeBase();

  const note = (await db.get(
    'SELECT id, title, content, folder_id, updated_at FROM notes WHERE id = ?',
    [noteId]
  )) as LocalNoteRow | undefined;

  const existingSync = (await db.get('SELECT * FROM kb_note_sync WHERE note_id = ?', [
    noteId,
  ])) as SyncMapRow | undefined;

  if (!note) {
    if (existingSync) {
      try {
        await wkDeleteKnowledge(existingSync.weknora_knowledge_id);
      } catch {}
      await deleteDocumentMeta(existingSync.weknora_knowledge_id);
      await db.run('DELETE FROM kb_note_sync WHERE note_id = ?', [noteId]);
      return 'deleted';
    }
    return 'skipped';
  }

  const tagRows = (await db.all('SELECT tag FROM note_tags WHERE note_id = ?', [
    noteId,
  ])) as Array<{ tag: string }>;
  const tags = tagRows.map((r) => r.tag);
  const hash = computeNoteHash(note.title, note.content, tags);

  if (existingSync && existingSync.kb_id === kbId && existingSync.content_hash === hash) {
    return 'skipped';
  }

  let folderName: string | null = null;
  if (note.folder_id) {
    const folderRow = (await db.get('SELECT name FROM note_folders WHERE id = ?', [
      note.folder_id,
    ])) as { name?: string } | undefined;
    folderName = folderRow?.name ?? null;
  }

  const markdown = formatNoteMarkdown(note, folderName, tags);
  const title = note.title.trim() || '未命名笔记';

  if (existingSync && existingSync.kb_id === kbId) {
    try {
      await wkUpdateManualKnowledge(existingSync.weknora_knowledge_id, {
        title,
        content: markdown,
      });
      await db.run(
        `UPDATE kb_note_sync
         SET content_hash = ?, note_title = ?, synced_at = datetime('now')
         WHERE note_id = ?`,
        [hash, title, note.id]
      );
      return 'updated';
    } catch {
      // 若上游记录已丢失，回退重新创建
    }
  }

  const created = await wkCreateManualKnowledge(kbId, {
    title,
    content: markdown,
    channel: 'web',
  });

  await recordDocumentMeta({
    knowledgeId: created.id,
    kbId,
    sourceOrigin: 'note_sync',
    noteId: note.id,
  });

  await db.run(
    `INSERT INTO kb_note_sync (note_id, kb_id, weknora_knowledge_id, content_hash, note_title, synced_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(note_id) DO UPDATE SET
       kb_id = excluded.kb_id,
       weknora_knowledge_id = excluded.weknora_knowledge_id,
       content_hash = excluded.content_hash,
       note_title = excluded.note_title,
       synced_at = datetime('now')`,
    [note.id, kbId, created.id, hash, title]
  );

  return 'created';
}

export async function syncAllNotesToKb(): Promise<NoteSyncSummary> {
  const db = await getDb();
  const kbId = await ensureNotesKnowledgeBase();

  const notes = (await db.all(
    'SELECT id, title, content, folder_id, updated_at FROM notes ORDER BY updated_at DESC'
  )) as LocalNoteRow[];
  const syncRows = (await db.all('SELECT * FROM kb_note_sync')) as SyncMapRow[];

  const summary: NoteSyncSummary = {
    kbId,
    totalNotes: notes.length,
    created: 0,
    updated: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
    errors: [],
  };

  for (const note of notes) {
    try {
      const outcome = await syncSingleNoteToKb(note.id);
      if (outcome === 'created') summary.created += 1;
      else if (outcome === 'updated') summary.updated += 1;
      else if (outcome === 'skipped') summary.skipped += 1;
    } catch (err) {
      summary.failed += 1;
      summary.errors.push(
        `《${note.title}》: ${err instanceof Error ? err.message : '同步失败'}`
      );
    }
  }

  const liveNoteIds = new Set(notes.map((n) => n.id));
  for (const row of syncRows) {
    if (!liveNoteIds.has(row.note_id)) {
      try {
        await wkDeleteKnowledge(row.weknora_knowledge_id);
      } catch {}
      await deleteDocumentMeta(row.weknora_knowledge_id);
      await db.run('DELETE FROM kb_note_sync WHERE note_id = ?', [row.note_id]);
      summary.deleted += 1;
    }
  }

  return summary;
}

const pendingAutoSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * 防抖静默自动同步：仅当用户开启 notesAutoSync 且已配置 Embedding 时后台执行，绝不阻塞笔记保存。
 */
export function scheduleAutoNoteSync(noteId: string): void {
  const existing = pendingAutoSyncTimers.get(noteId);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    pendingAutoSyncTimers.delete(noteId);
    void (async () => {
      try {
        const kbSettings = await getKbSettings();
        if (!kbSettings.notesAutoSync) return;
        if (!kbSettings.embeddingModel && !kbSettings.weknoraEmbeddingModelId) return;
        await syncSingleNoteToKb(noteId);
      } catch (err) {
        console.warn(`[kb:auto-note-sync] 同步笔记 ${noteId} 失败:`, err);
      }
    })();
  }, 3000);

  pendingAutoSyncTimers.set(noteId, timer);
}
