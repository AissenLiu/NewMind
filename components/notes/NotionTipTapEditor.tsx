'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import Highlight from '@tiptap/extension-highlight';
import {
  Bold,
  CheckSquare,
  ChevronDown,
  Code,
  Code2,
  Columns3,
  ExternalLink,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Pencil,
  Pilcrow,
  Quote,
  Rows3,
  Strikethrough,
  Table2,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  joinFrontmatter,
  markdownToTipTapHtml,
  splitFrontmatter,
  tiptapJsonToMarkdown,
} from '@/lib/noteMarkdown';
import { extractOutline } from '@/lib/notes';
import { isImeComposing } from '@/lib/ime';
import { registerOverlayEscape } from '@/lib/overlay-stack';
import { NotionCodeBlock, NotionImage } from '@/components/notes/TipTapNodeViews';

type NotionTipTapEditorProps = {
  noteId: string;
  value: string;
  onChange: (next: string) => void;
  onUploadImage: (file: File) => Promise<string | null>;
  onTypingActivity?: () => void;
  onArrowUpFromStart?: () => void;
  enterFromTitleRequest?: number;
  focusStartRequest?: number;
  focusEndRequest?: number;
  jumpToLine?: { line: number; token: number } | null;
  flushRef?: React.MutableRefObject<(() => string | null) | null>;
};

type SlashPosition = {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
};

type SlashState = {
  query: string;
  from: number;
  to: number;
  pos: SlashPosition;
};

type BubbleState = {
  left: number;
  top?: number;
  bottom?: number;
  text: string;
};

type LinkPopoverState = {
  left: number;
  top?: number;
  bottom?: number;
  href: string;
};

type TableBarState = {
  left: number;
  top: number;
};

type LightboxState = {
  src: string;
  alt: string;
};

type SlashGroup = '常用' | '列表' | '插入';

type SlashItem = {
  id: string;
  group: SlashGroup;
  label: string;
  shortcut?: string;
  keywords: string[];
  icon: React.ComponentType<{ className?: string }>;
  run: (editor: Editor) => void;
};

type TurnIntoItem = {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  isActive: (ed: Editor) => boolean;
  run: (ed: Editor) => void;
};

