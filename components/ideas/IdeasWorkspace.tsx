'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  GitBranch,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  PenTool,
  Plus,
} from 'lucide-react';
import { isMacDesktop } from '@/lib/notifications';
import { useResizablePane } from '@/hooks/useResizablePane';
import { openCommandPalette } from '@/components/CommandPalette';
import ConfirmDialog from '@/components/ConfirmDialog';
import type {
  IdeaBoardKind,
  IdeaBoardListItem,
  IdeaBoardMeta,
  IdeaBoardRecord,
  IdeaBoardVersionRecord,
  IdeaFolder,
} from '@/lib/ideas/types';
import DrawioCanvas from '@/components/ideas/DrawioCanvas';
import IdeaExplorerPane from '@/components/ideas/IdeaExplorerPane';
import IdeaAiPanel, {
  type IdeaAiMessage,
  type IdeaAiSession,
} from '@/components/ideas/IdeaAiPanel';
import IdeaVersionPopover from '@/components/ideas/IdeaVersionPopover';

const ExcalidrawCanvas = dynamic(() => import('@/components/ideas/ExcalidrawCanvas'), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center text-[12.5px] text-gray-400">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      正在加载手绘白板...
    </div>
  ),
});

const LAST_BOARD_STORAGE_KEY = 'newmind-ideas-last-board';
const LEFT_COLLAPSED_STORAGE_KEY = 'newmind-ideas-left-collapsed';
const LEFT_WIDTH_STORAGE_KEY = 'newmind-ideas-explorer-width';
const RIGHT_WIDTH_STORAGE_KEY = 'newmind-ideas-ai-width';
const AI_SESSIONS_STORAGE_KEY = 'newmind-ideas-ai-sessions-v1';

const MAX_STORED_BOARDS = 20;
const MAX_STORED_SESSIONS_PER_BOARD = 15;
const MAX_STORED_MESSAGES_PER_SESSION = 40;
const EMPTY_SESSIONS: IdeaAiSession[] = [];

function pruneSessionsMap(
  map: Record<string, IdeaAiSession[]>
): Record<string, IdeaAiSession[]> {
  const entries = Object.entries(map)
    .filter(([, list]) => Array.isArray(list) && list.length > 0)
    .map(([boardId, list]) => {
      const normalized = list
        .slice(0, MAX_STORED_SESSIONS_PER_BOARD)
        .map((s) => ({
          ...s,
          messages: Array.isArray(s.messages)
            ? s.messages.slice(-MAX_STORED_MESSAGES_PER_SESSION)
            : [],
        }));
      const latestAt = normalized[0]?.updatedAt ?? 0;
      return { boardId, normalized, latestAt };
    })
    .sort((a, b) => b.latestAt - a.latestAt)
    .slice(0, MAX_STORED_BOARDS);

  const next: Record<string, IdeaAiSession[]> = {};
  for (const entry of entries) {
    next[entry.boardId] = entry.normalized;
  }
  return next;
}

