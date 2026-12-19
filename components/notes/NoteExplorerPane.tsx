'use client';

import { useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  MoreHorizontal,
  Network,
  Pencil,
  Pin,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  buildFolderPathMap,
  formatNoteTime,
  getNotePreview,
  type NoteFolder,
  type NoteRecord,
  type NoteTagCount,
} from '@/lib/notes';

export type ExplorerTab = 'files' | 'search' | 'tags';

type NoteExplorerPaneProps = {
  folders: NoteFolder[];
  notes: NoteRecord[];
  tags: NoteTagCount[];
  activeNoteId: string | null;
  activeTab: ExplorerTab;
  selectedTag: string | null;
  onChangeTab: (tab: ExplorerTab) => void;
  onSelectTag: (tag: string | null) => void;
  onSelectNote: (id: string) => void;
  onCreateNote: (folderId?: string | null) => void;
  onCreateFolder: (name: string, parentId?: string | null) => Promise<void>;
  onRenameFolder: (id: string, name: string) => Promise<void>;
  onToggleFolderExpand: (folder: NoteFolder) => void;
  onDeleteFolder: (folder: NoteFolder) => void;
  onMoveNoteToFolder: (noteId: string, folderId: string | null) => Promise<void>;
  onMoveFolderToParent: (folderId: string, parentId: string | null) => Promise<void>;
  onOpenDailyNote: () => void;
  onOpenGraphTab: () => void;
  onOpenQuickSwitcher: () => void;
  onImportFiles: (files: FileList) => Promise<void>;
  onExportVault: () => void;
  isImporting: boolean;
};

type TagTreeNode = {
  name: string;
  fullTag: string;
  directCount: number;
  totalCount: number;
  children: TagTreeNode[];
};

function buildTagTree(tags: NoteTagCount[]): TagTreeNode[] {
  const rootMap = new Map<string, TagTreeNode>();

  const ensureNode = (
    map: Map<string, TagTreeNode>,
    name: string,
    fullTag: string
  ): TagTreeNode => {
    let node = map.get(name);
    if (!node) {
      node = { name, fullTag, directCount: 0, totalCount: 0, children: [] };
      map.set(name, node);
    }
    return node;
  };

  for (const item of tags) {
    const parts = item.tag.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let currentMap = rootMap;
    let builtPath = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      builtPath = builtPath ? `${builtPath}/${part}` : part;
      const node = ensureNode(currentMap, part, builtPath);
      node.totalCount += item.count;
      if (i === parts.length - 1) {
        node.directCount += item.count;
      }
      const childMap = new Map(node.children.map((c) => [c.name, c]));
      if (i < parts.length - 1) {
        const nextPart = parts[i + 1];
        const nextFull = `${builtPath}/${nextPart}`;
        if (!childMap.has(nextPart)) {
          const child: TagTreeNode = {
            name: nextPart,
            fullTag: nextFull,
            directCount: 0,
            totalCount: 0,
            children: [],
          };
          node.children.push(child);
          childMap.set(nextPart, child);
        }
      }
      currentMap = childMap;
    }
  }

  const sortTree = (nodes: TagTreeNode[]): TagTreeNode[] =>
    nodes
      .map((n) => ({ ...n, children: sortTree(n.children) }))
      .sort((a, b) => b.totalCount - a.totalCount || a.name.localeCompare(b.name, 'zh-CN'));

  return sortTree(Array.from(rootMap.values()));
}