function looksLikeMarkdown(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    /^#{1,6}\s+\S/m.test(trimmed) ||
    /^[-*+]\s+\[[ xX]\]\s/m.test(trimmed) ||
    /^[-*+]\s+\S/m.test(trimmed) ||
    /^\d+\.\s+\S/m.test(trimmed) ||
    /^>\s+\S/m.test(trimmed) ||
    /^```/m.test(trimmed) ||
    /^\|.+\|\r?\n\|[\s:|-]+\|/m.test(trimmed) ||
    /\*\*[^*\n]+\*\*/.test(trimmed) ||
    /==[^=\n]+==/.test(trimmed) ||
    /\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(trimmed)
  );
}

function computePopoverPosition(
  coords: { left: number; top: number; bottom: number },
  width: number,
  preferredMaxHeight: number
): SlashPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const margin = 12;
  const gap = 8;

  const left = Math.max(margin, Math.min(coords.left, vw - width - margin));
  const spaceBelow = vh - coords.bottom - gap - margin;
  const spaceAbove = coords.top - gap - margin;

  const placeAbove = spaceBelow < Math.min(preferredMaxHeight, 260) && spaceAbove > spaceBelow;

  if (placeAbove) {
    return {
      left,
      bottom: Math.max(margin, vh - coords.top + gap),
      maxHeight: Math.max(150, Math.min(preferredMaxHeight, spaceAbove)),
    };
  }

  return {
    left,
    top: Math.max(margin, coords.bottom + gap),
    maxHeight: Math.max(150, Math.min(preferredMaxHeight, spaceBelow)),
  };
}

function computeBubblePosition(
  startCoords: { left: number; top: number; bottom: number },
  endCoords: { right: number; top: number; bottom: number }
): { left: number; top?: number; bottom?: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const midX = (startCoords.left + endCoords.right) / 2;
  const left = Math.max(190, Math.min(midX, vw - 190));
  const topY = Math.min(startCoords.top, endCoords.top);
  const bottomY = Math.max(startCoords.bottom, endCoords.bottom);

  if (topY > 68) {
    return { left, bottom: vh - topY + 8 };
  }
  return { left, top: Math.min(vh - 48, bottomY + 8) };
}

function computeTableBarPosition(ed: Editor): TableBarState | null {
  if (!ed.isActive('table')) return null;
  try {
    const domAt = ed.view.domAtPos(ed.state.selection.from);
    const node = domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
    const tableEl = node?.closest('table');
    if (!tableEl) return null;
    const rect = tableEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.bottom < 56 || rect.top > vh - 20) return null;
    const left = Math.max(12, Math.min(rect.left, vw - 290));
    const top = Math.max(58, rect.top - 38);
    return { left, top };
  } catch {
    return null;
  }
}

export default function NotionTipTapEditor({
  noteId,
  value,
  onChange,
  onUploadImage,
  onTypingActivity,
  onArrowUpFromStart,
  enterFromTitleRequest = 0,
  focusStartRequest = 0,
  focusEndRequest = 0,
  jumpToLine,
  flushRef,
}: NotionTipTapEditorProps) {
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const menuListRef = useRef<HTMLDivElement | null>(null);
  const frontmatterRef = useRef<string>('');
  const lastEmittedRef = useRef<string>(value);
  const isApplyingExternalRef = useRef<boolean>(false);
  const pendingEmitTimerRef = useRef<number | null>(null);
  const hasPendingEmitRef = useRef<boolean>(false);

  const onChangeRef = useRef(onChange);
  const onUploadImageRef = useRef(onUploadImage);
  const onTypingActivityRef = useRef(onTypingActivity);
  const onArrowUpFromStartRef = useRef(onArrowUpFromStart);

  const [slash, setSlash] = useState<SlashState | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [bubble, setBubble] = useState<BubbleState | null>(null);
  const [turnIntoOpen, setTurnIntoOpen] = useState(false);
  const [linkInputOpen, setLinkInputOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');
  const [linkPopover, setLinkPopover] = useState<LinkPopoverState | null>(null);
  const [tableBar, setTableBar] = useState<TableBarState | null>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [, setToolbarTick] = useState(0);

  const slashRef = useRef<SlashState | null>(null);
  const slashIndexRef = useRef<number>(0);
  const valueRef = useRef(value);
  const lastEnterTitleReqRef = useRef<number>(enterFromTitleRequest ?? 0);
  const lastFocusStartReqRef = useRef<number>(focusStartRequest ?? 0);
  const lastFocusEndReqRef = useRef<number>(focusEndRequest ?? 0);
  const lastJumpTokenRef = useRef<number>(jumpToLine?.token ?? 0);

  const flushPendingMarkdown = useCallback((ed?: Editor | null): string | null => {
    if (pendingEmitTimerRef.current !== null) {
      window.clearTimeout(pendingEmitTimerRef.current);
      pendingEmitTimerRef.current = null;
    }
    if (!hasPendingEmitRef.current) return null;
    hasPendingEmitRef.current = false;
    const activeEditor = ed ?? editorRef.current;
    if (!activeEditor || activeEditor.isDestroyed) return null;
    const bodyMd = tiptapJsonToMarkdown(activeEditor.getJSON());
    const fullMd = joinFrontmatter(frontmatterRef.current, bodyMd);
    lastEmittedRef.current = fullMd;
    onChangeRef.current(fullMd);
    return fullMd;
  }, []);

  useEffect(() => {
    if (flushRef) {
      flushRef.current = () => flushPendingMarkdown();
    }
    return () => {
      flushPendingMarkdown();
      if (flushRef) {
        flushRef.current = null;
      }
    };
  }, [flushRef, flushPendingMarkdown]);

  useEffect(() => {
    valueRef.current = value;
    onChangeRef.current = onChange;
    onUploadImageRef.current = onUploadImage;
    onTypingActivityRef.current = onTypingActivity;
    onArrowUpFromStartRef.current = onArrowUpFromStart;
  });

  useEffect(() => {
    slashRef.current = slash;
  }, [slash]);

  useEffect(() => {
    slashIndexRef.current = slashIndex;
    const activeEl = menuListRef.current?.querySelector<HTMLElement>(
      `[data-menu-idx="${slashIndex}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [slashIndex]);

  // Close image Lightbox on ESC (via global overlay stack)
  useEffect(() => {
    if (!lightbox) return;
    return registerOverlayEscape(() => {
      setLightbox(null);
    });
  }, [lightbox]);

  const turnIntoItems = useMemo<TurnIntoItem[]>(
    () => [
      {
        id: 'paragraph',
        label: '正文',
        icon: Pilcrow,
        isActive: (ed) =>
          ed.isActive('paragraph') &&
          !ed.isActive('bulletList') &&
          !ed.isActive('orderedList') &&
          !ed.isActive('taskList') &&
          !ed.isActive('blockquote'),
        run: (ed) => ed.chain().focus().setParagraph().run(),
      },
      {
        id: 'h1',
        label: '一级标题',
        icon: Heading1,
        isActive: (ed) => ed.isActive('heading', { level: 1 }),
        run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
      },
      {
        id: 'h2',
        label: '二级标题',
        icon: Heading2,
        isActive: (ed) => ed.isActive('heading', { level: 2 }),
        run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
      },
      {
        id: 'h3',
        label: '三级标题',
        icon: Heading3,
        isActive: (ed) => ed.isActive('heading', { level: 3 }),
        run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
      },
      {
        id: 'todo',
        label: '待办清单',
        icon: CheckSquare,
        isActive: (ed) => ed.isActive('taskList'),
        run: (ed) => ed.chain().focus().toggleTaskList().run(),
      },
      {
        id: 'bullet',
        label: '无序列表',
        icon: List,
        isActive: (ed) => ed.isActive('bulletList'),
        run: (ed) => ed.chain().focus().toggleBulletList().run(),
      },
      {
        id: 'ordered',
        label: '有序列表',
        icon: ListOrdered,
        isActive: (ed) => ed.isActive('orderedList'),
        run: (ed) => ed.chain().focus().toggleOrderedList().run(),
      },
      {
        id: 'quote',
        label: '引用',
        icon: Quote,
        isActive: (ed) => ed.isActive('blockquote'),
        run: (ed) => ed.chain().focus().toggleBlockquote().run(),
      },
      {
        id: 'code',
        label: '代码块',
        icon: Code2,
        isActive: (ed) => ed.isActive('codeBlock'),
        run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
      },
    ],
    []
  );

  const slashItems = useMemo<SlashItem[]>(
    () => [
      {
        id: 'text',
        group: '常用',
        label: '正文',
        keywords: ['text', 'p', 'paragraph', 'zhengwen', '正文', '段落'],
        icon: Pilcrow,
        run: (ed) => ed.chain().focus().setParagraph().run(),
      },
      {
        id: 'h1',
        group: '常用',
        label: '一级标题',
        shortcut: '#',
        keywords: ['h1', 'heading1', 'biaoti', '标题', '1'],
        icon: Heading1,
        run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
      },
      {
        id: 'h2',
        group: '常用',
        label: '二级标题',
        shortcut: '##',
        keywords: ['h2', 'heading2', 'biaoti', '标题', '2'],
        icon: Heading2,
        run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
      },
      {
        id: 'h3',
        group: '常用',
        label: '三级标题',
        shortcut: '###',
        keywords: ['h3', 'heading3', 'biaoti', '标题', '3'],
        icon: Heading3,
        run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
      },
      {
        id: 'quote',
        group: '常用',
        label: '引用',
        shortcut: '>',
        keywords: ['quote', 'blockquote', 'yinyong', '引用'],
        icon: Quote,
        run: (ed) => ed.chain().focus().toggleBlockquote().run(),
      },
      {
        id: 'hr',
        group: '常用',
        label: '分割线',
        shortcut: '---',
        keywords: ['hr', 'divider', 'line', 'fengexian', '分割线'],
        icon: Minus,
        run: (ed) => ed.chain().focus().setHorizontalRule().run(),
      },
      {
        id: 'todo',
        group: '列表',
        label: '待办清单',
        shortcut: '[]',
        keywords: ['todo', 'task', 'check', 'checkbox', 'daiban', '待办', '任务'],
        icon: CheckSquare,
        run: (ed) => ed.chain().focus().toggleTaskList().run(),
      },
      {
        id: 'bullet',
        group: '列表',
        label: '无序列表',
        shortcut: '-',
        keywords: ['ul', 'bullet', 'list', 'liebiao', '无序', '列表'],
        icon: List,
        run: (ed) => ed.chain().focus().toggleBulletList().run(),
      },
      {
        id: 'ordered',
        group: '列表',
        label: '有序列表',
        shortcut: '1.',
        keywords: ['ol', 'ordered', 'number', 'liebiao', '有序', '列表'],
        icon: ListOrdered,
        run: (ed) => ed.chain().focus().toggleOrderedList().run(),
      },
      {
        id: 'image',
        group: '插入',
        label: '图片',
        keywords: ['image', 'img', 'pic', 'photo', 'tupian', '图片'],
        icon: ImagePlus,
        run: () => {
          imageInputRef.current?.click();
        },
      },
      {
        id: 'table',
        group: '插入',
        label: '表格',
        keywords: ['table', 'grid', 'biaoge', '表格'],
        icon: Table2,
        run: (ed) =>
          ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      {
        id: 'code',
        group: '插入',
        label: '代码块',
        shortcut: '```',
        keywords: ['code', 'codeblock', 'daima', '代码'],
        icon: Code2,
        run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
      },
    ],
    []
  );

  const filteredSlashItems = useMemo(() => {
    if (!slash) return [];
    const q = slash.query.trim().toLowerCase();
    if (!q) return slashItems;
    return slashItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.includes(q))
    );
  }, [slash, slashItems]);

  const groupedSlashItems = useMemo(() => {
    const groups: Array<{ group: SlashGroup; items: Array<{ item: SlashItem; flatIdx: number }> }> = [];
    const groupMap = new Map<SlashGroup, Array<{ item: SlashItem; flatIdx: number }>>();
    filteredSlashItems.forEach((item, flatIdx) => {
      let arr = groupMap.get(item.group);
      if (!arr) {
        arr = [];
        groupMap.set(item.group, arr);
        groups.push({ group: item.group, items: arr });
      }
      arr.push({ item, flatIdx });
    });
    return groups;
  }, [filteredSlashItems]);

  const executeSlashItemRef = useRef<(editor: Editor, idx: number) => void>(() => {});
  const slashCountRef = useRef<number>(0);

  const detectFloatingMenus = useCallback((ed: Editor) => {
    setTableBar(computeTableBarPosition(ed));
    setToolbarTick((t) => (t + 1) % 10000);

    const { state, view } = ed;
    const { from, to, empty } = state.selection;

    // 1. Floating selection toolbar
    if (!empty && !ed.isActive('codeBlock')) {
      const text = state.doc.textBetween(from, to, ' ').trim();
      if (text.length > 0) {
        try {
          const startCoords = view.coordsAtPos(from);
          const endCoords = view.coordsAtPos(to);
          const pos = computeBubblePosition(startCoords, endCoords);
          setBubble({ ...pos, text });
        } catch {
          setBubble(null);
        }
        setSlash(null);
        setLinkPopover(null);
        return;
      }
    }

    setBubble(null);
    setTurnIntoOpen(false);
    setLinkInputOpen(false);

    // 2. Link popover when cursor rests inside a link (empty selection)
    if (empty && ed.isActive('link')) {
      const href = ed.getAttributes('link')?.href;
      if (typeof href === 'string' && href) {
        try {
          const coords = view.coordsAtPos(from);
          const pos = computePopoverPosition(coords, 280, 56);
          setLinkPopover({
            left: pos.left,
            top: pos.top,
            bottom: pos.bottom,
            href,
          });
          setSlash(null);
          return;
        } catch {
          setLinkPopover(null);
        }
      }
    } else {
      setLinkPopover(null);
    }

    // 3. Slash command menu
    if (ed.isActive('codeBlock')) {
      setSlash(null);
      return;
    }

    const $from = state.selection.$from;
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
    const blockStart = $from.start();

    const slashMatch = textBefore.match(/(?:^|\s)\/([^\s/]*)$/);
    if (slashMatch) {
      const query = slashMatch[1];
      const slashOffset = slashMatch[0].startsWith('/') ? 0 : 1;
      const matchStart = blockStart + (textBefore.length - slashMatch[0].length) + slashOffset;
      try {
        const coords = view.coordsAtPos(from);
        const pos = computePopoverPosition(coords, 276, 480);
        setSlash({ query, from: matchStart, to: from, pos });
        setSlashIndex(0);
        return;
      } catch {}
    }

    setSlash(null);
  }, []);

  const handleUploadImageFiles = useCallback(async (ed: Editor, files: FileList | File[]) => {
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return false;

    for (const file of imageFiles) {
      const url = await onUploadImageRef.current(file);
      if (url) {
        const alt = file.name.replace(/\.[^.]+$/, '') || '笔记图片';
        ed.chain().focus().setImage({ src: url, alt }).run();
      }
    }
    return true;
  }, []);

  const initialParts = useMemo(() => splitFrontmatter(value), [noteId]); // eslint-disable-line react-hooks/exhaustive-deps

  const editor = useEditor({
    immediatelyRender: false,
    editable: true,
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            rel: 'noopener noreferrer',
            target: '_blank',
          },
        },
      }),
      NotionCodeBlock,
      Placeholder.configure({
        placeholder: '输入正文，或键入 / 插入内容...',
      }),
      Highlight.configure({ multicolor: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      NotionImage.configure({
        inline: false,
        allowBase64: true,
        onPreviewImage: (src, alt) => setLightbox({ src, alt }),
      }),
    ],
    content: markdownToTipTapHtml(initialParts.body),
    editorProps: {
      attributes: {
        class: 'nm-tiptap-prose outline-none min-h-[55vh]',
      },
      handleClick: (_view, _pos, event) => {
        if (event.metaKey || event.ctrlKey) {
          const target = event.target instanceof HTMLElement ? event.target : null;
          const anchor = target?.closest('a[href]');
          const href = anchor?.getAttribute('href');
          if (href) {
            event.preventDefault();
            window.open(href, '_blank', 'noopener,noreferrer');
            return true;
          }
        }
        return false;
      },
      handleKeyDown: (view, event) => {
        // Never intercept while IME is composing Chinese / CJK characters
        if (event.isComposing || event.keyCode === 229) return false;

        // Slash menu keyboard navigation
        const activeSlash = slashRef.current;
        if (activeSlash) {
          const count = slashCountRef.current;
          if (event.key === 'Escape') {
            event.preventDefault();
            setSlash(null);
            return true;
          }
          if (count > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSlashIndex((prev) => (prev + 1) % count);
              return true;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSlashIndex((prev) => (prev - 1 + count) % count);
              return true;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              const currentEditor = editorRef.current;
              if (currentEditor) {
                executeSlashItemRef.current(currentEditor, slashIndexRef.current);
              }
              return true;
            }
          }
        }

        const currentEditor = editorRef.current;

        // Seamless ArrowUp from the very start of the body back into Title
        if (event.key === 'ArrowUp' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
          const { selection } = view.state;
          if (selection.empty) {
            const $from = selection.$from;
            const atVeryStart =
              $from.parentOffset === 0 &&
              ($from.pos <= 2 || ($from.depth >= 1 && $from.index(0) === 0 && $from.before(1) === 0));
            if (atVeryStart && onArrowUpFromStartRef.current) {
              event.preventDefault();
              onArrowUpFromStartRef.current();
              return true;
            }
          }
        }

        // Reliable Tab / Shift+Tab indentation inside bullet, ordered, and task lists
        if (event.key === 'Tab' && currentEditor && !currentEditor.isActive('codeBlock')) {
          if (currentEditor.isActive('taskItem')) {
            event.preventDefault();
            if (event.shiftKey) {
              currentEditor.chain().focus().liftListItem('taskItem').run();
            } else {
              currentEditor.chain().focus().sinkListItem('taskItem').run();
            }
            return true;
          }
          if (currentEditor.isActive('listItem')) {
            event.preventDefault();
            if (event.shiftKey) {
              currentEditor.chain().focus().liftListItem('listItem').run();
            } else {
              currentEditor.chain().focus().sinkListItem('listItem').run();
            }
            return true;
          }
        }

        return false;
      },
      handlePaste: (_view, event) => {
        const currentEditor = editorRef.current;
        if (!currentEditor) return false;

        // 1. Image files pasted from clipboard
        const files = event.clipboardData?.files;
        if (
          files &&
          files.length > 0 &&
          Array.from(files).some((f) => f.type.startsWith('image/'))
        ) {
          event.preventDefault();
          void handleUploadImageFiles(currentEditor, files);
          return true;
        }

        // 2. Smart Markdown paste (when pasting plain text outside code blocks)
        if (!currentEditor.isActive('codeBlock')) {
          const htmlData = event.clipboardData?.getData('text/html');
          const plainData = event.clipboardData?.getData('text/plain');
          if (!htmlData && plainData && looksLikeMarkdown(plainData)) {
            const renderedHtml = markdownToTipTapHtml(plainData);
            if (renderedHtml) {
              event.preventDefault();
              currentEditor.chain().focus().insertContent(renderedHtml).run();
              return true;
            }
          }
        }

        return false;
      },
      handleDrop: (_view, event) => {
        const files = event.dataTransfer?.files;
        const currentEditor = editorRef.current;
        if (
          currentEditor &&
          files &&
          files.length > 0 &&
          Array.from(files).some((f) => f.type.startsWith('image/'))
        ) {
          event.preventDefault();
          void handleUploadImageFiles(currentEditor, files);
          return true;
        }
        return false;
      },
    },
    onCreate: ({ editor: ed }) => {
      editorRef.current = ed;
    },
    onDestroy: () => {
      editorRef.current = null;
    },
    onUpdate: ({ editor: ed }) => {
      if (isApplyingExternalRef.current) return;
      onTypingActivityRef.current?.();
      detectFloatingMenus(ed);
      hasPendingEmitRef.current = true;
      if (pendingEmitTimerRef.current !== null) {
        window.clearTimeout(pendingEmitTimerRef.current);
      }
      pendingEmitTimerRef.current = window.setTimeout(() => {
        flushPendingMarkdown(ed);
      }, 300);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      detectFloatingMenus(ed);
    },
    onBlur: ({ editor: ed }) => {
      flushPendingMarkdown(ed);
      setTimeout(() => {
        if (!document.activeElement?.closest('[data-nm-floating-ui="1"]')) {
          setSlash(null);
          setBubble(null);
          setTurnIntoOpen(false);
          setLinkInputOpen(false);
          setLinkPopover(null);
        }
      }, 140);
    },
  });

  // Reposition all floating UIs smoothly when outer canvas scrolls or window resizes
  useEffect(() => {
    if (!slash && !bubble && !tableBar && !linkPopover) return;
    let rafId: number | null = null;

    const updatePositions = () => {
      rafId = null;
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return;

      setTableBar(computeTableBarPosition(ed));

      if (slashRef.current) {
        const cur = slashRef.current;
        try {
          const coords = ed.view.coordsAtPos(cur.to);
          const nextPos = computePopoverPosition(coords, 276, 480);
          setSlash((prev) => (prev ? { ...prev, pos: nextPos } : null));
        } catch {
          setSlash(null);
        }
      }

      if (bubble) {
        try {
          const { from, to, empty } = ed.state.selection;
          if (empty) {
            setBubble(null);
          } else {
            const startCoords = ed.view.coordsAtPos(from);
            const endCoords = ed.view.coordsAtPos(to);
            const nextPos = computeBubblePosition(startCoords, endCoords);
            setBubble((prev) => (prev ? { ...prev, ...nextPos } : null));
          }
        } catch {
          setBubble(null);
        }
      }

      if (linkPopover) {
        try {
          const { from, empty } = ed.state.selection;
          if (!empty || !ed.isActive('link')) {
            setLinkPopover(null);
          } else {
            const coords = ed.view.coordsAtPos(from);
            const pos = computePopoverPosition(coords, 280, 56);
            setLinkPopover((prev) =>
              prev ? { ...prev, left: pos.left, top: pos.top, bottom: pos.bottom } : null
            );
          }
        } catch {
          setLinkPopover(null);
        }
      }
    };

    const scheduleUpdate = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updatePositions);
      }
    };

    window.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', scheduleUpdate, { capture: true });
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, [Boolean(slash), Boolean(bubble), Boolean(tableBar), Boolean(linkPopover)]); // eslint-disable-line react-hooks/exhaustive-deps

  const executeSlashItem = useCallback(
    (ed: Editor, idx: number) => {
      const current = slashRef.current;
      if (!current) return;
      const item = filteredSlashItems[idx];
      if (!item) return;
      ed.chain().focus().deleteRange({ from: current.from, to: current.to }).run();
      item.run(ed);
      setSlash(null);
    },
    [filteredSlashItems]
  );

  useEffect(() => {
    executeSlashItemRef.current = executeSlashItem;
    slashCountRef.current = filteredSlashItems.length;
  }, [executeSlashItem, filteredSlashItems.length]);

  // Pressing Enter in Title: focus empty first line or insert a new blank line at top
  useEffect(() => {
    if (!enterFromTitleRequest || !editor) return;
    if (enterFromTitleRequest === lastEnterTitleReqRef.current) return;
    lastEnterTitleReqRef.current = enterFromTitleRequest;

    const firstChild = editor.state.doc.firstChild;
    const isFirstEmptyParagraph =
      firstChild?.type.name === 'paragraph' && firstChild.content.size === 0;

    if (isFirstEmptyParagraph) {
      editor.commands.focus('start');
    } else {
      editor.chain().insertContentAt(0, { type: 'paragraph' }).focus('start').run();
    }
  }, [editor, enterFromTitleRequest]);

  // Pressing ArrowDown in Title: move focus cleanly to start of body without adding a line
  useEffect(() => {
    if (!focusStartRequest || !editor) return;
    if (focusStartRequest === lastFocusStartReqRef.current) return;
    lastFocusStartReqRef.current = focusStartRequest;
    editor.commands.focus('start');
  }, [editor, focusStartRequest]);

  // Clicking empty area below editor: focus end of document
  useEffect(() => {
    if (!focusEndRequest || !editor) return;
    if (focusEndRequest === lastFocusEndReqRef.current) return;
    lastFocusEndReqRef.current = focusEndRequest;
    editor.commands.focus('end');
  }, [editor, focusEndRequest]);

  // Load new note content when noteId changes
  useEffect(() => {
    if (pendingEmitTimerRef.current !== null) {
      window.clearTimeout(pendingEmitTimerRef.current);
      pendingEmitTimerRef.current = null;
    }
    hasPendingEmitRef.current = false;

    lastEnterTitleReqRef.current = enterFromTitleRequest ?? 0;
    lastFocusStartReqRef.current = focusStartRequest ?? 0;
    lastFocusEndReqRef.current = focusEndRequest ?? 0;
    lastJumpTokenRef.current = jumpToLine?.token ?? 0;

    const { frontmatter, body } = splitFrontmatter(value);
    frontmatterRef.current = frontmatter;
    lastEmittedRef.current = value;
    if (!editor) return;

    isApplyingExternalRef.current = true;
    editor.commands.setContent(markdownToTipTapHtml(body), { emitUpdate: false });
    isApplyingExternalRef.current = false;
    setSlash(null);
    setBubble(null);
    setLinkPopover(null);
    setTableBar(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, editor]);

  // Sync external value changes if content changed outside TipTap
  useEffect(() => {
    if (!editor) return;
    if (hasPendingEmitRef.current) return;
    if (value === lastEmittedRef.current) return;

    const { frontmatter, body } = splitFrontmatter(value);
    frontmatterRef.current = frontmatter;
    lastEmittedRef.current = value;

    isApplyingExternalRef.current = true;
    editor.commands.setContent(markdownToTipTapHtml(body), { emitUpdate: false });
    isApplyingExternalRef.current = false;
  }, [editor, value]);

  // Jump to outline heading (fire once per click token; do NOT depend on value so typing never jumps back)
  useEffect(() => {
    if (!jumpToLine || !editor) return;
    if (jumpToLine.token === lastJumpTokenRef.current) return;
    lastJumpTokenRef.current = jumpToLine.token;

    const outlineItems = extractOutline(valueRef.current);
    const targetIdx = outlineItems.findIndex((item) => item.line === jumpToLine.line);
    if (targetIdx === -1) return;

    const headingElements = editor.view.dom.querySelectorAll('h1, h2, h3, h4, h5, h6');
    const el = headingElements[targetIdx];
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [editor, jumpToLine]);

  const applyLink = () => {
    if (!editor) return;
    const href = linkDraft.trim();
    if (!href) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      const normalized = /^https?:\/\/|^mailto:|^\//.test(href) ? href : `https://${href}`;
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    }
    setLinkInputOpen(false);
    setLinkDraft('');
  };

  const activeTurnIntoLabel = editor
    ? turnIntoItems.find((item) => item.isActive(editor))?.label ?? '正文'
    : '正文';

  const floatingPortals =
    typeof document !== 'undefined' && editor
      ? createPortal(
          <>
            {/* 贴在当前表格正上方的悬浮表格工具条 */}
            {tableBar && (
              <div
                data-nm-floating-ui="1"
                style={{ left: tableBar.left, top: tableBar.top }}
                className="fixed z-40"
              >
                <div className="apple-popover flex items-center gap-0.5 px-1.5 py-0.5 text-[11.5px] text-gray-600 animate-apple-pop">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editor.chain().focus().addRowAfter().run()}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    <Rows3 className="h-3 w-3 text-gray-400" />
                    <span>+ 行</span>
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editor.chain().focus().addColumnAfter().run()}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    <Columns3 className="h-3 w-3 text-gray-400" />
                    <span>+ 列</span>
                  </button>
                  <span className="mx-0.5 h-3.5 w-px bg-[var(--border-hairline)]" />
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editor.chain().focus().deleteRow().run()}
                    className="h-6 rounded-md px-1.5 text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    删行
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editor.chain().focus().deleteColumn().run()}
                    className="h-6 rounded-md px-1.5 text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                  >
                    删列
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editor.chain().focus().deleteTable().run()}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-red-500 hover:bg-red-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>删表</span>
                  </button>
                </div>
              </div>
            )}

            {/* 点击超链接时的轻量操作浮条（打开 / 编辑 / 移除） */}
            {linkPopover && !bubble && (
              <div
                data-nm-floating-ui="1"
                style={{
                  left: linkPopover.left,
                  top: linkPopover.top,
                  bottom: linkPopover.bottom,
                }}
                className="fixed z-50"
              >
                <div className="apple-popover flex items-center gap-1 px-2 py-1 text-[12px] animate-apple-pop">
                  {linkInputOpen ? (
                    <div className="flex items-center gap-1">
                      <input
                        autoFocus
                        value={linkDraft}
                        onChange={(e) => setLinkDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposing(e)) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            applyLink();
                          } else if (e.key === 'Escape') {
                            setLinkInputOpen(false);
                          }
                        }}
                        placeholder="输入链接地址..."
                        className="h-6 w-48 rounded-md bg-[var(--surface-subtle)] px-2 text-[12px] text-gray-900 outline-none"
                      />
                      <button
                        type="button"
                        onClick={applyLink}
                        className="rounded-md bg-gray-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-gray-800"
                      >
                        确定
                      </button>
                      <button
                        type="button"
                        onClick={() => setLinkInputOpen(false)}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-gray-400 hover:bg-[var(--surface-sidebar-hover)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <a
                        href={linkPopover.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="max-w-[180px] truncate text-blue-600 hover:underline dark:text-blue-400"
                      >
                        {linkPopover.href}
                      </a>
                      <span className="mx-0.5 h-3.5 w-px bg-[var(--border-hairline)]" />
                      <a
                        href={linkPopover.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="打开链接"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setLinkDraft(linkPopover.href);
                          setLinkInputOpen(true);
                        }}
                        title="编辑链接"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          editor.chain().focus().extendMarkRange('link').unsetLink().run();
                          setLinkPopover(null);
                        }}
                        title="移除链接"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-gray-500 hover:bg-red-50 hover:text-red-500"
                      >
                        <Unlink className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* 选中文本悬浮格式工具栏 (Notion Bubble Bar + 转换块类型) */}
            {bubble && (
              <div
                data-nm-floating-ui="1"
                style={{
                  left: bubble.left,
                  top: bubble.top,
                  bottom: bubble.bottom,
                  transform: 'translateX(-50%)',
                }}
                className="fixed z-50"
              >
                <div className="apple-popover relative flex items-center gap-0.5 p-1 animate-apple-pop">
                  {linkInputOpen ? (
                    <div className="flex items-center gap-1 px-1">
                      <input
                        autoFocus
                        value={linkDraft}
                        onChange={(e) => setLinkDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposing(e)) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            applyLink();
                          } else if (e.key === 'Escape') {
                            setLinkInputOpen(false);
                          }
                        }}
                        placeholder="输入链接地址..."
                        className="h-6 w-44 rounded-md bg-[var(--surface-subtle)] px-2 text-[12px] text-gray-900 outline-none"
                      />
                      <button
                        type="button"
                        onClick={applyLink}
                        className="rounded-md bg-gray-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-gray-800"
                      >
                        确定
                      </button>
                      <button
                        type="button"
                        onClick={() => setLinkInputOpen(false)}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* 块类型转换下拉 */}
                      <div className="relative">
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setTurnIntoOpen((prev) => !prev)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-gray-700 transition-colors hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900"
                        >
                          <span>{activeTurnIntoLabel}</span>
                          <ChevronDown className="h-3 w-3 text-gray-400" />
                        </button>

                        {turnIntoOpen && (
                          <div className="apple-popover absolute left-0 top-9 z-50 w-44 p-1 text-[12.5px] animate-apple-pop">
                            {turnIntoItems.map((item) => {
                              const Icon = item.icon;
                              const active = item.isActive(editor);
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => {
                                    item.run(editor);
                                    setTurnIntoOpen(false);
                                  }}
                                  className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left transition-colors ${
                                    active
                                      ? 'bg-[var(--surface-sidebar-active)] font-medium text-gray-900'
                                      : 'text-gray-700 hover:bg-[var(--surface-sidebar-hover)]'
                                  }`}
                                >
                                  <Icon className="h-3.5 w-3.5 text-gray-400" />
                                  <span>{item.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <span className="mx-0.5 h-4 w-px bg-[var(--border-hairline)]" />

                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor.chain().focus().toggleBold().run()}
                        title="加粗 (⌘B)"
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                          editor.isActive('bold')
                            ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                        }`}
                      >
                        <Bold className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor.chain().focus().toggleItalic().run()}
                        title="斜体 (⌘I)"
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                          editor.isActive('italic')
                            ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                        }`}
                      >
                        <Italic className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor.chain().focus().toggleStrike().run()}
                        title="删除线"
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                          editor.isActive('strike')
                            ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                        }`}
                      >
                        <Strikethrough className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor.chain().focus().toggleCode().run()}
                        title="代码样式"
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                          editor.isActive('code')
                            ? 'bg-[var(--surface-sidebar-active)] text-gray-900'
                            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                        }`}
                      >
                        <Code className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor.chain().focus().toggleHighlight().run()}
                        title="高亮"
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                          editor.isActive('highlight')
                            ? 'bg-amber-100 text-amber-800'
                            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                        }`}
                      >
                        <Highlighter className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          const existingHref = editor.getAttributes('link')?.href;
                          setLinkDraft(typeof existingHref === 'string' ? existingHref : '');
                          setTurnIntoOpen(false);
                          setLinkInputOpen(true);
                        }}
                        title="添加链接"
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                          editor.isActive('link')
                            ? 'bg-[var(--surface-sidebar-active)] text-blue-600'
                            : 'text-gray-600 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                        }`}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Notion 风格 / 斜杠命令菜单 */}
            {slash && (
              <div
                data-nm-floating-ui="1"
                style={{
                  left: slash.pos.left,
                  top: slash.pos.top,
                  bottom: slash.pos.bottom,
                }}
                className="fixed z-50"
              >
                <div
                  style={{ maxHeight: slash.pos.maxHeight }}
                  className="flex w-[276px] flex-col overflow-hidden rounded-xl border border-[var(--border-control)] bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)] animate-apple-pop"
                >
                  <div ref={menuListRef} className="min-h-0 flex-1 overflow-y-auto p-1.5">
                    {groupedSlashItems.length === 0 ? (
                      <div className="px-3 py-6 text-center text-[12.5px] text-gray-400">
                        没有找到相关选项
                      </div>
                    ) : (
                      groupedSlashItems.map((section, sectionIdx) => (
                        <div
                          key={section.group}
                          className={
                            sectionIdx > 0
                              ? 'mt-1.5 border-t border-[var(--border-hairline)] pt-1.5'
                              : ''
                          }
                        >
                          <div className="px-2 pb-1 pt-0.5 text-[11px] font-medium text-gray-400">
                            {section.group}
                          </div>
                          <div className="space-y-0.5">
                            {section.items.map(({ item, flatIdx }) => {
                              const Icon = item.icon;
                              const active = flatIdx === slashIndex;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  data-menu-idx={flatIdx}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onMouseEnter={() => setSlashIndex(flatIdx)}
                                  onClick={() => executeSlashItem(editor, flatIdx)}
                                  className={`flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors ${
                                    active
                                      ? 'bg-[var(--surface-sidebar-hover)] text-gray-900'
                                      : 'text-gray-700 hover:bg-[var(--surface-sidebar-hover)]'
                                  }`}
                                >
                                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-gray-600 shadow-[0_0.5px_1px_rgba(15,23,42,0.04)]">
                                    <Icon className="h-3.5 w-3.5" />
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-[13px] font-normal text-gray-800">
                                    {item.label}
                                  </span>
                                  {item.shortcut && (
                                    <span className="shrink-0 font-mono text-[11px] text-gray-400">
                                      {item.shortcut}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)] px-3 py-1.5 text-[10.5px] text-gray-400">
                    <span>↑↓ 选择 · 回车插入</span>
                    <span>ESC 关闭</span>
                  </div>
                </div>
              </div>
            )}

            {/* 图片全屏放大预览 Lightbox */}
            {lightbox && (
              <div
                data-nm-floating-ui="1"
                onClick={() => setLightbox(null)}
                className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm animate-apple-backdrop"
              >
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  title="关闭预览 (ESC)"
                  className="absolute right-5 top-5 flex h-9 w-9 items-center justify-center rounded-full bg-[#ffffff]/15 text-[#ffffff] transition-colors hover:bg-[#ffffff]/25"
                >
                  <X className="h-5 w-5" />
                </button>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={lightbox.src}
                  alt={lightbox.alt}
                  onClick={(e) => e.stopPropagation()}
                  className="max-h-[90vh] max-w-[92vw] rounded-xl object-contain shadow-2xl animate-apple-sheet"
                />
              </div>
            )}
          </>,
          document.body
        )
      : null;

  return (
    <div className="relative w-full">
      <EditorContent editor={editor} />

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const files = e.target.files;
          if (editor && files && files.length > 0) {
            await handleUploadImageFiles(editor, files);
          }
          e.target.value = '';
        }}
      />

      {floatingPortals}
    </div>
  );
}
