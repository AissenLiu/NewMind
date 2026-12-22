'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  Code2,
  Download,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  ImagePlus,
  Network,
  PanelLeft,
  PanelRight,
  Pin,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildFolderPathMap,
  countNoteWords,
  formatNoteFullTime,
  formatNoteTime,
  sortNotes,
  type NoteDetail,
  type NoteFolder,
  type NoteGraphData,
  type NoteGraphNode,
  type NoteRecord,
  type NoteTagCount,
} from '@/lib/notes';
import { useResizablePane } from '@/hooks/useResizablePane';
import ConfirmDialog from '@/components/ConfirmDialog';
import ObsidianEditor, { type EditorViewMode } from '@/components/notes/ObsidianEditor';
import NoteExplorerPane, { type ExplorerTab } from '@/components/notes/NoteExplorerPane';
import NoteInspectorPane, { type InspectorTab } from '@/components/notes/NoteInspectorPane';
import NoteGraphView from '@/components/notes/NoteGraphView';
import NoteQuickSwitcher from '@/components/notes/NoteQuickSwitcher';

type OpenTab = { kind: 'note'; id: string } | { kind: 'graph'; id: '__graph__' };
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const TABS_STORAGE_KEY = 'focusflow-notes-open-tabs';
const ACTIVE_TAB_STORAGE_KEY = 'focusflow-notes-active-tab';
const LEFT_COLLAPSED_KEY = 'focusflow-notes-left-collapsed';
const RIGHT_COLLAPSED_KEY = 'focusflow-notes-right-collapsed';
const VIEW_MODE_KEY = 'focusflow-notes-editor-mode';

