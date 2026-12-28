'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FilePlus2,
  FileText,
  MoreHorizontal,
  PanelLeft,
  Star,
  Trash2,
} from 'lucide-react';
import {
  buildFolderPathMap,
  countNoteWords,
  extractOutline,
  formatNoteFullTime,
  formatNoteTime,
  sortNotes,
  type NoteDetail,
  type NoteFolder,
  type NoteRecord,
} from '@/lib/notes';
import { useResizablePane } from '@/hooks/useResizablePane';
import ConfirmDialog from '@/components/ConfirmDialog';
import NotionTipTapEditor from '@/components/notes/NotionTipTapEditor';
import NoteExplorerPane from '@/components/notes/NoteExplorerPane';
import { OPEN_NOTE_EVENT, openCommandPalette } from '@/components/CommandPalette';
import { isImeComposing } from '@/lib/ime';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const ACTIVE_NOTE_STORAGE_KEY = 'newmind-notes-active-note';
const LEFT_COLLAPSED_KEY = 'newmind-notes-left-collapsed';

export default function NotesWorkspace() {
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<NoteDetail | null>(null);

  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');

  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [isTypingFocus, setIsTypingFocus] = useState(false);
  const [activeOutlineIdx, setActiveOutlineIdx] = useState(0);

  const [enterTitleToken, setEnterTitleToken] = useState(0);
  const [focusStartToken, setFocusStartToken] = useState(0);
  const [focusEndToken, setFocusEndToken] = useState(0);
  const [jumpToLine, setJumpToLine] = useState<{ line: number; token: number } | null>(null);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [isSaving, setIsSaving] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone?: 'normal' | 'error' } | null>(null);

  const [noteToDelete, setNoteToDelete] = useState<NoteRecord | null>(null);
  const [deletingNote, setDeletingNote] = useState(false);
  const [folderToDelete, setFolderToDelete] = useState<NoteFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusTitleIdRef = useRef<string | null>(null);
  const activeNoteIdRef = useRef<string | null>(null);
  const detailReqIdRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);

  // Track the exact latest draft so async save responses never overwrite newer edits
  // and beforeunload/unmount flushes always persist the freshest text.
  const latestDraftRef = useRef<{
    id: string | null;
    title: string;
    content: string;
    folder_id: string | null;
    is_pinned: boolean;
    dirty: boolean;
  }>({
    id: null,
    title: '',
    content: '',
    folder_id: null,
    is_pinned: false,
    dirty: false,
  });

  const leftPane = useResizablePane({
    storageKey: 'newmind-notes-left-width',
    defaultWidth: 232,
    minWidth: 192,
    maxWidth: 340,
    direction: 'right',
  });

  const showToast = useCallback((text: string, tone: 'normal' | 'error' = 'normal') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ text, tone });
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const setTransientSaveState = useCallback((state: SaveState) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSaveState(state);
    if (state === 'saved') {
      saveTimerRef.current = setTimeout(() => setSaveState('idle'), 1200);
    }
  }, []);

  const handleTypingActivity = useCallback(() => {
    setIsTypingFocus(true);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => setIsTypingFocus(false), 2600);
  }, []);

  const resetEditorActionTokens = useCallback(() => {
    setEnterTitleToken(0);
    setFocusStartToken(0);
    setFocusEndToken(0);
    setJumpToLine(null);
  }, []);

  const folderPaths = useMemo(() => buildFolderPathMap(folders), [folders]);
  const outline = useMemo(() => extractOutline(draftContent), [draftContent]);

  const isDirty = useMemo(() => {
    if (!activeDetail || activeDetail.id !== activeNoteId) return false;
    const effectiveTitle = draftTitle.trim() || '无标题';
    if (
      !draftTitle.trim() &&
      !draftContent.trim() &&
      (activeDetail.title === '无标题' || activeDetail.title === '未命名笔记') &&
      !activeDetail.content.trim()
    ) {
      return false;
    }
    return effectiveTitle !== activeDetail.title || draftContent !== activeDetail.content;
  }, [activeDetail, activeNoteId, draftContent, draftTitle]);

  useEffect(() => {
    activeNoteIdRef.current = activeNoteId;
  }, [activeNoteId]);

  useEffect(() => {
    latestDraftRef.current = {
      id: activeDetail && activeDetail.id === activeNoteId ? activeNoteId : null,
      title: draftTitle,
      content: draftContent,
      folder_id: activeDetail?.folder_id ?? null,
      is_pinned: activeDetail?.is_pinned ?? false,
      dirty: isDirty,
    };
  }, [activeDetail, activeNoteId, draftContent, draftTitle, isDirty]);

  const editorFlushRef = useRef<(() => string | null) | null>(null);

  const flushPendingEditorContent = useCallback((): string | null => {
    const flushed = editorFlushRef.current?.() ?? null;
    if (typeof flushed === 'string' && latestDraftRef.current.id) {
      latestDraftRef.current.content = flushed;
      latestDraftRef.current.dirty = true;
    }
    return flushed;
  }, []);

  // Flush unsaved edits on visibilitychange / pagehide / beforeunload / route unmount
  useEffect(() => {
    const KEEPALIVE_MAX_BYTES = 60 * 1024;

    const flushUnsaved = (preferKeepalive: boolean) => {
      flushPendingEditorContent();
      const snap = latestDraftRef.current;
      if (!snap.id || !snap.dirty) return false;
      const body = JSON.stringify({
        title: snap.title.trim() || '无标题',
        content: snap.content,
        folder_id: snap.folder_id,
        is_pinned: snap.is_pinned,
      });
      const byteSize = new Blob([body]).size;
      const canKeepalive = byteSize <= KEEPALIVE_MAX_BYTES;
      try {
        void fetch(`/api/notes/${snap.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          ...(preferKeepalive && canKeepalive ? { keepalive: true } : {}),
          body,
        });
      } catch {
        // ignore
      }
      return preferKeepalive && !canKeepalive;
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const tooLargeForKeepalive = flushUnsaved(true);
      if (tooLargeForKeepalive || inFlightSaveRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushUnsaved(false);
      }
    };

    const onPageHide = () => {
      flushUnsaved(true);
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      detailAbortRef.current?.abort();
      flushUnsaved(false);
    };
  }, [flushPendingEditorContent]);

  // Auto-resize Notion-style title textarea
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draftTitle, activeDetail?.id]);

  // Auto-focus title when a newly created note renders
  useEffect(() => {
    if (
      activeDetail &&
      pendingFocusTitleIdRef.current === activeDetail.id &&
      titleRef.current
    ) {
      pendingFocusTitleIdRef.current = null;
      requestAnimationFrame(() => {
        titleRef.current?.focus();
      });
    }
  }, [activeDetail]);

  // Load persisted sidebar preference once
  useEffect(() => {
    try {
      if (localStorage.getItem(LEFT_COLLAPSED_KEY) === '1') setLeftCollapsed(true);
    } catch {
      // ignore
    }
  }, []);

  // Persist active note ID
  useEffect(() => {
    if (isLoading) return;
    try {
      if (activeNoteId) localStorage.setItem(ACTIVE_NOTE_STORAGE_KEY, activeNoteId);
      else localStorage.removeItem(ACTIVE_NOTE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, [activeNoteId, isLoading]);

  const fetchMeta = useCallback(async () => {
    const res = await fetch('/api/notes?meta=1');
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || '读取笔记失败');
    const loadedNotes = sortNotes((Array.isArray(data.notes) ? data.notes : []) as NoteRecord[]);
    const loadedFolders = (Array.isArray(data.folders) ? data.folders : []) as NoteFolder[];
    setNotes(loadedNotes);
    setFolders(loadedFolders);
    return { notes: loadedNotes, folders: loadedFolders };
  }, []);

  const fetchNoteDetail = useCallback(async (id: string) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const reqId = ++detailReqIdRef.current;

    try {
      const detailRes = await fetch(`/api/notes/${id}`, { signal: controller.signal });
      if (controller.signal.aborted || detailReqIdRef.current !== reqId) return;
      if (activeNoteIdRef.current !== id) return;

      if (detailRes.ok) {
        const detail = (await detailRes.json()) as NoteDetail;
        if (controller.signal.aborted || detailReqIdRef.current !== reqId) return;
        if (activeNoteIdRef.current !== id) return;

        setActiveDetail(detail);
        setDraftTitle(
          (detail.title === '无标题' || detail.title === '未命名笔记') && !detail.content.trim()
            ? ''
            : detail.title
        );
        setDraftContent(detail.content);
      } else {
        showToast('加载笔记内容失败', 'error');
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      console.error(e);
      if (detailReqIdRef.current === reqId) {
        showToast('加载笔记内容失败', 'error');
      }
    }
  }, [showToast]);

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setIsLoading(true);
        const { notes: loadedNotes } = await fetchMeta();
        if (cancelled) return;

        const validIds = new Set(loadedNotes.map((n) => n.id));
        let restoredActive: string | null = null;

        const urlNoteId =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('noteId')?.trim() || null
            : null;
        if (urlNoteId && validIds.has(urlNoteId)) {
          restoredActive = urlNoteId;
        }

        if (!restoredActive) {
          try {
            const saved = localStorage.getItem(ACTIVE_NOTE_STORAGE_KEY);
            if (saved && validIds.has(saved)) {
              restoredActive = saved;
            }
          } catch {
            // ignore
          }
        }

        if (!restoredActive && loadedNotes.length > 0) {
          restoredActive = loadedNotes[0].id;
        }

        setActiveNoteId(restoredActive);
      } catch (e) {
        console.error(e);
        showToast('读取笔记失败', 'error');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [fetchMeta, showToast]);

  // Fetch active note detail whenever activeNoteId changes
  useEffect(() => {
    setIsScrolled(false);
    setIsTypingFocus(false);
    setActiveOutlineIdx(0);
    resetEditorActionTokens();
    if (!activeNoteId) {
      detailAbortRef.current?.abort();
      detailReqIdRef.current += 1;
      setActiveDetail(null);
      setDraftTitle('');
      setDraftContent('');
      return;
    }
    // Skip re-fetching if we just created this exact note locally
    if (activeDetail?.id === activeNoteId) return;
    void fetchNoteDetail(activeNoteId);
  }, [activeDetail?.id, activeNoteId, fetchNoteDetail, resetEditorActionTokens]);

  const saveCurrentNote = useCallback(
    async ({
      force = false,
      patchOverride,
    }: {
      force?: boolean;
      patchOverride?: Partial<Pick<NoteRecord, 'is_pinned' | 'folder_id'>>;
    } = {}): Promise<boolean> => {
      flushPendingEditorContent();
      if (inFlightSaveRef.current) {
        const prevOk = await inFlightSaveRef.current;
        if (!prevOk && !force && !patchOverride) {
          return false;
        }
        flushPendingEditorContent();
      }

      const snap = latestDraftRef.current;
      const sentId = snap.id;
      if (!sentId || sentId !== activeNoteIdRef.current) return true;
      if (!force && !patchOverride && !snap.dirty) return true;

      const sentTitle = snap.title.trim() || '无标题';
      const sentContent = snap.content;
      const sentFolderId =
        patchOverride?.folder_id !== undefined ? patchOverride.folder_id : snap.folder_id;
      const sentPinned =
        patchOverride?.is_pinned !== undefined ? patchOverride.is_pinned : snap.is_pinned;

      const run = (async (): Promise<boolean> => {
        try {
          setIsSaving(true);
          setTransientSaveState('saving');
          const res = await fetch(`/api/notes/${sentId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: sentTitle,
              content: sentContent,
              folder_id: sentFolderId,
              is_pinned: sentPinned,
            }),
          });
          const data = (await res.json()) as NoteDetail & { error?: string };
          if (!res.ok) throw new Error(data?.error || '保存失败');

          // Only update activeDetail baseline if we're still on the same note;
          // NEVER overwrite draftTitle / draftContent so mid-flight typing is never clobbered.
          if (latestDraftRef.current.id === sentId) {
            setActiveDetail(data);
            const stillSameDraft =
              (latestDraftRef.current.title.trim() || '无标题') === sentTitle &&
              latestDraftRef.current.content === sentContent;
            if (stillSameDraft) {
              latestDraftRef.current.dirty = false;
            }
          }

          setNotes((prev) =>
            sortNotes(
              prev.map((n) =>
                n.id === data.id
                  ? {
                      ...n,
                      title: data.title,
                      content: data.content,
                      folder_id: data.folder_id,
                      is_pinned: data.is_pinned,
                      word_count: data.word_count,
                      tags: data.tags,
                      updated_at: data.updated_at,
                    }
                  : n
              )
            )
          );

          setTransientSaveState('saved');
          return true;
        } catch (e) {
          console.error(e);
          setTransientSaveState('error');
          showToast(e instanceof Error ? e.message : '保存失败', 'error');
          return false;
        } finally {
          setIsSaving(false);
        }
      })();

      inFlightSaveRef.current = run;
      try {
        return await run;
      } finally {
        if (inFlightSaveRef.current === run) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [flushPendingEditorContent, setTransientSaveState, showToast]
  );

  // Debounced auto-save (800ms)
  useEffect(() => {
    if (!activeNoteId || !isDirty || isSaving) return;
    const timer = window.setTimeout(() => {
      void saveCurrentNote();
    }, 800);
    return () => window.clearTimeout(timer);
  }, [activeNoteId, draftContent, draftTitle, isDirty, isSaving, saveCurrentNote]);

  const openNote = useCallback(
    async (id: string) => {
      if (id === activeNoteId) return;
      flushPendingEditorContent();
      if (activeNoteId && (isDirty || latestDraftRef.current.dirty || inFlightSaveRef.current)) {
        const saved = await saveCurrentNote();
        if (!saved) return;
      }
      resetEditorActionTokens();
      setActiveDetail(null);
      setActiveNoteId(id);
      setSaveState('idle');
      setMoreMenuOpen(false);
    },
    [activeNoteId, flushPendingEditorContent, isDirty, resetEditorActionTokens, saveCurrentNote]
  );

  const handleCreateNote = useCallback(
    async (folderId?: string | null, customTitle?: string) => {
      flushPendingEditorContent();
      if (activeNoteId && (isDirty || latestDraftRef.current.dirty || inFlightSaveRef.current)) {
        const saved = await saveCurrentNote();
        if (!saved) return;
      }
      try {
        const res = await fetch('/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: customTitle || '无标题',
            content: '',
            folder_id: folderId ?? null,
          }),
        });
        const created = (await res.json()) as NoteDetail & { error?: string };
        if (!res.ok) throw new Error(created?.error || '创建失败');

        detailAbortRef.current?.abort();
        detailReqIdRef.current += 1;
        resetEditorActionTokens();
        pendingFocusTitleIdRef.current = created.id;
        setNotes((prev) => sortNotes([created, ...prev]));
        setActiveNoteId(created.id);
        setActiveDetail(created);
        // Start blank when untitled so user can type immediately without erasing "无标题"
        setDraftTitle(customTitle ? created.title : '');
        setDraftContent('');
        setSaveState('idle');
      } catch (e) {
        showToast(e instanceof Error ? e.message : '创建笔记失败', 'error');
      }
    },
    [
      activeNoteId,
      flushPendingEditorContent,
      isDirty,
      resetEditorActionTokens,
      saveCurrentNote,
      showToast,
    ]
  );

  const handleTogglePinNote = useCallback(
    async (note: NoteRecord) => {
      const nextPinned = !note.is_pinned;
      if (note.id === activeNoteId) {
        await saveCurrentNote({ force: true, patchOverride: { is_pinned: nextPinned } });
        return;
      }
      try {
        const res = await fetch(`/api/notes/${note.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_pinned: nextPinned }),
        });
        if (!res.ok) throw new Error('操作失败');
        setNotes((prev) =>
          sortNotes(prev.map((n) => (n.id === note.id ? { ...n, is_pinned: nextPinned } : n)))
        );
      } catch (e) {
        showToast(e instanceof Error ? e.message : '操作失败', 'error');
      }
    },
    [activeNoteId, saveCurrentNote, showToast]
  );

  // Folder operations
  const handleCreateFolder = async (name: string, parentId?: string | null) => {
    try {
      const res = await fetch('/api/notes/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parent_id: parentId ?? null }),
      });
      if (!res.ok) throw new Error('创建文件夹失败');
      await fetchMeta();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '创建文件夹失败', 'error');
    }
  };

  const handleRenameFolder = async (id: string, name: string) => {
    try {
      const res = await fetch(`/api/notes/folders/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error('重命名失败');
      await fetchMeta();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '重命名失败', 'error');
    }
  };

  const handleToggleFolderExpand = (folder: NoteFolder) => {
    const nextExpanded = !folder.is_expanded;
    setFolders((prev) =>
      prev.map((f) => (f.id === folder.id ? { ...f, is_expanded: nextExpanded } : f))
    );
    void fetch(`/api/notes/folders/${folder.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_expanded: nextExpanded }),
    }).catch(() => {});
  };

  const handleConfirmDeleteFolder = async () => {
    if (!folderToDelete) return;
    try {
      setDeletingFolder(true);
      const res = await fetch(`/api/notes/folders/${folderToDelete.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) throw new Error('删除文件夹失败');
      setFolderToDelete(null);
      const { notes: refreshedNotes } = await fetchMeta();
      // Preserve unsaved draft by only syncing folder_id on activeDetail instead of re-fetching content
      if (activeNoteIdRef.current) {
        const refreshed = refreshedNotes.find((n) => n.id === activeNoteIdRef.current);
        if (refreshed) {
          setActiveDetail((prev) =>
            prev && prev.id === refreshed.id ? { ...prev, folder_id: refreshed.folder_id } : prev
          );
        }
      }
      showToast('已删除文件夹，笔记已保留');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除文件夹失败', 'error');
    } finally {
      setDeletingFolder(false);
    }
  };

  const handleMoveNoteToFolder = async (noteId: string, folderId: string | null) => {
    try {
      const res = await fetch(`/api/notes/${noteId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_id: folderId }),
      });
      if (!res.ok) throw new Error('移动笔记失败');
      await fetchMeta();
      if (noteId === activeNoteId) {
        setActiveDetail((prev) => (prev ? { ...prev, folder_id: folderId } : prev));
      }
      showToast('已移动笔记');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '移动笔记失败', 'error');
    }
  };

  const handleMoveFolderToParent = async (folderId: string, parentId: string | null) => {
    try {
      const res = await fetch(`/api/notes/folders/${folderId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parent_id: parentId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '移动文件夹失败');
      await fetchMeta();
      showToast('已移动文件夹');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '移动文件夹失败', 'error');
    }
  };

  const handleConfirmDeleteNote = async () => {
    if (!noteToDelete) return;
    const deletedId = noteToDelete.id;
    try {
      setDeletingNote(true);
      const res = await fetch(`/api/notes/${deletedId}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) throw new Error('删除笔记失败');
      setNoteToDelete(null);
      const remaining = notes.filter((n) => n.id !== deletedId);
      setNotes(remaining);
      if (deletedId === activeNoteId) {
        detailAbortRef.current?.abort();
        detailReqIdRef.current += 1;
        resetEditorActionTokens();
        setActiveDetail(null);
        setActiveNoteId(remaining[0]?.id ?? null);
      }
      void fetchMeta();
      showToast('已删除笔记');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除笔记失败', 'error');
    } finally {
      setDeletingNote(false);
    }
  };

  const handleUploadImage = useCallback(
    async (file: File): Promise<string | null> => {
      try {
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch('/api/notes/assets', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || '图片上传失败');
        showToast('图片已插入');
        return String(data.url);
      } catch (e) {
        showToast(e instanceof Error ? e.message : '图片上传失败', 'error');
        return null;
      }
    },
    [showToast]
  );

  const handleImportFiles = async (fileList: FileList) => {
    try {
      setIsImporting(true);
      const fd = new FormData();
      for (const file of Array.from(fileList)) {
        fd.append('files', file);
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        fd.append('paths', rel);
      }
      const res = await fetch('/api/notes/import', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '导入失败');
      await fetchMeta();
      showToast(
        `已导入 ${data.importedNotes} 篇笔记${data.importedAssets ? `、${data.importedAssets} 张图片` : ''}`
      );
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导入笔记失败', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  const handleExportVault = () => {
    const a = document.createElement('a');
    a.href = '/api/notes/export';
    a.download = '';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast('正在导出全部笔记...');
  };

  const handleExportCurrentMd = () => {
    if (!activeDetail) return;
    const title = (draftTitle || activeDetail.title || '无标题').trim();
    const safeName = `${title.replace(/[\\/:*?"<>|]/g, '_')}.md`;
    const blob = new Blob([draftContent], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const toggleLeft = useCallback(() => {
    setLeftCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LEFT_COLLAPSED_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  }, []);

  const handleArrowUpFromBodyStart = useCallback(() => {
    const el = titleRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, []);

  const handleCanvasScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const container = e.currentTarget;
    setIsScrolled(container.scrollTop > 8);

    const headings = container.querySelectorAll('.nm-tiptap-prose h1, .nm-tiptap-prose h2, .nm-tiptap-prose h3, .nm-tiptap-prose h4, .nm-tiptap-prose h5, .nm-tiptap-prose h6');
    if (headings.length === 0) return;

    const containerTop = container.getBoundingClientRect().top;
    let currentIdx = 0;
    headings.forEach((h, idx) => {
      const rect = h.getBoundingClientRect();
      if (rect.top - containerTop <= 130) {
        currentIdx = idx;
      }
    });
    setActiveOutlineIdx(currentIdx);
  }, []);

  // Global keyboard shortcuts inside Notes workspace
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        void saveCurrentNote({ force: true });
      } else if (key === '\\') {
        e.preventDefault();
        toggleLeft();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveCurrentNote, toggleLeft]);

  // Listen for direct note selection from global ⌘K Command Palette
  useEffect(() => {
    const onOpenNote = (e: Event) => {
      const noteId = (e as CustomEvent<{ noteId?: string }>).detail?.noteId;
      if (noteId) {
        void openNote(noteId);
      }
    };
    window.addEventListener(OPEN_NOTE_EVENT, onOpenNote);
    return () => window.removeEventListener(OPEN_NOTE_EVENT, onOpenNote);
  }, [openNote]);

  const wordCount = useMemo(() => countNoteWords(draftContent), [draftContent]);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 300));
  const showFloatingToc = Boolean(activeDetail) && outline.length >= 2;

  return (
    <div className="relative flex h-full w-full min-w-0 min-h-0 overflow-hidden bg-[var(--surface-canvas)]">
      {/* ==================== 左栏：极简 Notion 目录 ==================== */}
      {!leftCollapsed && (
        <aside
          style={{ width: leftPane.width }}
          className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-hairline)]"
        >
          <NoteExplorerPane
            folders={folders}
            notes={notes}
            activeNoteId={activeNoteId}
            activeTitleDraft={activeDetail ? draftTitle : undefined}
            onSelectNote={(id) => void openNote(id)}
            onCreateNote={(fid) => void handleCreateNote(fid)}
            onTogglePinNote={(note) => void handleTogglePinNote(note)}
            onRequestDeleteNote={(note) => setNoteToDelete(note)}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onToggleFolderExpand={handleToggleFolderExpand}
            onDeleteFolder={(folder) => setFolderToDelete(folder)}
            onMoveNoteToFolder={handleMoveNoteToFolder}
            onMoveFolderToParent={handleMoveFolderToParent}
            onOpenQuickSwitcher={openCommandPalette}
            onImportFiles={handleImportFiles}
            onExportVault={handleExportVault}
            isImporting={isImporting}
          />
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整宽度，双击恢复默认"
            onPointerDown={leftPane.handlePointerDown}
            onDoubleClick={leftPane.resetWidth}
            className="group/resizer absolute right-0 top-0 bottom-0 z-20 flex w-[6px] translate-x-1/2 cursor-col-resize items-center justify-center"
          >
            <span
              className={`h-full w-[2px] rounded-full transition-colors ${
                leftPane.isResizing
                  ? 'bg-gray-400/80'
                  : 'bg-transparent group-hover/resizer:bg-gray-300/80'
              }`}
            />
          </div>
        </aside>
      )}

      {/* ==================== 主画布：无边框沉浸顶栏 + 纯净白纸写作区 ==================== */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
        <header
          data-tauri-drag-region
          onMouseEnter={() => setIsTypingFocus(false)}
          className={`flex h-[52px] shrink-0 items-center justify-between gap-3 px-4 transition-colors ${
            isScrolled
              ? 'border-b border-[var(--border-hairline)]'
              : 'border-b border-transparent'
          }`}
        >
          {/* 左侧：目录开关 + 轻量面包屑 */}
          <div
            className={`flex min-w-0 items-center gap-1.5 transition-opacity duration-300 ${
              isTypingFocus && !moreMenuOpen ? 'opacity-35 hover:opacity-100' : 'opacity-100'
            }`}
          >
            <button
              type="button"
              onClick={toggleLeft}
              title={leftCollapsed ? '展开侧边栏' : '收起侧边栏'}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
                leftCollapsed
                  ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                  : 'text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
              }`}
            >
              <PanelLeft className="h-4 w-4" />
            </button>

            {activeDetail && (
              <div className="flex min-w-0 items-center gap-1 text-[13px]">
                <select
                  value={activeDetail.folder_id ?? ''}
                  onChange={(e) => {
                    const nextFolderId = e.target.value || null;
                    void saveCurrentNote({
                      force: true,
                      patchOverride: { folder_id: nextFolderId },
                    });
                  }}
                  title="切换所在文件夹"
                  className="max-w-[160px] cursor-pointer truncate rounded-[var(--radius-xs)] bg-transparent px-1.5 py-0.5 text-gray-400 outline-none transition-colors hover:bg-[var(--surface-hover)] hover:text-gray-700"
                >
                  <option value="">笔记</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {(folderPaths.get(f.id) ?? [f.name]).join(' / ')}
                    </option>
                  ))}
                </select>
                <span className="shrink-0 text-gray-300">/</span>
                <span className="truncate font-medium text-gray-700">
                  {draftTitle.trim() || '无标题'}
                </span>
              </div>
            )}
          </div>

          {/* 右侧：静默保存点 + 收藏星标 + 更多菜单 */}
          {activeDetail && (
            <div
              className={`relative flex shrink-0 items-center gap-1 transition-opacity duration-300 ${
                isTypingFocus && !moreMenuOpen ? 'opacity-30 hover:opacity-100' : 'opacity-100'
              }`}
            >
              {(saveState === 'saving' || saveState === 'error' || isDirty) && (
                <span
                  className={`mr-1.5 inline-flex items-center gap-1.5 text-[12px] ${
                    saveState === 'error' ? 'text-[var(--apple-red)]' : 'text-gray-400'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      saveState === 'error'
                        ? 'bg-[var(--apple-red)]'
                        : 'bg-[var(--apple-orange)] animate-pulse'
                    }`}
                  />
                  {saveState === 'error' ? '保存失败' : '保存中'}
                </span>
              )}

              <button
                type="button"
                onClick={() => void handleTogglePinNote(activeDetail)}
                title={activeDetail.is_pinned ? '取消收藏' : '收藏笔记'}
                className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
                  activeDetail.is_pinned
                    ? 'text-[var(--apple-orange)] hover:bg-[var(--surface-sidebar-hover)]'
                    : 'text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                }`}
              >
                <Star
                  className={`h-4 w-4 ${activeDetail.is_pinned ? 'fill-amber-400' : ''}`}
                />
              </button>

              <button
                type="button"
                onClick={() => setMoreMenuOpen((prev) => !prev)}
                title="更多操作"
                className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
                  moreMenuOpen
                    ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                    : 'text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {moreMenuOpen && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setMoreMenuOpen(false)} />
                  <div className="apple-popover absolute right-0 top-9 z-30 w-52 p-1.5 text-[13px] animate-apple-pop">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleExportCurrentMd();
                      }}
                      className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5 text-gray-400" />
                      导出 Markdown
                    </button>

                    <div className="my-1.5 border-t border-[var(--border-hairline)]" />

                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setNoteToDelete(activeDetail);
                      }}
                      className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除笔记
                    </button>

                    <div
                      className="mt-1.5 border-t border-[var(--border-hairline)] px-2.5 pt-2 pb-1 text-[11px] leading-4 text-gray-400 tabular-nums"
                      title={`创建于 ${formatNoteFullTime(activeDetail.created_at)}`}
                    >
                      <div>
                        {wordCount} 字 · 约 {readMinutes} 分钟阅读
                      </div>
                      <div className="mt-0.5">
                        更新于 {formatNoteTime(activeDetail.updated_at)}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </header>

        {/* 主内容区域 */}
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center text-[13px] text-gray-400">
            加载中...
          </div>
        ) : !activeDetail ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--surface-subtle)]">
              <FileText className="h-6 w-6 text-gray-400 icon-thin" />
            </div>
            <div>
              <h3 className="text-[16px] font-semibold tracking-[-0.018em] text-gray-900">
                开始记录你的想法
              </h3>
              <p className="mt-1.5 max-w-sm text-[13px] leading-5 text-gray-400">
                直接开始写作，输入{' '}
                <code className="rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] px-1">/</code>{' '}
                即可插入标题、待办、图片或表格。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCreateNote(null)}
              className="apple-btn-primary mt-1 h-9 px-4 text-[13px] cursor-pointer"
            >
              <FilePlus2 className="h-4 w-4" />
              新建笔记
            </button>
          </div>
        ) : (
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {/* 纯净白纸滚动容器（点击留白底部自动聚焦正文末尾） */}
            <div
              ref={scrollContainerRef}
              className="h-full w-full overflow-y-auto"
              onScroll={handleCanvasScroll}
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setFocusEndToken((t) => t + 1);
                }
              }}
            >
              <div
                className="mx-auto w-full max-w-[720px] px-8 pt-12 pb-32 sm:px-12"
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    setFocusEndToken((t) => t + 1);
                  }
                }}
              >
                {/* Notion 大标题（回车新起一行，↓ 进正文首行，IME 保护） */}
                <textarea
                  ref={titleRef}
                  rows={1}
                  value={draftTitle}
                  onChange={(e) => {
                    setDraftTitle(e.target.value);
                    handleTypingActivity();
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setEnterTitleToken((t) => t + 1);
                    } else if (e.key === 'ArrowDown') {
                      const el = e.currentTarget;
                      if (el.selectionStart === el.value.length) {
                        e.preventDefault();
                        setFocusStartToken((t) => t + 1);
                      }
                    }
                  }}
                  onBlur={() => {
                    if (isDirty) void saveCurrentNote();
                  }}
                  placeholder="无标题"
                  className="w-full resize-none overflow-hidden border-none bg-transparent p-0 text-[30px] font-semibold leading-[1.25] tracking-[-0.028em] text-gray-900 outline-none placeholder:text-gray-300"
                />

                {/* Notion 所见即所得正文 */}
                <div className="mt-5">
                  <NotionTipTapEditor
                    noteId={activeDetail.id}
                    value={draftContent}
                    onChange={setDraftContent}
                    onUploadImage={handleUploadImage}
                    onTypingActivity={handleTypingActivity}
                    onArrowUpFromStart={handleArrowUpFromBodyStart}
                    enterFromTitleRequest={enterTitleToken}
                    focusStartRequest={focusStartToken}
                    focusEndRequest={focusEndToken}
                    jumpToLine={jumpToLine}
                    flushRef={editorFlushRef}
                  />
                </div>
              </div>
            </div>

            {/* Notion 风格右侧悬浮迷你大纲（带当前章节高亮） */}
            {showFloatingToc && (
              <div className="group/toc absolute right-4 top-20 z-20 hidden lg:block">
                <div className="flex cursor-pointer flex-col items-end gap-2 py-2 pl-4 pr-1">
                  {outline.slice(0, 18).map((item, idx) => {
                    const isCurrent = idx === activeOutlineIdx;
                    return (
                      <span
                        key={`${item.line}-${idx}`}
                        className={`block h-[2px] rounded-full transition-all ${
                          isCurrent
                            ? 'bg-gray-800'
                            : 'bg-gray-300/75 group-hover/toc:bg-gray-400'
                        } ${item.level === 1 ? 'w-4' : item.level === 2 ? 'w-3' : 'w-2'}`}
                      />
                    );
                  })}
                </div>

                <div className="pointer-events-none absolute right-0 top-0 w-56 opacity-0 transition-all duration-150 group-hover/toc:pointer-events-auto group-hover/toc:opacity-100">
                  <div className="apple-popover max-h-[60vh] overflow-y-auto p-1.5">
                    <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-gray-400">
                      大纲
                    </div>
                    <div className="space-y-0.5">
                      {outline.map((item, idx) => {
                        const isCurrent = idx === activeOutlineIdx;
                        return (
                          <button
                            key={`${item.line}-${idx}`}
                            type="button"
                            onClick={() => {
                              setActiveOutlineIdx(idx);
                              setJumpToLine({ line: item.line, token: Date.now() });
                            }}
                            style={{ paddingLeft: `${10 + (item.level - 1) * 10}px` }}
                            className={`block w-full truncate rounded-[var(--radius-sm)] py-1.5 pr-2.5 text-left text-[12px] transition-colors cursor-pointer ${
                              isCurrent
                                ? 'bg-[var(--surface-sidebar-hover)] font-medium text-gray-900'
                                : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                            }`}
                          >
                            {item.text}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 删除笔记确认 */}
      <ConfirmDialog
        open={Boolean(noteToDelete)}
        title="删除笔记"
        description={
          noteToDelete
            ? `确认永久删除「${noteToDelete.title || '无标题'}」吗？`
            : ''
        }
        confirmLabel="删除"
        destructive
        busy={deletingNote}
        onConfirm={() => void handleConfirmDeleteNote()}
        onCancel={() => setNoteToDelete(null)}
      />

      {/* 删除文件夹确认 */}
      <ConfirmDialog
        open={Boolean(folderToDelete)}
        title="删除文件夹"
        description={
          folderToDelete
            ? `确认删除文件夹「${folderToDelete.name}」吗？其中的子文件夹和笔记会移到上一级，不会被删除。`
            : ''
        }
        confirmLabel="删除文件夹"
        destructive
        busy={deletingFolder}
        onConfirm={() => void handleConfirmDeleteFolder()}
        onCancel={() => setFolderToDelete(null)}
      />

      {/* 底部轻提示 */}
      {toast && (
        <div
          className={`fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border px-4 py-1.5 text-[12px] font-medium shadow-lg animate-apple-toast ${
            toast.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-600'
              : 'border-[var(--border-control)] bg-[var(--surface-elevated)] text-gray-800'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
