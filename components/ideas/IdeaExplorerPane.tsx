'use client';

import { memo, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  MoreHorizontal,
  Pencil,
  PenTool,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { isImeComposing } from '@/lib/ime';
import type { IdeaBoardKind, IdeaBoardListItem, IdeaFolder } from '@/lib/ideas/types';

type IdeaExplorerPaneProps = {
  kind: IdeaBoardKind;
  folders: IdeaFolder[];
  boards: IdeaBoardListItem[];
  activeBoardId: string | null;
  activeTitleDraft?: string;
  readOnly?: boolean;
  onSelectBoard: (board: IdeaBoardListItem) => void;
  onCreateBoard: (folderId?: string | null) => void;
  onTogglePinBoard: (board: IdeaBoardListItem) => void;
  onRequestDeleteBoard: (board: IdeaBoardListItem) => void;
  onCreateFolder: (name: string, parentId?: string | null) => Promise<void>;
  onRenameFolder: (id: string, name: string) => Promise<void>;
  onToggleFolderExpand: (folder: IdeaFolder) => void;
  onRequestDeleteFolder: (folder: IdeaFolder) => void;
  onMoveBoardToFolder: (boardId: string, folderId: string | null) => Promise<void>;
  onMoveFolderToParent: (folderId: string, parentId: string | null) => Promise<void>;
  onOpenQuickSwitcher: () => void;
};

function IdeaExplorerPane({
  kind,
  folders,
  boards,
  activeBoardId,
  activeTitleDraft,
  readOnly = false,
  onSelectBoard,
  onCreateBoard,
  onTogglePinBoard,
  onRequestDeleteBoard,
  onCreateFolder,
  onRenameFolder,
  onToggleFolderExpand,
  onRequestDeleteFolder,
  onMoveBoardToFolder,
  onMoveFolderToParent,
  onOpenQuickSwitcher,
}: IdeaExplorerPaneProps) {
  const [creatingFolderParent, setCreatingFolderParent] = useState<string | null | undefined>(
    undefined
  );
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
  const [boardMenuKey, setBoardMenuKey] = useState<string | null>(null);

  const modeBoards = useMemo(() => boards.filter((b) => b.kind === kind), [boards, kind]);
  const modeFolders = useMemo(() => folders.filter((f) => f.kind === kind), [folders, kind]);
  const pinnedBoards = useMemo(() => modeBoards.filter((b) => b.is_pinned), [modeBoards]);

  const boardsByFolder = useMemo(() => {
    const map = new Map<string, IdeaBoardListItem[]>();
    for (const board of modeBoards) {
      const validFolder =
        board.folder_id && modeFolders.some((f) => f.id === board.folder_id)
          ? board.folder_id
          : null;
      const key = validFolder ?? '__root__';
      const arr = map.get(key) ?? [];
      arr.push(board);
      map.set(key, arr);
    }
    return map;
  }, [modeBoards, modeFolders]);

  const foldersByParent = useMemo(() => {
    const map = new Map<string, IdeaFolder[]>();
    for (const folder of modeFolders) {
      const validParent =
        folder.parent_id && modeFolders.some((f) => f.id === folder.parent_id)
          ? folder.parent_id
          : null;
      const key = validParent ?? '__root__';
      const arr = map.get(key) ?? [];
      arr.push(folder);
      map.set(key, arr);
    }
    return map;
  }, [modeFolders]);

  const submitNewFolder = async () => {
    const trimmed = newFolderName.trim();
    const parentId = creatingFolderParent ?? null;
    setCreatingFolderParent(undefined);
    setNewFolderName('');
    if (!trimmed || readOnly) return;
    await onCreateFolder(trimmed, parentId);
  };

  const submitRenameFolder = async (id: string) => {
    const trimmed = renameDraft.trim();
    setRenamingFolderId(null);
    if (!trimmed || readOnly) return;
    await onRenameFolder(id, trimmed);
  };

  const isDescendantFolder = (ancestorId: string, candidateId: string | null): boolean => {
    let cursor = candidateId;
    const visited = new Set<string>();
    while (cursor) {
      if (cursor === ancestorId) return true;
      if (visited.has(cursor)) break;
      visited.add(cursor);
      const found = modeFolders.find((f) => f.id === cursor);
      cursor = found?.parent_id ?? null;
    }
    return false;
  };

  const handleDropOnFolder = async (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverTarget(null);
    if (readOnly) return;
    const boardId = e.dataTransfer.getData('application/x-newmind-idea');
    const folderId = e.dataTransfer.getData('application/x-newmind-idea-folder');
    if (boardId) {
      await onMoveBoardToFolder(boardId, targetFolderId);
    } else if (
      folderId &&
      folderId !== targetFolderId &&
      !isDescendantFolder(folderId, targetFolderId)
    ) {
      await onMoveFolderToParent(folderId, targetFolderId);
    }
  };

  const ItemIcon = kind === 'diagram' ? GitBranch : PenTool;
  const sectionLabel = kind === 'diagram' ? '思维' : '手绘';

  const renderBoardRow = (board: IdeaBoardListItem, depth: number, inFavorites = false) => {
    const isActive = board.id === activeBoardId;
    const rowKey = inFavorites ? `fav-${board.id}` : board.id;
    const isMenuOpen = boardMenuKey === rowKey;
    const displayTitle =
      isActive && activeTitleDraft !== undefined
        ? activeTitleDraft.trim() || (kind === 'diagram' ? '未命名思维图' : '未命名手绘')
        : board.title || (kind === 'diagram' ? '未命名思维图' : '未命名手绘');

    return (
      <div
        key={rowKey}
        draggable={!inFavorites && !readOnly}
        onDragStart={(e) => {
          if (inFavorites || readOnly) return;
          e.dataTransfer.setData('application/x-newmind-idea', board.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        className={`group relative flex w-full items-center gap-1.5 rounded-[var(--radius-sm)] py-1.5 pr-1.5 text-[13px] transition-colors ${
          isActive
            ? 'bg-[var(--surface-sidebar-active)] font-medium text-gray-900'
            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectBoard(board)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <ItemIcon
            className={`h-3.5 w-3.5 shrink-0 ${
              isActive ? 'text-gray-800 icon-active' : 'text-gray-400/80'
            }`}
          />
          <span className="min-w-0 flex-1 truncate">{displayTitle}</span>
        </button>

        {!inFavorites && board.is_pinned && !isMenuOpen && (
          <Star className="h-2.5 w-2.5 shrink-0 fill-amber-400 text-amber-400 opacity-80 group-hover:hidden" />
        )}

        {!readOnly && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setBoardMenuKey(isMenuOpen ? null : rowKey);
            }}
            title="更多操作"
            aria-label="更多操作"
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-opacity cursor-pointer ${
              isMenuOpen
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
            }`}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        )}

        {isMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-20"
              onClick={(e) => {
                e.stopPropagation();
                setBoardMenuKey(null);
              }}
            />
            <div className="apple-popover absolute right-1 top-7 z-30 w-40 p-1.5 text-[13px] animate-apple-pop">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setBoardMenuKey(null);
                  onTogglePinBoard(board);
                }}
                className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
              >
                <Star
                  className={`h-3.5 w-3.5 ${
                    board.is_pinned ? 'fill-amber-400 text-amber-500' : 'text-gray-400'
                  }`}
                />
                {board.is_pinned ? '取消收藏' : `收藏${sectionLabel}`}
              </button>
              <div className="my-1 border-t border-[var(--border-hairline)]" />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setBoardMenuKey(null);
                  onRequestDeleteBoard(board);
                }}
                className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除{sectionLabel}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  const renderFolderBranch = (folder: IdeaFolder, depth: number) => {
    const childFolders = foldersByParent.get(folder.id) ?? [];
    const childBoards = boardsByFolder.get(folder.id) ?? [];
    const isDropTarget = dragOverTarget === folder.id;
    const isRenaming = renamingFolderId === folder.id;
    const isMenuOpen = folderMenuId === folder.id;

    return (
      <div key={folder.id}>
        <div
          draggable={!isRenaming && !readOnly}
          onDragStart={(e) => {
            if (readOnly) return;
            e.dataTransfer.setData('application/x-newmind-idea-folder', folder.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!readOnly && dragOverTarget !== folder.id) setDragOverTarget(folder.id);
          }}
          onDragLeave={() => {
            if (dragOverTarget === folder.id) setDragOverTarget(null);
          }}
          onDrop={(e) => void handleDropOnFolder(e, folder.id)}
          style={{ paddingLeft: `${6 + depth * 14}px` }}
          className={`group relative flex items-center gap-1 rounded-[var(--radius-sm)] py-1.5 pr-1.5 text-[13px] transition-colors ${
            isDropTarget
              ? 'bg-gray-900/5 ring-1 ring-gray-400/40'
              : 'text-gray-700 hover:bg-[var(--surface-sidebar-hover)]'
          }`}
        >
          <button
            type="button"
            onClick={() => onToggleFolderExpand(folder)}
            className="flex h-5 w-4 shrink-0 items-center justify-center text-gray-400 hover:text-gray-700 cursor-pointer"
          >
            {folder.is_expanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>

          {folder.is_expanded ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-gray-400" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0 text-gray-400" />
          )}

          {isRenaming ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void submitRenameFolder(folder.id)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') void submitRenameFolder(folder.id);
                if (e.key === 'Escape') setRenamingFolderId(null);
              }}
              className="min-w-0 flex-1 rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[12.5px] text-gray-900 outline-none ring-1 ring-[var(--border-control)]"
            />
          ) : (
            <button
              type="button"
              onClick={() => onToggleFolderExpand(folder)}
              className="min-w-0 flex-1 truncate text-left font-medium text-gray-700 cursor-pointer"
            >
              {folder.name}
            </button>
          )}

          {!isRenaming && !readOnly && (
            <div
              className={`shrink-0 items-center gap-0.5 ${
                isMenuOpen ? 'flex' : 'hidden group-hover:flex'
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateBoard(folder.id);
                }}
                title={`在此文件夹新建${sectionLabel}`}
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setFolderMenuId(isMenuOpen ? null : folder.id);
                }}
                title="更多操作"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 cursor-pointer"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {isMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-20"
                onClick={(e) => {
                  e.stopPropagation();
                  setFolderMenuId(null);
                }}
              />
              <div className="apple-popover absolute right-1 top-7 z-30 w-44 p-1.5 text-[13px] animate-apple-pop">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFolderMenuId(null);
                    setCreatingFolderParent(folder.id);
                    setNewFolderName('');
                  }}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-gray-400" />
                  新建子文件夹
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFolderMenuId(null);
                    setRenamingFolderId(folder.id);
                    setRenameDraft(folder.name);
                  }}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5 text-gray-400" />
                  重命名
                </button>
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFolderMenuId(null);
                    onRequestDeleteFolder(folder);
                  }}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除文件夹
                </button>
              </div>
            </>
          )}
        </div>

        {creatingFolderParent === folder.id && (
          <div style={{ paddingLeft: `${24 + depth * 14}px` }} className="pr-2 py-1">
            <input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onBlur={() => void submitNewFolder()}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') void submitNewFolder();
                if (e.key === 'Escape') setCreatingFolderParent(undefined);
              }}
              placeholder="子文件夹名称..."
              className="apple-input h-7 px-2 text-[12px]"
            />
          </div>
        )}

        {folder.is_expanded && (
          <div className="mt-0.5 space-y-0.5">
            {childFolders.map((cf) => renderFolderBranch(cf, depth + 1))}
            {childBoards.map((cb) => renderBoardRow(cb, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = foldersByParent.get('__root__') ?? [];
  const rootBoards = boardsByFolder.get('__root__') ?? [];

  return (
    <div className="flex h-full flex-col bg-[var(--surface-inspector)] select-none">
      {/* 顶部极简搜索入口（与右侧 52px 顶栏高度严格齐平） */}
      <div className="flex h-[52px] shrink-0 items-center px-3">
        <button
          type="button"
          onClick={onOpenQuickSwitcher}
          className="flex h-8 w-full items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/70 px-2.5 text-left text-[13px] text-gray-400 transition-colors hover:border-[var(--border-control)] hover:text-gray-700 cursor-pointer"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">搜索灵感...</span>
          <kbd className="font-mono text-[11px] text-gray-400">⌘K</kbd>
        </button>
      </div>

      {/* 主体目录树 */}
      <div
        className={`min-h-0 flex-1 overflow-y-auto px-2 py-1.5 space-y-4 ${
          dragOverTarget === '__root__' ? 'bg-gray-900/[0.03]' : ''
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!readOnly && dragOverTarget !== '__root__') setDragOverTarget('__root__');
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOverTarget(null);
        }}
        onDrop={(e) => void handleDropOnFolder(e, null)}
      >
        {/* 收藏 */}
        {pinnedBoards.length > 0 && (
          <div className="space-y-0.5">
            <div className="px-2 pb-1 text-[11px] font-medium text-gray-400">收藏</div>
            {pinnedBoards.map((board) => renderBoardRow(board, 0, true))}
          </div>
        )}

        {/* 手绘 / 思维 目录 */}
        <div className="group/sec space-y-0.5">
          <div className="relative flex items-center justify-between px-2 pb-1">
            <span className="text-[11px] font-medium text-gray-400">{sectionLabel}</span>
            {!readOnly && (
              <div className="flex items-center gap-0.5 opacity-60 transition-opacity group-hover/sec:opacity-100">
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFolderParent(null);
                    setNewFolderName('');
                  }}
                  title="新建文件夹"
                  className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onCreateBoard(null)}
                  title={`新建${sectionLabel}`}
                  className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {creatingFolderParent === null && (
            <div className="px-1 pb-1">
              <input
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onBlur={() => void submitNewFolder()}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === 'Enter') void submitNewFolder();
                  if (e.key === 'Escape') setCreatingFolderParent(undefined);
                }}
                placeholder="新文件夹名称..."
                className="apple-input h-7 px-2 text-[12px]"
              />
            </div>
          )}

          {rootFolders.map((folder) => renderFolderBranch(folder, 0))}
          {rootBoards.map((board) => renderBoardRow(board, 0))}

          {modeBoards.length === 0 && rootFolders.length === 0 && (
            <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
              <p className="text-[12px] text-gray-400">
                暂无{kind === 'diagram' ? '思维图表' : '手绘白板'}
              </p>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => onCreateBoard(null)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  新建第一张
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default memo(IdeaExplorerPane);