export default function NotesWorkspace() {
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [tags, setTags] = useState<NoteTagCount[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<NoteDetail | null>(null);

  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [editorMode, setEditorMode] = useState<EditorViewMode>('live');

  const [explorerTab, setExplorerTab] = useState<ExplorerTab>('files');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('outline');

  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [jumpToLine, setJumpToLine] = useState<{ line: number; token: number } | null>(null);

  const [globalGraph, setGlobalGraph] = useState<NoteGraphData>({ nodes: [], edges: [] });
  const [localGraph, setLocalGraph] = useState<NoteGraphData>({ nodes: [], edges: [] });

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [isSaving, setIsSaving] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone?: 'normal' | 'error' } | null>(null);

  const [confirmDeleteNote, setConfirmDeleteNote] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  const [folderToDelete, setFolderToDelete] = useState<NoteFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const leftPane = useResizablePane({
    storageKey: 'focusflow-notes-left-width',
    defaultWidth: 256,
    minWidth: 200,
    maxWidth: 420,
    direction: 'right',
  });

  const rightPane = useResizablePane({
    storageKey: 'focusflow-notes-right-width',
    defaultWidth: 276,
    minWidth: 220,
    maxWidth: 420,
    direction: 'left',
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
      saveTimerRef.current = setTimeout(() => setSaveState('idle'), 1600);
    }
  }, []);

  const activeNoteId = activeTabId && activeTabId !== '__graph__' ? activeTabId : null;

  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const folderPaths = useMemo(() => buildFolderPathMap(folders), [folders]);
  const allNoteTitles = useMemo(() => notes.map((n) => n.title), [notes]);
  const allTagNames = useMemo(() => tags.map((t) => t.tag), [tags]);

  const isDirty = useMemo(() => {
    if (!activeDetail || activeDetail.id !== activeNoteId) return false;
    return draftTitle !== activeDetail.title || draftContent !== activeDetail.content;
  }, [activeDetail, activeNoteId, draftContent, draftTitle]);

  // Load persisted UI preferences once
  useEffect(() => {
    try {
      if (localStorage.getItem(LEFT_COLLAPSED_KEY) === '1') setLeftCollapsed(true);
      if (localStorage.getItem(RIGHT_COLLAPSED_KEY) === '1') setRightCollapsed(true);
      const savedMode = localStorage.getItem(VIEW_MODE_KEY);
      if (savedMode === 'live' || savedMode === 'source' || savedMode === 'reading') {
        setEditorMode(savedMode);
      }
    } catch {
      // ignore
    }
  }, []);

  // Persist open tabs
  useEffect(() => {
    if (isLoading) return;
    try {
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs));
      if (activeTabId) localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTabId);
      else localStorage.removeItem(ACTIVE_TAB_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, [activeTabId, isLoading, tabs]);

  const fetchMeta = useCallback(async () => {
    const res = await fetch('/api/notes?meta=1');
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || '读取笔记库失败');
    const loadedNotes = sortNotes((Array.isArray(data.notes) ? data.notes : []) as NoteRecord[]);
    const loadedFolders = (Array.isArray(data.folders) ? data.folders : []) as NoteFolder[];
    const loadedTags = (Array.isArray(data.tags) ? data.tags : []) as NoteTagCount[];
    setNotes(loadedNotes);
    setFolders(loadedFolders);
    setTags(loadedTags);
    return { notes: loadedNotes, folders: loadedFolders, tags: loadedTags };
  }, []);

  const fetchGlobalGraph = useCallback(async () => {
    try {
      const res = await fetch('/api/notes/graph');
      if (!res.ok) return;
      const data = (await res.json()) as NoteGraphData;
      setGlobalGraph(data);
    } catch {
      // ignore
    }
  }, []);

  const fetchNoteDetail = useCallback(async (id: string) => {
    try {
      const [detailRes, localGraphRes] = await Promise.all([
        fetch(`/api/notes/${id}`),
        fetch(`/api/notes/graph?centerId=${encodeURIComponent(id)}&depth=1`),
      ]);
      if (detailRes.ok) {
        const detail = (await detailRes.json()) as NoteDetail;
        setActiveDetail(detail);
        setDraftTitle(detail.title);
        setDraftContent(detail.content);
      }
      if (localGraphRes.ok) {
        const g = (await localGraphRes.json()) as NoteGraphData;
        setLocalGraph(g);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setIsLoading(true);
        const { notes: loadedNotes } = await fetchMeta();
        if (cancelled) return;

        const validIds = new Set(loadedNotes.map((n) => n.id));
        let restoredTabs: OpenTab[] = [];
        let restoredActive: string | null = null;

        try {
          const rawTabs = localStorage.getItem(TABS_STORAGE_KEY);
          if (rawTabs) {
            const parsed = JSON.parse(rawTabs) as OpenTab[];
            if (Array.isArray(parsed)) {
              restoredTabs = parsed.filter(
                (t) =>
                  t &&
                  ((t.kind === 'graph' && t.id === '__graph__') ||
                    (t.kind === 'note' && validIds.has(t.id)))
              );
            }
          }
          const rawActive = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
          if (
            rawActive &&
            restoredTabs.some((t) => t.id === rawActive)
          ) {
            restoredActive = rawActive;
          }
        } catch {
          // ignore
        }

        const urlNoteId =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('noteId')?.trim() || null
            : null;
        if (urlNoteId && validIds.has(urlNoteId)) {
          if (!restoredTabs.some((t) => t.id === urlNoteId)) {
            restoredTabs = [{ kind: 'note', id: urlNoteId }, ...restoredTabs];
          }
          restoredActive = urlNoteId;
        }

        if (restoredTabs.length === 0 && loadedNotes.length > 0) {
          restoredTabs = [{ kind: 'note', id: loadedNotes[0].id }];
          restoredActive = loadedNotes[0].id;
        } else if (!restoredActive && restoredTabs.length > 0) {
          restoredActive = restoredTabs[0].id;
        }

        setTabs(restoredTabs);
        setActiveTabId(restoredActive);
      } catch (e) {
        console.error(e);
        showToast('读取笔记库失败', 'error');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [fetchMeta, showToast]);

  // Fetch active note detail or global graph whenever activeTabId changes
  useEffect(() => {
    if (!activeTabId) {
      setActiveDetail(null);
      setDraftTitle('');
      setDraftContent('');
      setLocalGraph({ nodes: [], edges: [] });
      return;
    }
    if (activeTabId === '__graph__') {
      void fetchGlobalGraph();
      return;
    }
    void fetchNoteDetail(activeTabId);
  }, [activeTabId, fetchGlobalGraph, fetchNoteDetail]);

  const saveCurrentNote = useCallback(
    async ({
      force = false,
      patchOverride,
    }: {
      force?: boolean;
      patchOverride?: Partial<Pick<NoteRecord, 'is_pinned' | 'folder_id'>>;
    } = {}) => {
      if (!activeNoteId || !activeDetail || activeDetail.id !== activeNoteId) return true;
      if (!force && !patchOverride && !isDirty) return true;

      try {
        setIsSaving(true);
        setTransientSaveState('saving');
        const res = await fetch(`/api/notes/${activeNoteId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: draftTitle,
            content: draftContent,
            folder_id:
              patchOverride?.folder_id !== undefined
                ? patchOverride.folder_id
                : activeDetail.folder_id,
            is_pinned:
              patchOverride?.is_pinned !== undefined
                ? patchOverride.is_pinned
                : activeDetail.is_pinned,
          }),
        });
        const data = (await res.json()) as NoteDetail & { error?: string };
        if (!res.ok) throw new Error(data?.error || '保存失败');

        setActiveDetail(data);
        setDraftTitle(data.title);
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

        // Refresh tags & local graph quietly
        void fetchMeta().catch(() => {});
        fetch(`/api/notes/graph?centerId=${encodeURIComponent(data.id)}&depth=1`)
          .then((r) => (r.ok ? r.json() : null))
          .then((g) => {
            if (g) setLocalGraph(g as NoteGraphData);
          })
          .catch(() => {});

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
    },
    [
      activeDetail,
      activeNoteId,
      draftContent,
      draftTitle,
      fetchMeta,
      isDirty,
      setTransientSaveState,
      showToast,
    ]
  );

  // Debounced auto-save (800ms)
  useEffect(() => {
    if (!activeNoteId || !isDirty || isSaving) return;
    const timer = window.setTimeout(() => {
      void saveCurrentNote();
    }, 800);
    return () => window.clearTimeout(timer);
  }, [activeNoteId, draftContent, draftTitle, isDirty, isSaving, saveCurrentNote]);

  // Open a note in a tab (saving current note first if dirty)
  const openNoteTab = useCallback(
    async (id: string) => {
      if (id === activeTabId) return;
      if (activeNoteId && isDirty) {
        await saveCurrentNote();
      }
      setTabs((prev) =>
        prev.some((t) => t.kind === 'note' && t.id === id) ? prev : [...prev, { kind: 'note', id }]
      );
      setActiveTabId(id);
      setSaveState('idle');
    },
    [activeNoteId, activeTabId, isDirty, saveCurrentNote]
  );

  const openGraphTab = useCallback(async () => {
    if (activeNoteId && isDirty) {
      await saveCurrentNote();
    }
    setTabs((prev) =>
      prev.some((t) => t.kind === 'graph') ? prev : [...prev, { kind: 'graph', id: '__graph__' }]
    );
    setActiveTabId('__graph__');
    void fetchGlobalGraph();
  }, [activeNoteId, fetchGlobalGraph, isDirty, saveCurrentNote]);

  const closeTab = useCallback(
    async (id: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (id === activeNoteId && isDirty) {
        await saveCurrentNote();
      }
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === id);
        const next = prev.filter((t) => t.id !== id);
        if (activeTabId === id) {
          const fallback = next[Math.min(idx, next.length - 1)] ?? null;
          setActiveTabId(fallback?.id ?? null);
        }
        return next;
      });
    },
    [activeNoteId, activeTabId, isDirty, saveCurrentNote]
  );

  const handleCreateNote = useCallback(
    async (folderId?: string | null, customTitle?: string) => {
      if (activeNoteId && isDirty) {
        await saveCurrentNote();
      }
      try {
        const res = await fetch('/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: customTitle || '未命名笔记',
            content: customTitle ? `# ${customTitle}\n\n` : '',
            folder_id: folderId ?? null,
          }),
        });
        const created = (await res.json()) as NoteDetail & { error?: string };
        if (!res.ok) throw new Error(created?.error || '创建失败');

        setNotes((prev) => sortNotes([created, ...prev]));
        setTabs((prev) => [...prev, { kind: 'note', id: created.id }]);
        setActiveTabId(created.id);
        setActiveDetail(created);
        setDraftTitle(created.title);
        setDraftContent(created.content);
        setSaveState('idle');
      } catch (e) {
        showToast(e instanceof Error ? e.message : '创建笔记失败', 'error');
      }
    },
    [activeNoteId, isDirty, saveCurrentNote, showToast]
  );

  const handleOpenOrCreateWikilink = useCallback(
    async (targetTitle: string) => {
      const cleaned = targetTitle.trim();
      if (!cleaned) return;
      const existing = notes.find((n) => n.title.toLowerCase() === cleaned.toLowerCase());
      if (existing) {
        await openNoteTab(existing.id);
      } else {
        await handleCreateNote(activeDetail?.folder_id ?? null, cleaned);
        showToast(`已创建并打开笔记「${cleaned}」`);
      }
    },
    [activeDetail?.folder_id, handleCreateNote, notes, openNoteTab, showToast]
  );

  const handleOpenDailyNote = useCallback(async () => {
    if (activeNoteId && isDirty) {
      await saveCurrentNote();
    }
    try {
      const res = await fetch('/api/notes/daily', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { note: NoteDetail; created: boolean; error?: string };
      if (!res.ok) throw new Error(data?.error || '打开今日日记失败');

      await fetchMeta();
      setTabs((prev) =>
        prev.some((t) => t.id === data.note.id) ? prev : [...prev, { kind: 'note', id: data.note.id }]
      );
      setActiveTabId(data.note.id);
      setActiveDetail(data.note);
      setDraftTitle(data.note.title);
      setDraftContent(data.note.content);
      setInspectorTab('tasks');
      if (rightCollapsed) setRightCollapsed(false);
      if (data.created) showToast(`已创建今日日记 ${data.note.title}`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '打开今日日记失败', 'error');
    }
  }, [activeNoteId, fetchMeta, isDirty, rightCollapsed, saveCurrentNote, showToast]);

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
      await fetchMeta();
      if (activeNoteId) void fetchNoteDetail(activeNoteId);
      showToast('已删除文件夹（其中的笔记已安全保留）');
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
      showToast('已调整目录层级');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '移动文件夹失败', 'error');
    }
  };

  // Delete active note
  const handleConfirmDeleteNote = async () => {
    if (!activeNoteId) return;
    try {
      setDeletingNote(true);
      const res = await fetch(`/api/notes/${activeNoteId}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) throw new Error('删除笔记失败');
      const deletedId = activeNoteId;
      setConfirmDeleteNote(false);
      setNotes((prev) => prev.filter((n) => n.id !== deletedId));
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === deletedId);
        const next = prev.filter((t) => t.id !== deletedId);
        const fallback = next[Math.min(idx, next.length - 1)] ?? null;
        setActiveTabId(fallback?.id ?? null);
        return next;
      });
      void fetchMeta();
      showToast('已删除笔记');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除笔记失败', 'error');
    } finally {
      setDeletingNote(false);
    }
  };

  // Upload image asset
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

  // Import .md / folder / .zip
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
    showToast('正在打包导出整个笔记库 (.zip)');
  };

  const handleExportCurrentMd = () => {
    if (!activeDetail) return;
    const title = (draftTitle || activeDetail.title || '未命名笔记').trim();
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

  // Global keyboard shortcuts inside Notes workspace
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'o') {
        e.preventDefault();
        setQuickSwitcherOpen(true);
      } else if (key === 's') {
        e.preventDefault();
        void saveCurrentNote({ force: true });
      } else if (key === '\\' && !e.shiftKey) {
        e.preventDefault();
        setLeftCollapsed((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(LEFT_COLLAPSED_KEY, next ? '1' : '0');
          } catch {}
          return next;
        });
      } else if (key === '\\' && e.shiftKey) {
        e.preventDefault();
        setRightCollapsed((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(RIGHT_COLLAPSED_KEY, next ? '1' : '0');
          } catch {}
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveCurrentNote]);

  const toggleLeft = () => {
    setLeftCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LEFT_COLLAPSED_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  const toggleRight = () => {
    setRightCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RIGHT_COLLAPSED_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  const changeEditorMode = (mode: EditorViewMode) => {
    setEditorMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {}
  };

  const wordCount = useMemo(() => countNoteWords(draftContent), [draftContent]);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 300));
  const currentBreadcrumb = activeDetail?.folder_id
    ? folderPaths.get(activeDetail.folder_id) ?? []
    : [];

  const saveLabel =
    saveState === 'saving'
      ? '保存中...'
      : saveState === 'saved'
      ? '已保存'
      : saveState === 'error'
      ? '保存失败'
      : isDirty
      ? '待保存'
      : '已同步';

  const saveColor =
    saveState === 'error'
      ? 'text-red-500'
      : saveState === 'saved'
      ? 'text-emerald-600'
      : saveState === 'saving' || isDirty
      ? 'text-amber-500'
      : 'text-gray-400';

  const handleOpenGraphNode = (node: NoteGraphNode) => {
    if (node.exists) {
      void openNoteTab(node.id);
    } else {
      void handleOpenOrCreateWikilink(node.title);
    }
  };

  return (
    <div className="relative flex h-full w-full min-w-0 min-h-0 overflow-hidden bg-[var(--surface-canvas)]">
      {/* ==================== 左栏：文件树 / 搜索 / 标签 ==================== */}
      {!leftCollapsed && (
        <aside
          style={{ width: leftPane.width }}
          className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-hairline)]"
        >
          <NoteExplorerPane
            folders={folders}
            notes={notes}
            tags={tags}
            activeNoteId={activeNoteId}
            activeTab={explorerTab}
            selectedTag={selectedTag}
            onChangeTab={setExplorerTab}
            onSelectTag={setSelectedTag}
            onSelectNote={(id) => void openNoteTab(id)}
            onCreateNote={(fid) => void handleCreateNote(fid)}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onToggleFolderExpand={handleToggleFolderExpand}
            onDeleteFolder={(folder) => setFolderToDelete(folder)}
            onMoveNoteToFolder={handleMoveNoteToFolder}
            onMoveFolderToParent={handleMoveFolderToParent}
            onOpenDailyNote={() => void handleOpenDailyNote()}
            onOpenGraphTab={() => void openGraphTab()}
            onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
            onImportFiles={handleImportFiles}
            onExportVault={handleExportVault}
            isImporting={isImporting}
          />
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整目录栏宽度，双击恢复默认"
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

      {/* ==================== 中栏：多标签页 + 编辑器 / 关系图谱 ==================== */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
        {/* 顶部标签栏 (Tabs) */}
        <div
          data-tauri-drag-region
          className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-2"
        >
          <button
            type="button"
            onClick={toggleLeft}
            title={leftCollapsed ? '展开目录栏 (⌘\\)' : '收起目录栏 (⌘\\)'}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
              leftCollapsed
                ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
            }`}
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          {/* 多标签滚动条 */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const isGraph = tab.kind === 'graph';
              const noteItem = isGraph ? null : notesById.get(tab.id);
              const label = isGraph ? '关系图谱' : noteItem?.title || '未命名笔记';

              return (
                <div
                  key={tab.id}
                  onClick={() =>
                    isGraph ? void openGraphTab() : void openNoteTab(tab.id)
                  }
                  onAuxClick={(e) => {
                    if (e.button === 1) void closeTab(tab.id, e);
                  }}
                  className={`group flex h-7 max-w-[190px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-all ${
                    isActive
                      ? 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] font-medium text-gray-900 shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
                      : 'border-transparent text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-800'
                  }`}
                >
                  {isGraph ? (
                    <Network className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  ) : noteItem?.is_daily ? (
                    <CalendarDays className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  )}
                  <span className="truncate">{label}</span>
                  <button
                    type="button"
                    onClick={(e) => void closeTab(tab.id, e)}
                    aria-label="关闭标签"
                    className={`ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--surface-subtle)] ${
                      isActive ? 'opacity-60 hover:opacity-100' : 'opacity-0 group-hover:opacity-75'
                    }`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void handleCreateNote(activeDetail?.folder_id ?? null)}
            title="新建标签笔记"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={toggleRight}
            title={rightCollapsed ? '展开右侧检视栏 (⌘⇧\\)' : '收起右侧检视栏 (⌘⇧\\)'}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
              !rightCollapsed
                ? 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                : 'bg-[var(--surface-sidebar-active)] text-gray-900'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>

        {/* 主内容区域：空态 / 全局图谱 / 笔记编辑器 */}
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center text-[13px] text-gray-400">
            加载笔记库中...
          </div>
        ) : activeTabId === '__graph__' ? (
          <div className="min-h-0 flex-1">
            <NoteGraphView
              data={globalGraph}
              activeNoteId={null}
              onOpenNote={handleOpenGraphNode}
              onRefresh={() => void fetchGlobalGraph()}
            />
          </div>
        ) : !activeDetail ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)]">
              <FileText className="h-6 w-6 text-gray-400" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold text-gray-900">开始构建你的个人知识库</h3>
              <p className="mt-1 max-w-md text-[12.5px] leading-5 text-gray-400">
                支持多级文件夹、[[双向链接]]、#多级标签、实时预览 Markdown、关系图谱与今日日记。按{' '}
                <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px]">
                  ⌘O
                </kbd>{' '}
                随时快速跳转。
              </p>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCreateNote(null)}
                className="apple-btn-primary h-8 px-3.5 text-[12.5px]"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                新建笔记
              </button>
              <button
                type="button"
                onClick={() => void handleOpenDailyNote()}
                className="apple-btn-secondary h-8 px-3.5 text-[12.5px]"
              >
                <CalendarDays className="h-3.5 w-3.5 text-emerald-500" />
                打开今日日记
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 面包屑 + 模式切换与操作栏 */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-1.5 text-[12px]">
              <div className="flex min-w-0 items-center gap-1 text-gray-400">
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
                <select
                  value={activeDetail.folder_id ?? ''}
                  onChange={(e) => {
                    const nextFolderId = e.target.value || null;
                    void saveCurrentNote({ force: true, patchOverride: { folder_id: nextFolderId } });
                  }}
                  title="切换所在文件夹"
                  className="max-w-[200px] truncate rounded-md bg-transparent py-0.5 text-[12px] text-gray-600 outline-none hover:bg-[var(--surface-subtle)] cursor-pointer"
                >
                  <option value="">根目录</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {(folderPaths.get(f.id) ?? [f.name]).join(' / ')}
                    </option>
                  ))}
                </select>
                {currentBreadcrumb.length > 0 && <span className="text-gray-300">/</span>}
                <span className="truncate font-medium text-gray-700">{draftTitle || '未命名笔记'}</span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {/* 实时预览 / 阅读 / 源码 三态切换 */}
                <div className="apple-segment text-[11px]">
                  {(
                    [
                      { key: 'live', label: '实时', icon: Sparkles },
                      { key: 'reading', label: '阅读', icon: Eye },
                      { key: 'source', label: '源码', icon: Code2 },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => changeEditorMode(item.key)}
                        className={`inline-flex items-center gap-1 rounded-[8px] px-2 py-0.5 font-medium transition-all ${
                          editorMode === item.key
                            ? 'apple-segment-active'
                            : 'text-gray-500 hover:text-gray-900'
                        }`}
                      >
                        <Icon className="h-3 w-3" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* 插入图片 */}
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  title="上传并插入本地图片（也可直接粘贴截图）"
                  className="apple-btn-secondary h-7 w-7 !rounded-lg"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                </button>
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const url = await handleUploadImage(file);
                    if (url) {
                      const alt = file.name.replace(/\.[^.]+$/, '') || 'image';
                      setDraftContent((prev) => `${prev}${prev.endsWith('\n') || !prev ? '' : '\n'}![${alt}](${url})\n`);
                    }
                  }}
                />

                {/* 置顶 */}
                <button
                  type="button"
                  onClick={() =>
                    void saveCurrentNote({
                      force: true,
                      patchOverride: { is_pinned: !activeDetail.is_pinned },
                    })
                  }
                  title={activeDetail.is_pinned ? '取消置顶' : '置顶笔记'}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                    activeDetail.is_pinned
                      ? 'border-orange-200 bg-orange-50 text-orange-600'
                      : 'border-[var(--border-control)] bg-[var(--surface-elevated)] text-gray-500 hover:text-gray-900'
                  }`}
                >
                  <Pin className="h-3.5 w-3.5" />
                </button>

                {/* 导出单篇 .md */}
                <button
                  type="button"
                  onClick={handleExportCurrentMd}
                  title="导出当前笔记为 .md"
                  className="apple-btn-secondary h-7 w-7 !rounded-lg"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>

                {/* 删除 */}
                <button
                  type="button"
                  onClick={() => setConfirmDeleteNote(true)}
                  title="删除当前笔记"
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-control)] bg-[var(--surface-elevated)] text-gray-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* 笔记标题区（居中对齐编辑正文，类似 Obsidian Inline Title） */}
            <div className="shrink-0 px-8 pt-6 pb-1">
              <div className="mx-auto max-w-[700px]">
                <input
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onBlur={() => {
                    if (isDirty) void saveCurrentNote();
                  }}
                  placeholder="无标题笔记"
                  className="w-full border-none bg-transparent p-0 text-[26px] font-bold tracking-[-0.025em] text-gray-900 outline-none placeholder:text-gray-300"
                />
                {activeDetail.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {activeDetail.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          setSelectedTag(tag);
                          setExplorerTab('files');
                          if (leftCollapsed) setLeftCollapsed(false);
                        }}
                        className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-[var(--surface-sidebar-active)] transition-colors"
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* CodeMirror 6 实时预览 / 阅读视图 / 源码编辑器 */}
            <div className="min-h-0 flex-1 overflow-hidden">
              <ObsidianEditor
                noteId={activeDetail.id}
                value={draftContent}
                onChange={setDraftContent}
                mode={editorMode}
                allNoteTitles={allNoteTitles}
                allTags={allTagNames}
                onOpenWikilink={(title) => void handleOpenOrCreateWikilink(title)}
                onClickTag={(tag) => {
                  setSelectedTag(tag);
                  setExplorerTab('files');
                  if (leftCollapsed) setLeftCollapsed(false);
                }}
                onUploadImage={handleUploadImage}
                onSelectionChange={setSelectedText}
                jumpToLine={jumpToLine}
              />
            </div>

            {/* 底部状态栏 */}
            <div className="flex h-8 shrink-0 items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-4 text-[11px] text-gray-400">
              <div className="flex min-w-0 items-center gap-2 tabular-nums">
                <span>{wordCount} 字</span>
                <span className="text-gray-300">·</span>
                <span>约 {readMinutes} 分钟阅读</span>
                <span className="text-gray-300">·</span>
                <span>{activeDetail.backlinks.length} 反向链接</span>
                <span className="hidden md:inline text-gray-300">·</span>
                <span
                  className="hidden md:inline truncate"
                  title={`创建于 ${formatNoteFullTime(activeDetail.created_at)}`}
                >
                  更新 {formatNoteTime(activeDetail.updated_at)}
                </span>
              </div>
              <span className={`shrink-0 font-medium ${saveColor}`}>{saveLabel}</span>
            </div>
          </>
        )}
      </div>

      {/* ==================== 右栏：大纲 / 反向链接 / 待办 / AI ==================== */}
      {!rightCollapsed && (
        <aside
          style={{ width: rightPane.width }}
          className="relative flex h-full shrink-0 flex-col border-l border-[var(--border-hairline)]"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整检视栏宽度，双击恢复默认"
            onPointerDown={rightPane.handlePointerDown}
            onDoubleClick={rightPane.resetWidth}
            className="group/resizer absolute left-0 top-0 bottom-0 z-20 flex w-[6px] -translate-x-1/2 cursor-col-resize items-center justify-center"
          >
            <span
              className={`h-full w-[2px] rounded-full transition-colors ${
                rightPane.isResizing
                  ? 'bg-gray-400/80'
                  : 'bg-transparent group-hover/resizer:bg-gray-300/80'
              }`}
            />
          </div>
          <NoteInspectorPane
            note={activeDetail}
            draftContent={draftContent}
            selectedText={selectedText}
            localGraph={localGraph}
            activeTab={inspectorTab}
            onChangeTab={setInspectorTab}
            onJumpToLine={(line) => {
              if (editorMode === 'reading') changeEditorMode('live');
              setJumpToLine({ line, token: Date.now() });
            }}
            onOpenNoteById={(id) => void openNoteTab(id)}
            onOpenOrCreateTitle={(title) => void handleOpenOrCreateWikilink(title)}
            onInsertIntoNote={(md) => {
              setDraftContent((prev) => `${prev}${md}`);
              showToast('已插入到当前笔记');
            }}
          />
        </aside>
      )}

      {/* 快速切换器 Modal (Cmd/Ctrl+O) */}
      <NoteQuickSwitcher
        open={quickSwitcherOpen}
        notes={notes}
        folders={folders}
        onClose={() => setQuickSwitcherOpen(false)}
        onSelectNote={(id) => void openNoteTab(id)}
        onCreateNote={(title) => void handleCreateNote(activeDetail?.folder_id ?? null, title)}
      />

      {/* 删除笔记确认 */}
      <ConfirmDialog
        open={confirmDeleteNote}
        title="删除笔记"
        description={
          activeDetail
            ? `确认永久删除「${activeDetail.title}」吗？其他笔记中指向它的 [[双链]] 会保留为未创建链接。`
            : ''
        }
        confirmLabel="删除"
        destructive
        busy={deletingNote}
        onConfirm={() => void handleConfirmDeleteNote()}
        onCancel={() => setConfirmDeleteNote(false)}
      />

      {/* 删除文件夹确认 */}
      <ConfirmDialog
        open={Boolean(folderToDelete)}
        title="删除文件夹"
        description={
          folderToDelete
            ? `确认删除文件夹「${folderToDelete.name}」吗？其中的子文件夹与笔记会安全移动到上一级目录，不会丢失内容。`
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