export default function NoteExplorerPane({
  folders,
  notes,
  tags,
  activeNoteId,
  activeTab,
  selectedTag,
  onChangeTab,
  onSelectTag,
  onSelectNote,
  onCreateNote,
  onCreateFolder,
  onRenameFolder,
  onToggleFolderExpand,
  onDeleteFolder,
  onMoveNoteToFolder,
  onMoveFolderToParent,
  onOpenDailyNote,
  onOpenGraphTab,
  onOpenQuickSwitcher,
  onImportFiles,
  onExportVault,
  isImporting,
}: NoteExplorerPaneProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [creatingFolderParent, setCreatingFolderParent] = useState<string | null | undefined>(
    undefined
  );
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const importFilesInputRef = useRef<HTMLInputElement | null>(null);
  const importFolderInputRef = useRef<HTMLInputElement | null>(null);

  const folderPaths = useMemo(() => buildFolderPathMap(folders), [folders]);

  const visibleNotes = useMemo(() => {
    if (!selectedTag) return notes;
    return notes.filter((n) =>
      n.tags.some((t) => t === selectedTag || t.startsWith(`${selectedTag}/`))
    );
  }, [notes, selectedTag]);

  const pinnedNotes = useMemo(
    () => visibleNotes.filter((n) => n.is_pinned),
    [visibleNotes]
  );

  const notesByFolder = useMemo(() => {
    const map = new Map<string, NoteRecord[]>();
    for (const note of visibleNotes) {
      const key = note.folder_id ?? '__root__';
      const arr = map.get(key) ?? [];
      arr.push(note);
      map.set(key, arr);
    }
    return map;
  }, [visibleNotes]);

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

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return visibleNotes;
    return visibleNotes.filter((n) => {
      const folderStr = (n.folder_id ? folderPaths.get(n.folder_id)?.join('/') : '') || '';
      return (
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        folderStr.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [folderPaths, searchQuery, visibleNotes]);

  const tagTree = useMemo(() => buildTagTree(tags), [tags]);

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

  const handleDropOnFolder = async (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverTarget(null);
    const noteId = e.dataTransfer.getData('application/x-focusflow-note');
    const folderId = e.dataTransfer.getData('application/x-focusflow-folder');
    if (noteId) {
      await onMoveNoteToFolder(noteId, targetFolderId);
    } else if (folderId && folderId !== targetFolderId) {
      await onMoveFolderToParent(folderId, targetFolderId);
    }
  };

  const renderNoteRow = (note: NoteRecord, depth: number) => {
    const isActive = note.id === activeNoteId;
    return (
      <button
        key={note.id}
        type="button"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-focusflow-note', note.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onClick={() => onSelectNote(note.id)}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        className={`group flex w-full items-center gap-1.5 rounded-lg py-[5px] pr-2 text-left text-[12.5px] transition-colors ${
          isActive
            ? 'bg-[var(--surface-sidebar-active)] font-semibold text-gray-900'
            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
        }`}
      >
        {note.is_daily ? (
          <CalendarDays
            className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-emerald-600' : 'text-emerald-500/80'}`}
          />
        ) : (
          <FileText
            className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-gray-900' : 'text-gray-400'}`}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{note.title}</span>
        {note.is_pinned && (
          <Pin className="h-2.5 w-2.5 shrink-0 fill-orange-500 text-orange-500" />
        )}
      </button>
    );
  };

  const renderFolderBranch = (folder: NoteFolder, depth: number) => {
    const childFolders = foldersByParent.get(folder.id) ?? [];
    const childNotes = notesByFolder.get(folder.id) ?? [];
    const isDropTarget = dragOverTarget === folder.id;
    const isRenaming = renamingFolderId === folder.id;

    return (
      <div key={folder.id}>
        <div
          draggable={!isRenaming}
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-focusflow-folder', folder.id);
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
          className={`group flex items-center gap-1 rounded-lg py-[4px] pr-1.5 text-[12.5px] transition-colors ${
            isDropTarget
              ? 'bg-indigo-500/15 ring-1 ring-indigo-500/40'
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
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500/90" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
          )}

          {isRenaming ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void submitRenameFolder(folder.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitRenameFolder(folder.id);
                if (e.key === 'Escape') setRenamingFolderId(null);
              }}
              className="min-w-0 flex-1 rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[12px] text-gray-900 outline-none ring-1 ring-[var(--border-control)]"
            />
          ) : (
            <button
              type="button"
              onClick={() => onToggleFolderExpand(folder)}
              className="min-w-0 flex-1 truncate text-left font-medium"
            >
              {folder.name}
            </button>
          )}

          {!isRenaming && (
            <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateNote(folder.id);
                }}
                title="在此文件夹新建笔记"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                <FilePlus2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setCreatingFolderParent(folder.id);
                  setNewFolderName('');
                }}
                title="新建子文件夹"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingFolderId(folder.id);
                  setRenameDraft(folder.name);
                }}
                title="重命名文件夹"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteFolder(folder);
                }}
                title="删除文件夹"
                className="flex h-5 w-5 items-center justify-center rounded text-gray-400 hover:bg-red-50 hover:text-red-500"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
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
                if (e.key === 'Enter') void submitNewFolder();
                if (e.key === 'Escape') setCreatingFolderParent(undefined);
              }}
              placeholder="子文件夹名称..."
              className="apple-input h-7 px-2 text-[12px]"
            />
          </div>
        )}

        {folder.is_expanded && (
          <div>
            {childFolders.map((cf) => renderFolderBranch(cf, depth + 1))}
            {childNotes.map((cn) => renderNoteRow(cn, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderTagNode = (node: TagTreeNode, depth: number) => {
    const isActive = selectedTag === node.fullTag;
    return (
      <div key={node.fullTag}>
        <button
          type="button"
          onClick={() => {
            onSelectTag(isActive ? null : node.fullTag);
            onChangeTab('files');
          }}
          style={{ paddingLeft: `${10 + depth * 14}px` }}
          className={`flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2.5 text-left text-[12.5px] transition-colors ${
            isActive
              ? 'bg-[var(--surface-sidebar-active)] font-semibold text-indigo-600 dark:text-indigo-400'
              : 'text-gray-700 hover:bg-[var(--surface-sidebar-hover)]'
          }`}
        >
          <Hash className="h-3.5 w-3.5 shrink-0 text-indigo-500/80" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] tabular-nums text-gray-500">
            {node.totalCount}
          </span>
        </button>
        {node.children.length > 0 && (
          <div>{node.children.map((child) => renderTagNode(child, depth + 1))}</div>
        )}
      </div>
    );
  };

  const rootFolders = foldersByParent.get('__root__') ?? [];
  const rootNotes = notesByFolder.get('__root__') ?? [];

  return (
    <div className="flex h-full flex-col bg-[var(--surface-inspector)] select-none">
      {/* 顶部 Obsidian 工具栏 */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-2.5">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onCreateNote(null)}
            title="新建笔记"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
          >
            <FilePlus2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              onChangeTab('files');
              setCreatingFolderParent(null);
              setNewFolderName('');
            }}
            title="新建文件夹"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
          >
            <FolderPlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onOpenDailyNote}
            title="打开 / 新建今日日记"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-emerald-600"
          >
            <CalendarDays className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onOpenGraphTab}
            title="打开全局关系图谱"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-indigo-600"
          >
            <Network className="h-4 w-4" />
          </button>
        </div>

        <div className="relative flex items-center gap-0.5">
          <button
            type="button"
            onClick={onOpenQuickSwitcher}
            title="快速切换器 (Cmd/Ctrl + O)"
            className="flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11px] text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden xl:inline text-[10px] text-gray-400">⌘O</span>
          </button>

          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            title="导入 / 导出笔记库"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setMenuOpen(false)} />
              <div className="apple-popover absolute right-0 top-8 z-30 w-48 p-1.5 text-[12px] animate-apple-pop">
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => {
                    setMenuOpen(false);
                    importFilesInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                >
                  <Upload className="h-3.5 w-3.5 text-gray-400" />
                  导入 .md / .zip 文件
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => {
                    setMenuOpen(false);
                    importFolderInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-gray-400" />
                  导入 Markdown 文件夹
                </button>
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onExportVault();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-gray-700 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                >
                  <Download className="h-3.5 w-3.5 text-gray-400" />
                  导出整个笔记库 (.zip)
                </button>
              </div>
            </>
          )}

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
            // @ts-expect-error webkitdirectory is supported in Chromium/Safari/WebKit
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
      </div>

      {/* 视图切换：文件 / 搜索 / 标签 */}
      <div className="border-b border-[var(--border-hairline)] px-2.5 py-2">
        <div className="apple-segment grid w-full grid-cols-3 text-[11.5px]">
          {(
            [
              { key: 'files', label: '文件' },
              { key: 'search', label: '搜索' },
              { key: 'tags', label: `标签${tags.length ? ` ${tags.length}` : ''}` },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onChangeTab(item.key)}
              className={`rounded-[8px] py-1 font-medium transition-all ${
                activeTab === item.key
                  ? 'apple-segment-active'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {selectedTag && (
          <div className="mt-2 flex items-center justify-between rounded-lg bg-indigo-500/10 px-2.5 py-1 text-[11.5px] text-indigo-600 dark:text-indigo-400">
            <span className="truncate font-medium">筛选: #{selectedTag}</span>
            <button
              type="button"
              onClick={() => onSelectTag(null)}
              className="ml-1 shrink-0 rounded p-0.5 hover:bg-indigo-500/15"
              title="清除标签筛选"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {/* 主体内容 */}
      <div
        className={`min-h-0 flex-1 overflow-y-auto px-1.5 py-2 ${
          dragOverTarget === '__root__' ? 'bg-indigo-500/5' : ''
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
        {activeTab === 'files' && (
          <div className="space-y-2">
            {/* 置顶笔记区 */}
            {pinnedNotes.length > 0 && (
              <div className="space-y-0.5 pb-1.5 border-b border-[var(--border-hairline)]">
                <div className="px-2.5 pb-1 text-[10.5px] font-medium uppercase tracking-wider text-gray-400">
                  已置顶
                </div>
                {pinnedNotes.map((note) => renderNoteRow(note, 0))}
              </div>
            )}

            {/* 根目录新建文件夹输入框 */}
            {creatingFolderParent === null && (
              <div className="px-1.5 pb-1">
                <input
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onBlur={() => void submitNewFolder()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitNewFolder();
                    if (e.key === 'Escape') setCreatingFolderParent(undefined);
                  }}
                  placeholder="新文件夹名称..."
                  className="apple-input h-7 px-2 text-[12px]"
                />
              </div>
            )}

            {/* 文件夹树与根目录笔记 */}
            <div className="space-y-0.5">
              {rootFolders.map((folder) => renderFolderBranch(folder, 0))}
              {rootNotes.map((note) => renderNoteRow(note, 0))}
            </div>

            {visibleNotes.length === 0 && rootFolders.length === 0 && (
              <div className="flex flex-col items-center gap-2.5 px-4 py-10 text-center">
                <FileText className="h-6 w-6 text-gray-300" />
                <p className="text-[12px] text-gray-400">
                  {selectedTag ? `标签 #${selectedTag} 下暂无笔记` : '笔记库还是空的'}
                </p>
                <button
                  type="button"
                  onClick={() => onCreateNote(null)}
                  className="apple-btn-secondary px-3 py-1.5 text-[12px]"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  新建第一篇笔记
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'search' && (
          <div className="space-y-2 px-1">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="全文搜索标题、内容、标签..."
                className="apple-input h-8 pl-8 pr-3 text-[12px]"
              />
            </div>

            <div className="px-1 text-[11px] text-gray-400 tabular-nums">
              {searchQuery.trim()
                ? `找到 ${searchResults.length} 篇匹配笔记`
                : `共 ${searchResults.length} 篇笔记`}
            </div>

            <div className="space-y-1">
              {searchResults.map((note) => {
                const isActive = note.id === activeNoteId;
                const folderPath = note.folder_id ? folderPaths.get(note.folder_id)?.join('/') : '';
                return (
                  <button
                    key={note.id}
                    type="button"
                    onClick={() => onSelectNote(note.id)}
                    className={`flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      isActive
                        ? 'bg-[var(--surface-sidebar-active)]'
                        : 'hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-gray-900">
                        {note.title}
                      </span>
                      <span className="shrink-0 text-[10.5px] tabular-nums text-gray-400">
                        {formatNoteTime(note.updated_at)}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-[11px] leading-4 text-gray-500">
                      {getNotePreview(note.content)}
                    </p>
                    {folderPath && (
                      <span className="text-[10px] text-gray-400">📁 {folderPath}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'tags' && (
          <div className="space-y-0.5 px-0.5">
            {tagTree.length === 0 ? (
              <div className="px-4 py-10 text-center text-[12px] text-gray-400">
                在笔记正文输入 <code className="rounded bg-[var(--surface-subtle)] px-1">#标签</code>{' '}
                或 <code className="rounded bg-[var(--surface-subtle)] px-1">#工作/周报</code>{' '}
                即可自动归类
              </div>
            ) : (
              tagTree.map((node) => renderTagNode(node, 0))
            )}
          </div>
        )}
      </div>

      {/* 底部库统计 */}
      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[var(--border-hairline)] px-3 text-[11px] text-gray-400 tabular-nums">
        <span>{notes.length} 篇笔记</span>
        <span>{folders.length} 个目录</span>
      </div>
    </div>
  );
}
