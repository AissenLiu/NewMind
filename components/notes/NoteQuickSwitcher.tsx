'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, FileText, Folder, Plus, Search, Sparkles } from 'lucide-react';
import {
  buildFolderPathMap,
  formatNoteTime,
  getNotePreview,
  type NoteFolder,
  type NoteRecord,
} from '@/lib/notes';

type NoteQuickSwitcherProps = {
  open: boolean;
  notes: NoteRecord[];
  folders: NoteFolder[];
  onClose: () => void;
  onSelectNote: (id: string) => void;
  onCreateNote: (title: string) => void;
};

export default function NoteQuickSwitcher(props: NoteQuickSwitcherProps) {
  if (!props.open) return null;
  return <NoteQuickSwitcherDialog {...props} />;
}

function NoteQuickSwitcherDialog({
  notes,
  folders,
  onClose,
  onSelectNote,
  onCreateNote,
}: NoteQuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const folderPaths = useMemo(() => buildFolderPathMap(folders), [folders]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return notes.slice(0, 14);
    const scored = notes
      .map((note) => {
        const titleLower = note.title.toLowerCase();
        const folderPath = (note.folder_id ? folderPaths.get(note.folder_id)?.join('/') : '') || '';
        const folderLower = folderPath.toLowerCase();
        const tagsStr = note.tags.join(' ').toLowerCase();
        let score = 0;
        if (titleLower === q) score += 100;
        else if (titleLower.startsWith(q)) score += 60;
        else if (titleLower.includes(q)) score += 40;
        if (tagsStr.includes(q)) score += 25;
        if (folderLower.includes(q)) score += 15;
        if (note.content.toLowerCase().includes(q)) score += 10;
        return { note, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || (a.note.updated_at < b.note.updated_at ? 1 : -1));

    return scored.slice(0, 14).map((s) => s.note);
  }, [folderPaths, notes, query]);

  const trimmed = query.trim();
  const hasExactMatch = useMemo(
    () => Boolean(trimmed) && notes.some((n) => n.title.toLowerCase() === trimmed.toLowerCase()),
    [notes, trimmed]
  );

  const totalOptions = matches.length + (trimmed && !hasExactMatch ? 1 : 0);

  useEffect(() => {
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  const triggerSelection = (idx: number) => {
    if (idx < matches.length) {
      onSelectNote(matches[idx].id);
      onClose();
    } else if (trimmed && !hasExactMatch) {
      onCreateNote(trimmed);
      onClose();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (totalOptions > 0) setActiveIndex((prev) => (prev + 1) % totalOptions);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (totalOptions > 0) setActiveIndex((prev) => (prev - 1 + totalOptions) % totalOptions);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (totalOptions > 0) triggerSelection(activeIndex);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[12vh] backdrop-blur-[2px] animate-apple-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="apple-sheet w-full max-w-[560px] mx-4 overflow-hidden animate-apple-sheet"
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-gray-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="快速打开或新建笔记（按标题、标签、目录搜索）..."
            className="min-w-0 flex-1 bg-transparent text-[14px] text-gray-900 outline-none placeholder:text-gray-400"
          />
          <kbd className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-1.5">
          {matches.length === 0 && !trimmed && (
            <div className="px-4 py-8 text-center text-[12.5px] text-gray-400">
              还没有笔记，直接输入标题后按 Enter 新建
            </div>
          )}

          {matches.map((note, idx) => {
            const pathStr = note.folder_id ? folderPaths.get(note.folder_id)?.join(' / ') : '';
            const active = idx === activeIndex;
            return (
              <button
                key={note.id}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => triggerSelection(idx)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                  active ? 'bg-[var(--surface-sidebar-active)]' : 'hover:bg-[var(--surface-hover)]'
                }`}
              >
                {note.is_daily ? (
                  <CalendarDays className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <FileText className="h-4 w-4 shrink-0 text-gray-400" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-medium text-gray-900">
                      {note.title}
                    </span>
                    {pathStr && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-gray-500">
                        <Folder className="h-2.5 w-2.5" />
                        {pathStr}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[11.5px] text-gray-400">
                    {getNotePreview(note.content)}
                  </div>
                </div>
                <span className="shrink-0 text-[11px] tabular-nums text-gray-400">
                  {formatNoteTime(note.updated_at)}
                </span>
              </button>
            );
          })}

          {trimmed && !hasExactMatch && (
            <button
              type="button"
              onMouseEnter={() => setActiveIndex(matches.length)}
              onClick={() => triggerSelection(matches.length)}
              className={`mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors ${
                activeIndex === matches.length
                  ? 'bg-[var(--surface-sidebar-active)]'
                  : 'hover:bg-[var(--surface-hover)]'
              }`}
            >
              <Plus className="h-4 w-4 shrink-0 text-indigo-500" />
              <span className="text-[13px] font-medium text-gray-900">
                新建笔记「{trimmed}」
              </span>
              <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-gray-400">
                <Sparkles className="h-3 w-3" />
                Enter
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-1.5 text-[11px] text-gray-400">
          <span>↑↓ 导航 · Enter 打开或新建</span>
          <span>共 {notes.length} 篇笔记</span>
        </div>
      </div>
    </div>
  );
}
