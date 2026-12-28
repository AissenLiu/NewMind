'use client';

import { memo, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { isImeComposing } from '@/lib/ime';
import type { NoteFolder, NoteRecord } from '@/lib/notes';

type NoteExplorerPaneProps = {
  folders: NoteFolder[];
  notes: NoteRecord[];
  activeNoteId: string | null;
  activeTitleDraft?: string;
  onSelectNote: (id: string) => void;
  onCreateNote: (folderId?: string | null) => void;
  onTogglePinNote: (note: NoteRecord) => void;
  onRequestDeleteNote: (note: NoteRecord) => void;
  onCreateFolder: (name: string, parentId?: string | null) => Promise<void>;
  onRenameFolder: (id: string, name: string) => Promise<void>;
  onToggleFolderExpand: (folder: NoteFolder) => void;
  onDeleteFolder: (folder: NoteFolder) => void;
  onMoveNoteToFolder: (noteId: string, folderId: string | null) => Promise<void>;
  onMoveFolderToParent: (folderId: string, parentId: string | null) => Promise<void>;
  onOpenQuickSwitcher: () => void;
  onImportFiles: (files: FileList) => Promise<void>;
  onExportVault: () => void;
  isImporting: boolean;
};

function NoteExplorerPane({
  folders,
  notes,
  activeNoteId,
  activeTitleDraft,
  onSelectNote,
  onCreateNote,
  onTogglePinNote,
  onRequestDeleteNote,
  onCreateFolder,
  onRenameFolder,
  onToggleFolderExpand,
  onDeleteFolder,
  onMoveNoteToFolder,
  onMoveFolderToParent,
  onOpenQuickSwitcher,
  onImportFiles,
  onExportVault,
  isImporting,
}: NoteExplorerPaneProps) {
  const [creatingFolderParent, setCreatingFolderParent] = useState<string | null | undefined>(
    undefined
  );
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
  const [noteMenuKey, setNoteMenuKey] = useState<string | null>(null);
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);

  const importFilesInputRef = useRef<HTMLInputElement | null>(null);
  const importFolderInputRef = useRef<HTMLInputElement | null>(null);

  const pinnedNotes = useMemo(() => notes.filter((n) => n.is_pinned), [notes]);

  const notesByFolder = useMemo(() => {
    const map = new Map<string, NoteRecord[]>();
    for (const note of notes) {
      const key = note.folder_id ?? '__root__';
      const arr = map.get(key) ?? [];
      arr.push(note);
      map.set(key, arr);
    }
    return map;
  }, [notes]);

  const foldersByParent = useMemo(() => {
    const map = new Map<string, NoteFolder[]>();
    for (const folder of folders) {
      const key = folder.parent_id ?? '__root__';
      const arr = map.get(key) ?? [];
      arr.push(folder);
      map.set(key, arr);
    }
    return map;
  }, [folders]);

  const submitNewFolder = async () => {
    const trimmed = newFolderName.trim();
    const parentId = creatingFolderParent ?? null;
    setCreatingFolderParent(undefined);
    setNewFolderName('');
    if (!trimmed) return;
    await onCreateFolder(trimmed, parentId);
  };

  const submitRenameFolder = async (id: string) => {
    const trimmed = renameDraft.trim();
    setRenamingFolderId(null);
    if (!trimmed) return;
    await onRenameFolder(id, trimmed);
  };

  const isDescendantFolder = (ancestorId: string, candidateId: string | null): boolean => {
    let cursor = candidateId;
    const visited = new Set<string>();
    while (cursor) {
      if (cursor === ancestorId) return true;
      if (visited.has(cursor)) break;
      visited.add(cursor);
      const found = folders.find((f) => f.id === cursor);
      cursor = found?.parent_id ?? null;
    }
    return false;
  };

  const handleDropOnFolder = async (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverTarget(null);
    const noteId = e.dataTransfer.getData('application/x-newmind-note');
    const folderId = e.dataTransfer.getData('application/x-newmind-folder');
    if (noteId) {
      await onMoveNoteToFolder(noteId, targetFolderId);
    } else if (folderId && folderId !== targetFolderId && !isDescendantFolder(folderId, targetFolderId)) {
      await onMoveFolderToParent(folderId, targetFolderId);
    }
  };

  const renderNoteRow = (note: NoteRecord, depth: number, inFavorites = false) => {
    const isActive = note.id === activeNoteId;
    const rowKey = inFavorites ? `fav-${note.id}` : note.id;
    const isMenuOpen = noteMenuKey === rowKey;
    const displayTitle =
      isActive && activeTitleDraft !== undefined
        ? activeTitleDraft.trim() || '无标题'
        : note.title === '未命名笔记' && note.word_count === 0 && !note.content.trim()
          ? '无标题'
          : note.title || '无标题';

    return (
      <div
        key={rowKey}
        draggable={!inFavorites}
        onDragStart={(e) => {
          if (inFavorites) return;
          e.dataTransfer.setData('application/x-newmind-note', note.id);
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
          onClick={() => onSelectNote(note.id)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <FileText
            className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-gray-800 icon-active' : 'text-gray-400/80'}`}
          />
          <span className="min-w-0 flex-1 truncate">{displayTitle}</span>
        </button>

        {!inFavorites && note.is_pinned && !isMenuOpen && (
          <Star className="h-2.5 w-2.5 shrink-0 fill-amber-400 text-amber-400 opacity-80 group-hover:hidden" />
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setNoteMenuKey(isMenuOpen ? null : rowKey);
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

        {isMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-20"
              onClick={(e) => {
                e.stopPropagation();
                setNoteMenuKey(null);
              }}
            />
            <div className="apple-popover absolute right-1 top-7 z-30 w-40 p-1.5 text-[13px] animate-apple-pop">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setNoteMenuKey(null);
                  onTogglePinNote(note);
                }}
                className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 cursor-pointer"
              >
                <Star
                  className={`h-3.5 w-3.5 ${
                    note.is_pinned ? 'fill-amber-400 text-amber-500' : 'text-gray-400'
                  }`}
                />
                {note.is_pinned ? '取消收藏' : '收藏笔记'}
              </button>
              <div className="my-1 border-t border-[var(--border-hairline)]" />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setNoteMenuKey(null);
                  onRequestDeleteNote(note);
                }}
                className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[var(--apple-red)] hover:bg-[var(--apple-red-soft)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除笔记
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  const renderFolderBranch = (folder: NoteFolder, depth: number) => {
    const childFolders = foldersByParent.get(folder.id) ?? [];
    const childNotes = notesByFolder.get(folder.id) ?? [];
    const isDropTarget = dragOverTarget === folder.id;
    const isRenaming = renamingFolderId === folder.id;
    const isMenuOpen = folderMenuId === folder.id;

    return (
      <div key={folder.id}>
        <div
          draggable={!isRenaming}
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-newmind-folder', folder.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (dragOverTarget !== folder.id) setDragOverTarget(folder.id);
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
            className="flex h-5 w-4 shrink-0 items-center justify-center text-gray-400 hover:text-gray-700"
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
              className="min-w-0 flex-1 truncate text-left font-medium text-gray-700"
            >
              {folder.name}
            </button>
          )}

          {!isRenaming && (
            <div
              className={`shrink-0 items-center gap-0.5 ${
                isMenuOpen ? 'flex' : 'hidden group-hover:flex'
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateNote(folder.id);
                }}
                title="在此文件夹新建笔记"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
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
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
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
                    onDeleteFolder(folder);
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
            {childNotes.map((cn) => renderNoteRow(cn, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = foldersByParent.get('__root__') ?? [];
  const rootNotes = notesByFolder.get('__root__') ?? [];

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
          <span className="min-w-0 flex-1 truncate">搜索笔记...</span>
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
          if (dragOverTarget !== '__root__') setDragOverTarget('__root__');
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOverTarget(null);
        }}
        onDrop={(e) => void handleDropOnFolder(e, null)}
      >
        {/* 收藏笔记 */}
        {pinnedNotes.length > 0 && (
          <div className="space-y-0.5">
            <div className="px-2 pb-1 text-[11px] font-medium text-gray-400">收藏</div>
            {pinnedNotes.map((note) => renderNoteRow(note, 0, true))}
          </div>
        )}

        {/* 笔记目录 */}
        <div className="group/sec space-y-0.5">
          <div className="relative flex items-center justify-between px-2 pb-1">
            <span className="text-[11px] font-medium text-gray-400">笔记</span>
            <div className="flex items-center gap-0.5 opacity-60 transition-opacity group-hover/sec:opacity-100">
              <button
                type="button"
                onClick={() => {
                  setCreatingFolderParent(null);
                  setNewFolderName('');
                }}
                title="新建文件夹"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onCreateNote(null)}
                title="新建笔记"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setVaultMenuOpen((prev) => !prev)}
                title="导入 / 导出笔记"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </div>

            {vaultMenuOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setVaultMenuOpen(false)} />
                <div className="apple-popover absolute right-0 top-6 z-30 w-48 p-1.5 text-[12px] animate-apple-pop">
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={() => {
                      setVaultMenuOpen(false);
                      importFilesInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    <Upload className="h-3.5 w-3.5 text-gray-400" />
                    导入笔记文件
                  </button>
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={() => {
                      setVaultMenuOpen(false);
                      importFolderInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-gray-400" />
                    导入文件夹
                  </button>
                  <div className="my-1 border-t border-[var(--border-hairline)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setVaultMenuOpen(false);
                      onExportVault();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    <Download className="h-3.5 w-3.5 text-gray-400" />
                    导出全部笔记
                  </button>
                  <div className="mt-1 border-t border-[var(--border-hairline)] px-2.5 pt-1.5 pb-0.5 text-[11px] tabular-nums text-gray-400">
                    共 {notes.length} 篇笔记 · {folders.length} 个文件夹
                  </div>
                </div>
              </>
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
          {rootNotes.map((note) => renderNoteRow(note, 0))}

          {notes.length === 0 && rootFolders.length === 0 && (
            <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
              <p className="text-[12px] text-gray-400">暂无笔记</p>
              <button
                type="button"
                onClick={() => onCreateNote(null)}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                新建第一篇
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Hidden file inputs for import */}
      <input
        ref={importFilesInputRef}
        type="file"
        multiple
        accept=".md,.markdown,.txt,.zip,image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void onImportFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={importFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void onImportFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
    </div>
  );
}

export default memo(NoteExplorerPane);