function readLastBoardMap(): Partial<Record<IdeaBoardKind, string>> {
  try {
    const raw = localStorage.getItem(LAST_BOARD_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<Record<IdeaBoardKind, string>>;
  } catch {
    return {};
  }
}

function writeLastBoardId(kind: IdeaBoardKind, id: string) {
  try {
    const map = readLastBoardMap();
    map[kind] = id;
    localStorage.setItem(LAST_BOARD_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

type Props = {
  readOnly?: boolean;
};

export default function IdeasWorkspace({ readOnly = false }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const initialModeParam = searchParams.get('mode');
  const initialIdParam = searchParams.get('id');

  const [mode, setMode] = useState<IdeaBoardKind>(
    initialModeParam === 'diagram' ? 'diagram' : 'sketch'
  );
  const [boards, setBoards] = useState<IdeaBoardListItem[]>([]);
  const [folders, setFolders] = useState<IdeaFolder[]>([]);
  const [listOpen, setListOpen] = useState(true);
  const [aiOpen, setAiOpen] = useState(false);
  const [pendingDeleteBoard, setPendingDeleteBoard] = useState<IdeaBoardListItem | null>(null);
  const [pendingDeleteFolder, setPendingDeleteFolder] = useState<IdeaFolder | null>(null);
  const [deleting, setDeleting] = useState(false);

  const leftPane = useResizablePane({
    storageKey: LEFT_WIDTH_STORAGE_KEY,
    defaultWidth: 240,
    minWidth: 200,
    maxWidth: 340,
    direction: 'right',
  });

  const rightPane = useResizablePane({
    storageKey: RIGHT_WIDTH_STORAGE_KEY,
    defaultWidth: 368,
    minWidth: 312,
    maxWidth: 520,
    direction: 'left',
  });

  useEffect(() => {
    try {
      if (localStorage.getItem(LEFT_COLLAPSED_STORAGE_KEY) === '1') {
        setListOpen(false);
      }
    } catch {}
  }, []);

  const toggleListOpen = useCallback(() => {
    setListOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LEFT_COLLAPSED_STORAGE_KEY, next ? '0' : '1');
      } catch {}
      return next;
    });
  }, []);

  // Keep-Alive 双画布独立状态：切换「手绘」↔「思维」零重载、零延迟
  const [boardByKind, setBoardByKind] = useState<
    Record<IdeaBoardKind, IdeaBoardRecord | null>
  >({
    sketch: null,
    diagram: null,
  });
  const [revisionByKind, setRevisionByKind] = useState<Record<IdeaBoardKind, number>>({
    sketch: 0,
    diagram: 0,
  });
  const [versionsByBoard, setVersionsByBoard] = useState<
    Record<string, IdeaBoardVersionRecord[]>
  >({});
  const [mountedKinds, setMountedKinds] = useState<Record<IdeaBoardKind, boolean>>({
    sketch: initialModeParam !== 'diagram',
    diagram: initialModeParam === 'diagram',
  });

  const [loadingKind, setLoadingKind] = useState<IdeaBoardKind | null>(null);
  const [creating, setCreating] = useState(false);

  const [titleDraft, setTitleDraft] = useState('');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const [sessionsByBoard, setSessionsByBoard] = useState<Record<string, IdeaAiSession[]>>({});
  const [activeSessionIdByBoard, setActiveSessionIdByBoard] = useState<
    Record<string, string | null>
  >({});
  const sessionsHydratedRef = useRef(false);
  const [immersive, setImmersive] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const preImmersiveRef = useRef<{ listOpen: boolean; aiOpen: boolean } | null>(null);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      try {
        const raw = localStorage.getItem(AI_SESSIONS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, IdeaAiSession[]>;
          if (parsed && typeof parsed === 'object') {
            setSessionsByBoard((prev) =>
              Object.keys(prev).length > 0
                ? pruneSessionsMap({ ...parsed, ...prev })
                : pruneSessionsMap(parsed)
            );
          }
        }
      } catch {
        // ignore storage errors
      } finally {
        sessionsHydratedRef.current = true;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (!sessionsHydratedRef.current) return;
    try {
      localStorage.setItem(
        AI_SESSIONS_STORAGE_KEY,
        JSON.stringify(pruneSessionsMap(sessionsByBoard))
      );
    } catch {
      // ignore quota/storage errors
    }
  }, [sessionsByBoard]);

  const handleUpsertSessionMessages = useCallback(
    (boardId: string, sessionId: string, title: string, nextMessages: IdeaAiMessage[]) => {
      setSessionsByBoard((prev) => {
        const existing = prev[boardId] ?? [];
        const idx = existing.findIndex((s) => s.id === sessionId);
        const updatedSession: IdeaAiSession = {
          id: sessionId,
          title: idx >= 0 && existing[idx].title ? existing[idx].title : title,
          updatedAt: Date.now(),
          messages: nextMessages.slice(-MAX_STORED_MESSAGES_PER_SESSION),
        };
        const rest = idx >= 0 ? existing.filter((s) => s.id !== sessionId) : existing;
        const nextList = [updatedSession, ...rest].slice(0, MAX_STORED_SESSIONS_PER_BOARD);
        return pruneSessionsMap({ ...prev, [boardId]: nextList });
      });
    },
    []
  );

  const handleSelectSession = useCallback((boardId: string, sessionId: string) => {
    setActiveSessionIdByBoard((prev) => ({ ...prev, [boardId]: sessionId }));
  }, []);

  const handleCreateNewSession = useCallback((boardId: string) => {
    setActiveSessionIdByBoard((prev) => ({ ...prev, [boardId]: null }));
  }, []);

  const handleDeleteSession = useCallback((boardId: string, sessionId: string) => {
    setSessionsByBoard((prev) => {
      const list = prev[boardId] ?? [];
      const nextList = list.filter((s) => s.id !== sessionId);
      if (nextList.length === 0) {
        const copy = { ...prev };
        delete copy[boardId];
        return copy;
      }
      return { ...prev, [boardId]: nextList };
    });
    setActiveSessionIdByBoard((prev) =>
      prev[boardId] === sessionId ? { ...prev, [boardId]: null } : prev
    );
  }, []);

  const handleAiBoardUpdated = useCallback(
    (updated: IdeaBoardRecord, nextVersions: IdeaBoardVersionRecord[]) => {
      syncRevMapRef.current[updated.id] = Math.max(
        syncRevMapRef.current[updated.id] ?? 0,
        updated.sync_rev
      );
      setBoardByKind((prev) => ({ ...prev, [updated.kind]: updated }));
      setVersionsByBoard((prev) => ({ ...prev, [updated.id]: nextVersions }));
      setRevisionByKind((prev) => ({ ...prev, [updated.kind]: prev[updated.kind] + 1 }));
      setBoards((prev) =>
        prev.map((b) =>
          b.id === updated.id
            ? {
                ...b,
                summary_text: updated.summary_text,
                version: updated.version,
                sync_rev: updated.sync_rev,
                updated_at: updated.updated_at,
              }
            : b
        )
      );
      setSaveState('saved');
    },
    []
  );

  const handleCloseAiPanel = useCallback(() => setAiOpen(false), []);

  useEffect(() => {
    setIsMac(isMacDesktop());
  }, []);

  const enterImmersive = useCallback(() => {
    preImmersiveRef.current = { listOpen, aiOpen };
    setListOpen(false);
    setAiOpen(false);
    setImmersive(true);
  }, [listOpen, aiOpen]);

  const exitImmersive = useCallback(() => {
    setImmersive(false);
    const prev = preImmersiveRef.current;
    preImmersiveRef.current = null;
    if (prev) {
      setListOpen(prev.listOpen);
      setAiOpen(prev.aiOpen);
    }
  }, []);

  const toggleImmersive = useCallback(() => {
    if (immersive) exitImmersive();
    else enterImmersive();
  }, [immersive, enterImmersive, exitImmersive]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleImmersive();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleImmersive]);

  const activeBoard = boardByKind[mode];
  const activeVersions = activeBoard ? versionsByBoard[activeBoard.id] ?? [] : [];

  const saveTimerRef = useRef<number | null>(null);
  const pendingContentRef = useRef<{
    boardId: string;
    kind: IdeaBoardKind;
    content: string;
  } | null>(null);
  const isSavingRef = useRef(false);
  const syncRevMapRef = useRef<Record<string, number>>({});
  const modeRef = useRef<IdeaBoardKind>(mode);
  const boardByKindRef = useRef(boardByKind);
  const initialRoutedRef = useRef(false);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    boardByKindRef.current = boardByKind;
  }, [boardByKind]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const syncUrl = useCallback(
    (nextMode: IdeaBoardKind, nextId?: string | null) => {
      const sp = new URLSearchParams();
      sp.set('mode', nextMode);
      if (nextId) sp.set('id', nextId);
      router.replace(`/ideas?${sp.toString()}`, { scroll: false });
    },
    [router]
  );

  const loadBoardList = useCallback(async () => {
    try {
      const res = await fetch('/api/ideas?limit=200', { cache: 'no-store' });
      if (!res.ok) return [] as IdeaBoardListItem[];
      const data = (await res.json()) as {
        boards?: IdeaBoardListItem[];
        folders?: IdeaFolder[];
      };
      const list = Array.isArray(data.boards) ? data.boards : [];
      const folderList = Array.isArray(data.folders) ? data.folders : [];
      setBoards(list);
      setFolders(folderList);
      return list;
    } catch {
      return [] as IdeaBoardListItem[];
    }
  }, []);

  const loadBoardDetail = useCallback(
    async (id: string, opts?: { silent?: boolean; bumpRevision?: boolean }) => {
      const cached = boardByKindRef.current;
      if (!opts?.silent) {
        const targetKind: IdeaBoardKind | null =
          cached.sketch?.id === id
            ? 'sketch'
            : cached.diagram?.id === id
            ? 'diagram'
            : modeRef.current;
        setLoadingKind(targetKind);
      }
      try {
        const res = await fetch(`/api/ideas/${encodeURIComponent(id)}?versions=1`, {
          cache: 'no-store',
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          board?: IdeaBoardRecord;
          versions?: IdeaBoardVersionRecord[];
        };
        if (!data.board) return null;

        const loaded = data.board;
        syncRevMapRef.current[loaded.id] = loaded.sync_rev;
        setBoardByKind((prev) => ({ ...prev, [loaded.kind]: loaded }));
        setMountedKinds((prev) => (prev[loaded.kind] ? prev : { ...prev, [loaded.kind]: true }));
        setVersionsByBoard((prev) => ({
          ...prev,
          [loaded.id]: Array.isArray(data.versions) ? data.versions : [],
        }));
        if (modeRef.current === loaded.kind) {
          setTitleDraft(loaded.title);
        }
        if (opts?.bumpRevision !== false) {
          setRevisionByKind((prev) => ({ ...prev, [loaded.kind]: prev[loaded.kind] + 1 }));
        }
        writeLastBoardId(loaded.kind, loaded.id);
        return loaded;
      } catch {
        return null;
      } finally {
        if (!opts?.silent) setLoadingKind(null);
      }
    },
    []
  );

  // 初始化加载列表，并预定位当前模式白板
  useEffect(() => {
    let active = true;
    void (async () => {
      const list = await loadBoardList();
      if (!active || initialRoutedRef.current) return;
      initialRoutedRef.current = true;

      if (initialIdParam) {
        const target = list.find((b) => b.id === initialIdParam);
        if (target) {
          setMode(target.kind);
          setMountedKinds((prev) => ({ ...prev, [target.kind]: true }));
          await loadBoardDetail(target.id);
          return;
        }
      }

      const targetMode: IdeaBoardKind = initialModeParam === 'diagram' ? 'diagram' : 'sketch';
      setMode(targetMode);
      setMountedKinds((prev) => ({ ...prev, [targetMode]: true }));
      const lastMap = readLastBoardMap();
      const modeBoards = list.filter((b) => b.kind === targetMode);
      const preferred =
        (lastMap[targetMode] && modeBoards.find((b) => b.id === lastMap[targetMode])) ||
        modeBoards[0];
      if (preferred) {
        await loadBoardDetail(preferred.id);
      }
    })();
    return () => {
      active = false;
    };
  }, [initialIdParam, initialModeParam, loadBoardDetail, loadBoardList]);

  // 切换模式时同步标题输入框
  useEffect(() => {
    setTitleDraft(boardByKind[mode]?.title ?? '');
  }, [mode, boardByKind]);

  // 立即 flush 未保存的内容
  const flushSave = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingContentRef.current;
    if (!pending || readOnly) return;
    pendingContentRef.current = null;

    isSavingRef.current = true;
    setSaveState('saving');
    try {
      const res = await fetch(`/api/ideas/${encodeURIComponent(pending.boardId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: pending.content }),
      });
      if (!res.ok) throw new Error('保存失败');
      const data = (await res.json()) as {
        board?: IdeaBoardRecord;
        versions?: IdeaBoardVersionRecord[];
      };
      if (data.board) {
        const saved = data.board;
        syncRevMapRef.current[saved.id] = Math.max(
          syncRevMapRef.current[saved.id] ?? 0,
          saved.sync_rev
        );
        if (Array.isArray(data.versions)) {
          setVersionsByBoard((prev) => ({ ...prev, [saved.id]: data.versions! }));
        }
        setBoardByKind((prev) =>
          prev[saved.kind]?.id === saved.id
            ? {
                ...prev,
                [saved.kind]: {
                  ...prev[saved.kind]!,
                  version: saved.version,
                  sync_rev: saved.sync_rev,
                  summary_text: saved.summary_text,
                  updated_at: saved.updated_at,
                  content: saved.content,
                },
              }
            : prev
        );
        setBoards((prev) =>
          prev.map((b) =>
            b.id === saved.id
              ? {
                  ...b,
                  summary_text: saved.summary_text,
                  version: saved.version,
                  sync_rev: saved.sync_rev,
                  updated_at: saved.updated_at,
                }
              : b
          )
        );
      }
      setSaveState('saved');
    } catch {
      setSaveState('error');
    } finally {
      isSavingRef.current = false;
    }
  }, [readOnly]);

  const scheduleSaveContent = useCallback(
    (boardId: string, kind: IdeaBoardKind, nextContent: string) => {
      if (readOnly) return;
      pendingContentRef.current = { boardId, kind, content: nextContent };
      setSaveState('saving');
      setBoardByKind((prev) =>
        prev[kind]?.id === boardId
          ? { ...prev, [kind]: { ...prev[kind]!, content: nextContent } }
          : prev
      );
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        void flushSave();
      }, 750);
    },
    [flushSave, readOnly]
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  // 实时监听外部 AI / MCP 更新（每 3 秒轻量轮询当前激活白板的 meta 版本号）
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      const cur = boardByKindRef.current[modeRef.current];
      if (!cur || isSavingRef.current || pendingContentRef.current) return;
      try {
        const res = await fetch(`/api/ideas/${encodeURIComponent(cur.id)}?meta=1`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as { meta?: IdeaBoardMeta };
        const localSyncRev = syncRevMapRef.current[cur.id] ?? cur.sync_rev;
        if (data.meta && data.meta.id === cur.id && data.meta.sync_rev > localSyncRev) {
          const updated = await loadBoardDetail(cur.id, { silent: true, bumpRevision: true });
          if (updated) {
            void loadBoardList();
            showToast('检测到外部 AI / MCP 更新，已同步最新画布');
          }
        }
      } catch {}
    }, 3000);
    return () => window.clearInterval(timer);
  }, [loadBoardDetail, loadBoardList, showToast]);

  const handleSelectBoard = async (board: IdeaBoardListItem) => {
    if (boardByKind[board.kind]?.id === board.id) {
      setMode(board.kind);
      syncUrl(board.kind, board.id);
      return;
    }
    await flushSave();
    setMode(board.kind);
    setMountedKinds((prev) => (prev[board.kind] ? prev : { ...prev, [board.kind]: true }));
    await loadBoardDetail(board.id);
    syncUrl(board.kind, board.id);
  };

  // 零延迟双向切换：已挂载的画布直接通过 CSS 显隐切换，不重建 iframe 或画布实例
  const handleSwitchMode = async (nextMode: IdeaBoardKind) => {
    if (nextMode === mode) return;
    await flushSave();
    setMode(nextMode);
    setMountedKinds((prev) => (prev[nextMode] ? prev : { ...prev, [nextMode]: true }));

    const existingActive = boardByKindRef.current[nextMode];
    if (existingActive) {
      syncUrl(nextMode, existingActive.id);
      return;
    }

    const lastMap = readLastBoardMap();
    const modeBoards = boards.filter((b) => b.kind === nextMode);
    const target =
      (lastMap[nextMode] && modeBoards.find((b) => b.id === lastMap[nextMode])) || modeBoards[0];
    if (target) {
      await loadBoardDetail(target.id);
      syncUrl(nextMode, target.id);
    } else {
      syncUrl(nextMode, null);
    }
  };

  const handleCreateBoard = async (
    targetKind: IdeaBoardKind = mode,
    folderId: string | null = null
  ) => {
    if (readOnly || creating) return;
    await flushSave();
    setCreating(true);
    try {
      const res = await fetch('/api/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: targetKind,
          folder_id: folderId,
          title: targetKind === 'diagram' ? '未命名思维图' : '未命名手绘',
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(body.error || '创建失败');
        return;
      }
      const data = (await res.json()) as { board?: IdeaBoardRecord };
      if (data.board) {
        setMode(targetKind);
        setMountedKinds((prev) => ({ ...prev, [targetKind]: true }));
        await loadBoardList();
        await loadBoardDetail(data.board.id);
        syncUrl(targetKind, data.board.id);
      }
    } finally {
      setCreating(false);
    }
  };

  const handleCommitTitle = async () => {
    if (!activeBoard || readOnly) return;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === activeBoard.title) {
      setTitleDraft(activeBoard.title);
      return;
    }
    const res = await fetch(`/api/ideas/${encodeURIComponent(activeBoard.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: trimmed }),
    });
    if (res.ok) {
      const data = (await res.json()) as { board?: IdeaBoardRecord };
      if (data.board) {
        const saved = data.board;
        syncRevMapRef.current[saved.id] = Math.max(
          syncRevMapRef.current[saved.id] ?? 0,
          saved.sync_rev
        );
        setBoardByKind((prev) =>
          prev[saved.kind]?.id === saved.id
            ? {
                ...prev,
                [saved.kind]: {
                  ...prev[saved.kind]!,
                  title: saved.title,
                  version: saved.version,
                  sync_rev: saved.sync_rev,
                },
              }
            : prev
        );
        setBoards((prev) =>
          prev.map((b) =>
            b.id === saved.id
              ? { ...b, title: saved.title, version: saved.version, sync_rev: saved.sync_rev }
              : b
          )
        );
      }
    }
  };

  const handleTogglePin = async (item: IdeaBoardListItem) => {
    if (readOnly) return;
    const res = await fetch(`/api/ideas/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_pinned: !item.is_pinned }),
    });
    if (res.ok) {
      await loadBoardList();
    }
  };

  const handleConfirmDeleteBoard = async () => {
    const item = pendingDeleteBoard;
    if (!item || readOnly || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/ideas/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) return;
      setSessionsByBoard((prev) => {
        if (!(item.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      setActiveSessionIdByBoard((prev) => {
        if (!(item.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      const nextList = await loadBoardList();
      if (boardByKind[item.kind]?.id === item.id) {
        const remaining = nextList.filter((b) => b.kind === item.kind);
        if (remaining[0]) {
          await loadBoardDetail(remaining[0].id);
          if (modeRef.current === item.kind) syncUrl(item.kind, remaining[0].id);
        } else {
          setBoardByKind((prev) => ({ ...prev, [item.kind]: null }));
          if (modeRef.current === item.kind) {
            setTitleDraft('');
            syncUrl(item.kind, null);
          }
        }
      }
      setPendingDeleteBoard(null);
      showToast(`已删除「${item.title}」`);
    } finally {
      setDeleting(false);
    }
  };

  const handleCreateFolder = async (name: string, parentId: string | null = null) => {
    if (readOnly) return;
    const res = await fetch('/api/ideas/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: mode, name, parent_id: parentId }),
    });
    if (res.ok) {
      await loadBoardList();
    }
  };

  const handleRenameFolder = async (id: string, name: string) => {
    if (readOnly) return;
    const res = await fetch(`/api/ideas/folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (res.ok) {
      setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, name } : f)));
    }
  };

  const handleToggleFolderExpand = (folder: IdeaFolder) => {
    const nextExpanded = !folder.is_expanded;
    setFolders((prev) =>
      prev.map((f) => (f.id === folder.id ? { ...f, is_expanded: nextExpanded } : f))
    );
    if (readOnly) return;
    void fetch(`/api/ideas/folders/${encodeURIComponent(folder.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_expanded: nextExpanded }),
    });
  };

  const handleConfirmDeleteFolder = async () => {
    const folder = pendingDeleteFolder;
    if (!folder || readOnly || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/ideas/folders/${encodeURIComponent(folder.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) return;
      setPendingDeleteFolder(null);
      await loadBoardList();
      showToast(`已删除文件夹「${folder.name}」`);
    } finally {
      setDeleting(false);
    }
  };

  const handleMoveBoardToFolder = async (boardId: string, folderId: string | null) => {
    if (readOnly) return;
    const res = await fetch(`/api/ideas/${encodeURIComponent(boardId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder_id: folderId }),
    });
    if (res.ok) {
      const data = (await res.json()) as { board?: IdeaBoardRecord };
      if (data.board) {
        const saved = data.board;
        syncRevMapRef.current[saved.id] = Math.max(
          syncRevMapRef.current[saved.id] ?? 0,
          saved.sync_rev
        );
        setBoards((prev) =>
          prev.map((b) =>
            b.id === saved.id
              ? { ...b, folder_id: saved.folder_id, sync_rev: saved.sync_rev }
              : b
          )
        );
        setBoardByKind((prev) =>
          prev[saved.kind]?.id === saved.id
            ? {
                ...prev,
                [saved.kind]: {
                  ...prev[saved.kind]!,
                  folder_id: saved.folder_id,
                  sync_rev: saved.sync_rev,
                },
              }
            : prev
        );
      }
    }
  };

  const handleMoveFolderToParent = async (folderId: string, parentId: string | null) => {
    if (readOnly) return;
    const res = await fetch(`/api/ideas/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent_id: parentId }),
    });
    if (res.ok) {
      await loadBoardList();
    }
  };

  const sketchCount = useMemo(
    () => boards.filter((b) => b.kind === 'sketch').length,
    [boards]
  );
  const diagramCount = useMemo(
    () => boards.filter((b) => b.kind === 'diagram').length,
    [boards]
  );

  const activeSessions = activeBoard
    ? sessionsByBoard[activeBoard.id] ?? EMPTY_SESSIONS
    : EMPTY_SESSIONS;
  const activeSessionId = activeBoard ? activeSessionIdByBoard[activeBoard.id] ?? null : null;
  const sketchBoard = boardByKind.sketch;
  const diagramBoard = boardByKind.diagram;

  return (
    <div
      className={
        immersive
          ? 'fixed inset-0 z-50 flex flex-col overflow-hidden bg-[var(--surface-canvas)]'
          : 'relative flex h-full w-full min-w-0 min-h-0 flex-col overflow-hidden bg-[var(--surface-canvas)]'
      }
    >
      {/* 沉浸全屏模式下 macOS 顶部红绿灯安全拖拽条 */}
      {immersive && isMac && <div data-tauri-drag-region className="h-8 shrink-0 w-full" />}

      {/* 三栏并列等高主行：左目录 | 中央（顶栏 + 画布） | 右对话面板 */}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {/* ==================== 左栏：与「笔记」一致的多级目录与收藏 ==================== */}
      {!immersive && listOpen && (
        <aside
          style={{ width: leftPane.width }}
          className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-hairline)]"
        >
          <IdeaExplorerPane
            kind={mode}
            folders={folders}
            boards={boards}
            activeBoardId={activeBoard?.id ?? null}
            activeTitleDraft={activeBoard ? titleDraft : undefined}
            readOnly={readOnly}
            onSelectBoard={(b) => void handleSelectBoard(b)}
            onCreateBoard={(fid) => void handleCreateBoard(mode, fid ?? null)}
            onTogglePinBoard={(b) => void handleTogglePin(b)}
            onRequestDeleteBoard={(b) => setPendingDeleteBoard(b)}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onToggleFolderExpand={handleToggleFolderExpand}
            onRequestDeleteFolder={(f) => setPendingDeleteFolder(f)}
            onMoveBoardToFolder={handleMoveBoardToFolder}
            onMoveFolderToParent={handleMoveFolderToParent}
            onOpenQuickSwitcher={openCommandPalette}
          />
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整灵感目录宽度"
            title="拖拽调整宽度，双击恢复默认"
            onPointerDown={leftPane.handlePointerDown}
            onDoubleClick={leftPane.resetWidth}
            className="group/resize absolute right-0 top-0 bottom-0 z-30 flex w-[6px] translate-x-1/2 cursor-col-resize items-center justify-center"
          >
            <span
              className={`h-full w-[2px] rounded-full transition-colors ${
                leftPane.isResizing
                  ? 'bg-gray-400/80'
                  : 'bg-transparent group-hover/resize:bg-gray-300/80'
              }`}
            />
          </div>
        </aside>
      )}

      {/* ==================== 中央主体（52px 顶栏 + Keep-Alive 双画布） ==================== */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">

      {/* 顶部工具栏（与全站 52px 顶栏对齐；沉浸全屏时隐藏） */}
      {!immersive && (
      <header
        data-tauri-drag-region
        className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-3"
      >
        {/* 左侧：收起/展开列表 + 当前标题 + 保存状态 */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={toggleListOpen}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
              listOpen
                ? 'bg-[var(--surface-subtle)] text-gray-900'
                : 'text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
            }`}
            title={listOpen ? '收起目录' : '展开目录'}
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          {activeBoard ? (
            <div className="flex min-w-0 items-center gap-2">
              <input
                value={titleDraft}
                readOnly={readOnly}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void handleCommitTitle()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="min-w-[100px] max-w-[240px] rounded-[var(--radius-xs)] bg-transparent px-1.5 py-1 text-[13.5px] font-semibold text-gray-900 focus:bg-[var(--surface-subtle)] focus:outline-none truncate"
              />
              <IdeaVersionPopover
                board={activeBoard}
                versions={activeVersions}
                saveState={saveState}
                readOnly={readOnly}
                onRestored={(updated, nextVersions, restoredVersion) => {
                  syncRevMapRef.current[updated.id] = Math.max(
                    syncRevMapRef.current[updated.id] ?? 0,
                    updated.sync_rev
                  );
                  setBoardByKind((prev) => ({ ...prev, [updated.kind]: updated }));
                  setVersionsByBoard((prev) => ({ ...prev, [updated.id]: nextVersions }));
                  setRevisionByKind((prev) => ({ ...prev, [updated.kind]: prev[updated.kind] + 1 }));
                  setBoards((prev) =>
                    prev.map((b) =>
                      b.id === updated.id
                        ? {
                            ...b,
                            summary_text: updated.summary_text,
                            version: updated.version,
                            sync_rev: updated.sync_rev,
                            updated_at: updated.updated_at,
                          }
                        : b
                    )
                  );
                  setSaveState('saved');
                  showToast(`已恢复至 v${restoredVersion}`);
                }}
                onSavedSnapshot={(updated, nextVersions, message) => {
                  syncRevMapRef.current[updated.id] = Math.max(
                    syncRevMapRef.current[updated.id] ?? 0,
                    updated.sync_rev
                  );
                  setBoardByKind((prev) => ({ ...prev, [updated.kind]: updated }));
                  setVersionsByBoard((prev) => ({ ...prev, [updated.id]: nextVersions }));
                  setBoards((prev) =>
                    prev.map((b) =>
                      b.id === updated.id
                        ? {
                            ...b,
                            version: updated.version,
                            sync_rev: updated.sync_rev,
                            updated_at: updated.updated_at,
                          }
                        : b
                    )
                  );
                  showToast(message);
                }}
              />
            </div>
          ) : (
            <span className="text-[13.5px] font-semibold text-gray-900">灵感</span>
          )}
        </div>

        {/* 中央：双向模式切换（手绘 ↔ 思维） */}
        <div
          className="inline-flex shrink-0 items-center rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
          role="tablist"
          aria-label="切换灵感模式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'sketch'}
            onClick={() => void handleSwitchMode('sketch')}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-3 py-1 text-[12.5px] font-medium transition-all cursor-pointer ${
              mode === 'sketch'
                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            <PenTool className="h-3.5 w-3.5" />
            <span>手绘</span>
            <span className="font-mono text-[10.5px] text-gray-400">{sketchCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'diagram'}
            onClick={() => void handleSwitchMode('diagram')}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-3 py-1 text-[12.5px] font-medium transition-all cursor-pointer ${
              mode === 'diagram'
                ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>思维</span>
            <span className="font-mono text-[10.5px] text-gray-400">{diagramCount}</span>
          </button>
        </div>

        {/* 右侧：新建 + 沉浸全屏 + 右侧边栏开关 */}
        <div className="flex flex-1 items-center justify-end gap-1.5">
          {!readOnly && (
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleCreateBoard(mode)}
              className="apple-btn-secondary h-8 px-2.5 text-[12px] inline-flex items-center gap-1 cursor-pointer shrink-0"
              title={`新建${mode === 'sketch' ? '手绘' : '思维'}`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">新建</span>
            </button>
          )}
          <button
            type="button"
            onClick={enterImmersive}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer"
            title="沉浸全屏 (⌘⇧F)"
            aria-label="沉浸全屏"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
          {!aiOpen && (
            <button
              type="button"
              onClick={() => setAiOpen(true)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer"
              title="展开对话面板"
              aria-label="展开对话面板"
            >
              <PanelRight className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>
      )}

      {/* 沉浸全屏右下角轻量悬浮控制胶囊（避免遮挡右上角素材库按钮） */}
      {immersive && (
        <div
          style={aiOpen ? { right: rightPane.width + 12 } : undefined}
          className="fixed bottom-3 right-3 z-[60] flex items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/90 p-1 shadow-[var(--shadow-card)] backdrop-blur-md opacity-80 transition-all hover:opacity-100"
        >
          <button
            type="button"
            onClick={() => setAiOpen((v) => !v)}
            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors cursor-pointer ${
              aiOpen
                ? 'bg-[var(--surface-subtle)] text-gray-900'
                : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
            }`}
            title={aiOpen ? '收起对话面板' : '展开对话面板'}
            aria-label={aiOpen ? '收起对话面板' : '展开对话面板'}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={exitImmersive}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[11.5px] font-medium text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer"
            title="退出沉浸全屏 (⌘⇧F)"
            aria-label="退出沉浸全屏"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>退出全屏</span>
          </button>
        </div>
      )}

      {/* 中央 Keep-Alive 双画布区 */}
      <div
        className={`relative min-h-0 min-w-0 flex-1 bg-[var(--surface-canvas)] ${
          leftPane.isResizing || rightPane.isResizing ? 'pointer-events-none' : ''
        }`}
      >
          {/* 手绘画布（懒挂载 + 常驻保活） */}
          {mountedKinds.sketch && sketchBoard && (
            <div className={mode === 'sketch' ? 'h-full w-full' : 'hidden'}>
              <ExcalidrawCanvas
                key={`sketch-${sketchBoard.id}`}
                boardId={sketchBoard.id}
                title={sketchBoard.title}
                content={sketchBoard.content}
                revision={revisionByKind.sketch}
                readOnly={readOnly}
                onChangeContent={(next) => scheduleSaveContent(sketchBoard.id, 'sketch', next)}
              />
            </div>
          )}

          {/* 思维画布（懒挂载 + 常驻保活） */}
          {mountedKinds.diagram && diagramBoard && (
            <div className={mode === 'diagram' ? 'h-full w-full' : 'hidden'}>
              <DrawioCanvas
                key={`diagram-${diagramBoard.id}`}
                boardId={diagramBoard.id}
                title={diagramBoard.title}
                xml={diagramBoard.content}
                revision={revisionByKind.diagram}
                readOnly={readOnly}
                onChangeXml={(next) => scheduleSaveContent(diagramBoard.id, 'diagram', next)}
              />
            </div>
          )}

          {/* 当前模式加载中 */}
          {loadingKind === mode && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-[var(--surface-canvas)]/90 text-[13px] text-gray-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              正在加载画布...
            </div>
          )}

          {/* 当前模式空状态 */}
          {loadingKind !== mode && !activeBoard && (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
              {mode === 'sketch' ? (
                <PenTool className="h-8 w-8 text-gray-300" />
              ) : (
                <GitBranch className="h-8 w-8 text-gray-300" />
              )}
              <div className="space-y-1">
                <p className="text-[14px] font-medium text-gray-900">
                  还没有{mode === 'sketch' ? '手绘白板' : '思维图表'}
                </p>
                <p className="text-[12.5px] text-gray-400">
                  {mode === 'sketch'
                    ? '极简自由手绘白板，支持本地 AI 生成与 MCP 读写。'
                    : '专业架构图与流程图工作台，支持本地 AI 对话改图与 MCP 读写。'}
                </p>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => void handleCreateBoard(mode)}
                  className="apple-btn-primary h-8.5 px-4 text-[12.5px] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  新建{mode === 'sketch' ? '手绘白板' : '思维图表'}
                </button>
              )}
            </div>
          )}

          {/* 顶部轻提示 Toast */}
          {toast && (
            <div className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/95 px-3.5 py-1.5 text-[12px] font-medium text-gray-800 shadow-md backdrop-blur-md">
              {toast}
            </div>
          )}
      </div>
      </div>

      {/* ==================== 右栏：等高可调宽对话面板 ==================== */}
      {aiOpen && (
        <aside
          style={{ width: rightPane.width }}
          className="relative flex h-full shrink-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-canvas)]"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整对话面板宽度"
            title="拖拽调整宽度，双击恢复默认"
            onPointerDown={rightPane.handlePointerDown}
            onDoubleClick={rightPane.resetWidth}
            className="group/resize absolute left-0 top-0 bottom-0 z-30 flex w-[6px] -translate-x-1/2 cursor-col-resize items-center justify-center"
          >
            <span
              className={`h-full w-[2px] rounded-full transition-colors ${
                rightPane.isResizing
                  ? 'bg-gray-400/80'
                  : 'bg-transparent group-hover/resize:bg-gray-300/80'
              }`}
            />
          </div>
          <IdeaAiPanel
            kind={mode}
            board={activeBoard}
            versions={activeVersions}
            readOnly={readOnly}
            sessions={activeSessions}
            activeSessionId={activeSessionId}
            onSelectSession={(sessionId) => {
              if (!activeBoard) return;
              handleSelectSession(activeBoard.id, sessionId);
            }}
            onCreateNewSession={() => {
              if (!activeBoard) return;
              handleCreateNewSession(activeBoard.id);
            }}
            onDeleteSession={(sessionId) => {
              if (!activeBoard) return;
              handleDeleteSession(activeBoard.id, sessionId);
            }}
            onUpsertSessionMessages={handleUpsertSessionMessages}
            onBoardUpdated={handleAiBoardUpdated}
            onClose={handleCloseAiPanel}
          />
        </aside>
      )}
      </div>

      {/* 删除确认弹窗 */}
      <ConfirmDialog
        open={Boolean(pendingDeleteBoard)}
        title={`删除「${pendingDeleteBoard?.title ?? ''}」？`}
        description="删除后将同时移除该白板的全部历史版本快照，且无法恢复。"
        confirmLabel="确认删除"
        destructive
        busy={deleting}
        onCancel={() => {
          if (!deleting) setPendingDeleteBoard(null);
        }}
        onConfirm={() => void handleConfirmDeleteBoard()}
      />
      <ConfirmDialog
        open={Boolean(pendingDeleteFolder)}
        title={`删除文件夹「${pendingDeleteFolder?.name ?? ''}」？`}
        description="删除后，文件夹内的子文件夹与白板会自动移至上一级目录，不会丢失任何内容。"
        confirmLabel="确认删除"
        destructive
        busy={deleting}
        onCancel={() => {
          if (!deleting) setPendingDeleteFolder(null);
        }}
        onConfirm={() => void handleConfirmDeleteFolder()}
      />
    </div>
  );
}
