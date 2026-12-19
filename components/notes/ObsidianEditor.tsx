'use client';

import { useEffect, useMemo, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  autocompletion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

export type EditorViewMode = 'live' | 'source' | 'reading';

type ObsidianEditorProps = {
  noteId: string;
  value: string;
  onChange: (next: string) => void;
  mode: EditorViewMode;
  allNoteTitles: string[];
  allTags: string[];
  onOpenWikilink: (title: string) => void;
  onClickTag: (tag: string) => void;
  onUploadImage: (file: File) => Promise<string | null>;
  onSelectionChange?: (selectedText: string) => void;
  jumpToLine?: { line: number; token: number } | null;
};

// Dynamic metadata effect so CM6 decorations & autocomplete always stay fresh without recreating EditorView
type MetaPayload = {
  existingTitles: Set<string>;
  allTitles: string[];
  allTags: string[];
  livePreview: boolean;
};

const setMetaEffect = StateEffect.define<MetaPayload>();

const metaField = StateField.define<MetaPayload>({
  create: () => ({
    existingTitles: new Set<string>(),
    allTitles: [],
    allTags: [],
    livePreview: true,
  }),
  update(value, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setMetaEffect)) return eff.value;
    }
    return value;
  },
});

// ==================== Custom Widgets ====================

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number
  ) {
    super();
  }

  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.pos === this.pos;
  }

  toDOM(view: EditorView) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cm-ob-checkbox ${this.checked ? 'is-checked' : ''}`;
    btn.setAttribute('aria-label', this.checked ? '取消勾选' : '勾选待办');
    btn.innerHTML = this.checked
      ? '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="2.2 6.4 4.8 9 9.8 3.2"/></svg>'
      : '';
    btn.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const nextChar = this.checked ? ' ' : 'x';
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 1, insert: nextChar },
      });
    };
    return btn;
  }

  ignoreEvent() {
    return true;
  }
}

class WikilinkWidget extends WidgetType {
  constructor(
    readonly targetTitle: string,
    readonly displayText: string,
    readonly exists: boolean,
    readonly onOpen: (title: string) => void
  ) {
    super();
  }

  eq(other: WikilinkWidget) {
    return (
      other.targetTitle === this.targetTitle &&
      other.displayText === this.displayText &&
      other.exists === this.exists
    );
  }

  toDOM() {
    const span = document.createElement('span');
    span.className = `cm-ob-wikilink ${this.exists ? 'is-existing' : 'is-unresolved'}`;
    span.textContent = this.displayText;
    span.title = this.exists
      ? `跳转到「${this.targetTitle}」`
      : `笔记「${this.targetTitle}」尚不存在，点击立即创建`;
    span.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpen(this.targetTitle);
    };
    return span;
  }

  ignoreEvent() {
    return true;
  }
}

class InlineImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string
  ) {
    super();
  }

  eq(other: InlineImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }

  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-ob-image-wrap';
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt || '笔记图片';
    img.className = 'cm-ob-image';
    img.loading = 'lazy';
    wrap.appendChild(img);
    return wrap;
  }

  ignoreEvent() {
    return false;
  }
}

class HorizontalRuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement('hr');
    hr.className = 'cm-ob-hr';
    return hr;
  }
}

// ==================== Live Preview Decorator ====================

function buildLivePreviewPlugin(
  onOpenWikilinkRef: React.MutableRefObject<(title: string) => void>,
  onClickTagRef: React.MutableRefObject<(tag: string) => void>
) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.compute(view);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.some((e) => e.is(setMetaEffect)))
        ) {
          this.decorations = this.compute(update.view);
        }
      }

      compute(view: EditorView): DecorationSet {
        const meta = view.state.field(metaField);
        if (!meta.livePreview) return Decoration.none;

        const doc = view.state.doc;
        const selection = view.state.selection;

        // Collect all line numbers touched by cursor/selection
        const activeLineNumbers = new Set<number>();
        for (const range of selection.ranges) {
          const startLine = doc.lineAt(range.from).number;
          const endLine = doc.lineAt(range.to).number;
          for (let ln = startLine; ln <= endLine; ln++) {
            activeLineNumbers.add(ln);
          }
        }

        const overlapsSelection = (from: number, to: number) =>
          selection.ranges.some((r) => r.from <= to && r.to >= from);

        // Pre-scan fenced code blocks so we don't style markdown inside code blocks
        const fenceLines = new Set<number>();
        let inFence = false;
        let inFrontmatter = false;
        for (let ln = 1; ln <= doc.lines; ln++) {
          const text = doc.line(ln).text;
          const trimmed = text.trim();
          if (ln === 1 && trimmed === '---') {
            inFrontmatter = true;
            fenceLines.add(ln);
            continue;
          }
          if (inFrontmatter) {
            fenceLines.add(ln);
            if (trimmed === '---') inFrontmatter = false;
            continue;
          }
          if (/^(```|~~~)/.test(trimmed)) {
            fenceLines.add(ln);
            inFence = !inFence;
            continue;
          }
          if (inFence) {
            fenceLines.add(ln);
          }
        }

        type DecoEntry = { from: number; to: number; deco: Decoration };
        const entries: DecoEntry[] = [];

        for (const { from: vpFrom, to: vpTo } of view.visibleRanges) {
          const firstLine = doc.lineAt(vpFrom).number;
          const lastLine = doc.lineAt(vpTo).number;

          for (let ln = firstLine; ln <= lastLine; ln++) {
            const line = doc.line(ln);
            const text = line.text;
            const isActiveLine = activeLineNumbers.has(ln);

            if (fenceLines.has(ln)) {
              entries.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'cm-ob-codeblock-line' }),
              });
              continue;
            }

            // Horizontal rule
            if (!isActiveLine && /^(\s*)(-{3,}|\*{3,}|_{3,})\s*$/.test(text)) {
              entries.push({
                from: line.from,
                to: line.to,
                deco: Decoration.replace({ widget: new HorizontalRuleWidget() }),
              });
              continue;
            }

            // Headings (# .. ######)
            const headingMatch = text.match(/^(#{1,6})(\s+)(.*)$/);
            if (headingMatch) {
              const level = headingMatch[1].length;
              entries.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: `cm-ob-h cm-ob-h${level}` }),
              });
              if (!isActiveLine) {
                entries.push({
                  from: line.from,
                  to: line.from + headingMatch[1].length + headingMatch[2].length,
                  deco: Decoration.replace({}),
                });
              } else {
                entries.push({
                  from: line.from,
                  to: line.from + headingMatch[1].length,
                  deco: Decoration.mark({ class: 'cm-ob-syntax-muted' }),
                });
              }
            }

            // Blockquote & Obsidian callout
            const quoteMatch = text.match(/^(\s*>\s?)(.*)$/);
            if (quoteMatch) {
              const isCallout = /^\[![A-Za-z]+\]/.test(quoteMatch[2].trim());
              entries.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({
                  class: isCallout ? 'cm-ob-quote cm-ob-callout' : 'cm-ob-quote',
                }),
              });
              if (!isActiveLine) {
                entries.push({
                  from: line.from,
                  to: line.from + quoteMatch[1].length,
                  deco: Decoration.replace({}),
                });
              }
            }

            // Task checkbox: - [ ] or - [x]
            const taskMatch = text.match(/^(\s*[-*+]\s+)(\[([ xX])\])(\s+)/);
            if (taskMatch) {
              const checked = taskMatch[3].toLowerCase() === 'x';
              const boxStart = line.from + taskMatch[1].length;
              const charPos = boxStart + 1;
              entries.push({
                from: line.from,
                to: boxStart + taskMatch[2].length,
                deco: Decoration.replace({
                  widget: new CheckboxWidget(checked, charPos),
                }),
              });
              if (checked && line.to > boxStart + taskMatch[2].length) {
                entries.push({
                  from: boxStart + taskMatch[2].length + taskMatch[4].length,
                  to: line.to,
                  deco: Decoration.mark({ class: 'cm-ob-task-done' }),
                });
              }
            }

            // Standalone image line: ![alt](url)
            const imgMatch = text.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
            if (imgMatch && !isActiveLine) {
              const src = imgMatch[2];
              const alt = imgMatch[1];
              if (src.startsWith('/api/notes/assets/') || /^https?:\/\//i.test(src)) {
                entries.push({
                  from: line.from,
                  to: line.to,
                  deco: Decoration.replace({
                    widget: new InlineImageWidget(src, alt),
                  }),
                });
                continue;
              }
            }

            // Inline wikilinks: [[Target]] or [[Target|Alias]]
            const wikiRe = /(?<!!)\[\[([^[\]\n]+)\]\]/g;
            let wm: RegExpExecArray | null;
            while ((wm = wikiRe.exec(text)) !== null) {
              const from = line.from + wm.index;
              const to = from + wm[0].length;
              const inner = wm[1].trim();
              if (!inner) continue;
              const [targetPart, aliasPart] = inner.split('|');
              const [noteTitlePart] = targetPart.split('#');
              const targetTitle = noteTitlePart.trim();
              const displayText = (aliasPart || targetTitle).trim();
              const exists = meta.existingTitles.has(targetTitle.toLowerCase());

              if (!overlapsSelection(from, to)) {
                entries.push({
                  from,
                  to,
                  deco: Decoration.replace({
                    widget: new WikilinkWidget(
                      targetTitle,
                      displayText,
                      exists,
                      (title) => onOpenWikilinkRef.current(title)
                    ),
                  }),
                });
              } else {
                entries.push({
                  from,
                  to,
                  deco: Decoration.mark({ class: 'cm-ob-wikilink-editing' }),
                });
              }
            }

            // Inline tags: #tag or #parent/child
            const tagRe = /(^|[\s,，。；;：:(\[（【])(#[\p{L}\p{N}_\-\u4e00-\u9fa5][\p{L}\p{N}_\-/\u4e00-\u9fa5]*)/gu;
            let tm: RegExpExecArray | null;
            while ((tm = tagRe.exec(text)) !== null) {
              const hashStart = line.from + tm.index + tm[1].length;
              const tagEnd = hashStart + tm[2].length;
              const rawTag = tm[2].slice(1);
              if (/^\d+$/.test(rawTag) || (/^[0-9a-fA-F]{3,8}$/.test(rawTag) && !rawTag.includes('/'))) {
                continue;
              }
              entries.push({
                from: hashStart,
                to: tagEnd,
                deco: Decoration.mark({
                  class: 'cm-ob-tag',
                  attributes: { 'data-tag': rawTag, title: `按标签 #${rawTag} 筛选` },
                }),
              });
            }

            // Inline code: `code`
            const codeRe = /`([^`\n]+)`/g;
            let cm: RegExpExecArray | null;
            while ((cm = codeRe.exec(text)) !== null) {
              const from = line.from + cm.index;
              const to = from + cm[0].length;
              const active = overlapsSelection(from, to);
              entries.push({
                from: from + 1,
                to: to - 1,
                deco: Decoration.mark({ class: 'cm-ob-inline-code' }),
              });
              if (!active) {
                entries.push({ from, to: from + 1, deco: Decoration.replace({}) });
                entries.push({ from: to - 1, to, deco: Decoration.replace({}) });
              }
            }

            // Bold: **text**
            const boldRe = /\*\*([^*\n]+)\*\*/g;
            let bm: RegExpExecArray | null;
            while ((bm = boldRe.exec(text)) !== null) {
              const from = line.from + bm.index;
              const to = from + bm[0].length;
              const active = overlapsSelection(from, to);
              entries.push({
                from: from + 2,
                to: to - 2,
                deco: Decoration.mark({ class: 'cm-ob-bold' }),
              });
              if (!active) {
                entries.push({ from, to: from + 2, deco: Decoration.replace({}) });
                entries.push({ from: to - 2, to, deco: Decoration.replace({}) });
              }
            }

            // Italic: *text* (not **)
            const italicRe = /(?<!\*)\*([^*\n]+)\*(?!\*)/g;
            let im: RegExpExecArray | null;
            while ((im = italicRe.exec(text)) !== null) {
              const from = line.from + im.index;
              const to = from + im[0].length;
              const active = overlapsSelection(from, to);
              entries.push({
                from: from + 1,
                to: to - 1,
                deco: Decoration.mark({ class: 'cm-ob-italic' }),
              });
              if (!active) {
                entries.push({ from, to: from + 1, deco: Decoration.replace({}) });
                entries.push({ from: to - 1, to, deco: Decoration.replace({}) });
              }
            }

            // Strikethrough: ~~text~~
            const strikeRe = /~~([^~\n]+)~~/g;
            let sm: RegExpExecArray | null;
            while ((sm = strikeRe.exec(text)) !== null) {
              const from = line.from + sm.index;
              const to = from + sm[0].length;
              const active = overlapsSelection(from, to);
              entries.push({
                from: from + 2,
                to: to - 2,
                deco: Decoration.mark({ class: 'cm-ob-strike' }),
              });
              if (!active) {
                entries.push({ from, to: from + 2, deco: Decoration.replace({}) });
                entries.push({ from: to - 2, to, deco: Decoration.replace({}) });
              }
            }

            // Highlight: ==text==
            const hiRe = /==([^=\n]+)==/g;
            let hm: RegExpExecArray | null;
            while ((hm = hiRe.exec(text)) !== null) {
              const from = line.from + hm.index;
              const to = from + hm[0].length;
              const active = overlapsSelection(from, to);
              entries.push({
                from: from + 2,
                to: to - 2,
                deco: Decoration.mark({ class: 'cm-ob-highlight' }),
              });
              if (!active) {
                entries.push({ from, to: from + 2, deco: Decoration.replace({}) });
                entries.push({ from: to - 2, to, deco: Decoration.replace({}) });
              }
            }
          }
        }

        // Sort strictly by from asc, then to asc (and line decos before marks) for RangeSetBuilder
        entries.sort((a, b) => {
          if (a.from !== b.from) return a.from - b.from;
          const aLine = a.from === a.to && a.deco.spec.class ? 0 : 1;
          const bLine = b.from === b.to && b.deco.spec.class ? 0 : 1;
          if (aLine !== bLine) return aLine - bLine;
          return a.to - b.to;
        });

        const builder = new RangeSetBuilder<Decoration>();
        let lastReplaceEnd = -1;
        for (const item of entries) {
          // Guard against overlapping replace decorations
          const isReplace = item.deco.spec.widget !== undefined || (item.from < item.to && !item.deco.spec.class);
          if (isReplace && item.from < lastReplaceEnd) continue;
          try {
            builder.add(item.from, item.to, item.deco);
            if (isReplace) {
              lastReplaceEnd = Math.max(lastReplaceEnd, item.to);
            }
          } catch {
            // Skip conflicting range safely
          }
        }
        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        mousedown(e) {
          const target = e.target as HTMLElement | null;
          const tagEl = target?.closest?.('[data-tag]') as HTMLElement | null;
          if (tagEl && (e.metaKey || e.ctrlKey)) {
            const tag = tagEl.getAttribute('data-tag');
            if (tag) {
              e.preventDefault();
              onClickTagRef.current(tag);
              return true;
            }
          }
          return false;
        },
      },
    }
  );
}

// ==================== Autocomplete Sources ====================

function wikilinkAndTagCompletion(context: CompletionContext): CompletionResult | null {
  const meta = context.state.field(metaField);

  // 1. Wikilink completion: triggered after `[[`
  const wikiMatch = context.matchBefore(/\[\[[^[\]\n]*$/);
  if (wikiMatch) {
    const query = wikiMatch.text.slice(2).toLowerCase();
    const afterText = context.state.doc.sliceString(context.pos, context.pos + 2);
    const hasClosing = afterText === ']]';

    const options = meta.allTitles
      .filter((title) => !query || title.toLowerCase().includes(query))
      .slice(0, 20)
      .map((title) => ({
        label: title,
        type: 'text',
        detail: '笔记',
        apply: (view: EditorView, _completion: unknown, from: number, to: number) => {
          const insert = hasClosing ? title : `${title}]]`;
          view.dispatch({
            changes: { from, to, insert },
            selection: { anchor: from + insert.length + (hasClosing ? 2 : 0) },
          });
        },
      }));

    if (options.length === 0 && query.trim()) {
      const clean = wikiMatch.text.slice(2).trim();
      options.push({
        label: clean,
        type: 'text',
        detail: '新建双链',
        apply: (view: EditorView, _completion: unknown, from: number, to: number) => {
          const insert = hasClosing ? clean : `${clean}]]`;
          view.dispatch({
            changes: { from, to, insert },
            selection: { anchor: from + insert.length + (hasClosing ? 2 : 0) },
          });
        },
      });
    }

    return {
      from: wikiMatch.from + 2,
      options,
      filter: false,
    };
  }

  // 2. Tag completion: triggered after `#` at start of line or after space
  const tagMatch = context.matchBefore(/(?:^|[\s,，])#[\p{L}\p{N}_\-/\u4e00-\u9fa5]*$/u);
  if (tagMatch) {
    const hashIdx = tagMatch.text.indexOf('#');
    const query = tagMatch.text.slice(hashIdx + 1).toLowerCase();
    const options = meta.allTags
      .filter((tag) => !query || tag.toLowerCase().includes(query))
      .slice(0, 20)
      .map((tag) => ({
        label: `#${tag}`,
        type: 'keyword',
        detail: '标签',
        apply: `#${tag} `,
      }));

    if (options.length === 0) return null;

    return {
      from: tagMatch.from + hashIdx,
      options,
      filter: false,
    };
  }

  return null;
}

// ==================== Theme & Syntax Highlight ====================

const markdownHighlightStyle = HighlightStyle.define([
  { tag: t.heading1, fontWeight: '700', color: 'var(--color-gray-900)' },
  { tag: t.heading2, fontWeight: '700', color: 'var(--color-gray-900)' },
  { tag: t.heading3, fontWeight: '600', color: 'var(--color-gray-900)' },
  { tag: [t.strong], fontWeight: '600', color: 'var(--color-gray-900)' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strikethrough], textDecoration: 'line-through', color: 'var(--color-gray-400)' },
  { tag: [t.link, t.url], color: '#3b82f6' },
  { tag: [t.monospace], fontFamily: 'var(--font-apple-mono)' },
  { tag: [t.quote], color: 'var(--color-gray-600)' },
  { tag: [t.processingInstruction, t.punctuation, t.meta], color: 'var(--color-gray-400)' },
  { tag: [t.keyword], color: '#7c3aed' },
  { tag: [t.string], color: '#059669' },
  { tag: [t.comment], color: 'var(--color-gray-400)', fontStyle: 'italic' },
  { tag: [t.number], color: '#d97706' },
]);

const obsidianEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'transparent',
    color: 'var(--color-gray-800)',
    fontSize: '14.5px',
    fontFamily: 'var(--font-apple-sans)',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'inherit',
    lineHeight: '1.78',
    padding: '12px 0 80px 0',
  },
  '.cm-content': {
    maxWidth: '760px',
    margin: '0 auto',
    padding: '0 32px',
    caretColor: 'var(--color-gray-900)',
  },
  '.cm-line': {
    padding: '1px 0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--color-gray-900)',
    borderLeftWidth: '1.8px',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in oklab, var(--color-gray-900) 14%, transparent) !important',
  },
  '.cm-placeholder': {
    color: 'var(--color-gray-400)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete': {
    borderRadius: '12px',
    border: '1px solid var(--border-control)',
    backgroundColor: 'var(--surface-elevated)',
    boxShadow: 'var(--shadow-popover)',
    overflow: 'hidden',
    padding: '4px',
  },
  '.cm-tooltip-autocomplete > ul > li': {
    borderRadius: '8px',
    padding: '5px 10px',
    fontSize: '12.5px',
    color: 'var(--color-gray-800)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--surface-sidebar-active)',
    color: 'var(--color-gray-900)',
    fontWeight: '600',
  },
  '.cm-completionDetail': {
    fontSize: '11px',
    color: 'var(--color-gray-400)',
    fontStyle: 'normal',
  },
});

// ==================== Reading Mode Preprocessor ====================

function transformReadingMarkdown(raw: string): string {
  // Strip YAML frontmatter for clean reading
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  // Convert [[Title|Alias]] and [[Title]] to special markdown links `wikilink:Title`
  const withWiki = body.replace(
    /(?<!!)\[\[([^[\]\n]+)\]\]/g,
    (_m, inner: string) => {
      const [targetPart, aliasPart] = inner.split('|');
      const [titlePart] = targetPart.split('#');
      const title = titlePart.trim();
      const label = (aliasPart || title).trim();
      return `[${label}](wikilink://${encodeURIComponent(title)})`;
    }
  );
  // Convert inline #tags to clickable `notetag://tag` links (outside links/code)
  return withWiki.replace(
    /(^|[\s,，。；;：:(\[（【])#([\p{L}\p{N}_\-\u4e00-\u9fa5][\p{L}\p{N}_\-/\u4e00-\u9fa5]*)/gu,
    (full, prefix: string, tag: string) => {
      if (/^\d+$/.test(tag) || (/^[0-9a-fA-F]{3,8}$/.test(tag) && !tag.includes('/'))) {
        return full;
      }
      return `${prefix}[#${tag}](notetag://${encodeURIComponent(tag)})`;
    }
  );
}

// ==================== Component ====================

export default function ObsidianEditor({
  noteId,
  value,
  onChange,
  mode,
  allNoteTitles,
  allTags,
  onOpenWikilink,
  onClickTag,
  onUploadImage,
  onSelectionChange,
  jumpToLine,
}: ObsidianEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const isExternalSyncRef = useRef(false);

  const onChangeRef = useRef(onChange);
  const onOpenWikilinkRef = useRef(onOpenWikilink);
  const onClickTagRef = useRef(onClickTag);
  const onUploadImageRef = useRef(onUploadImage);
  const onSelectionChangeRef = useRef(onSelectionChange);

  useEffect(() => {
    onChangeRef.current = onChange;
    onOpenWikilinkRef.current = onOpenWikilink;
    onClickTagRef.current = onClickTag;
    onUploadImageRef.current = onUploadImage;
    onSelectionChangeRef.current = onSelectionChange;
  });

  const existingTitleSet = useMemo(
    () => new Set(allNoteTitles.map((item) => item.toLowerCase())),
    [allNoteTitles]
  );

  // Mount / destroy CodeMirror 6 when switching between reading and edit modes or changing noteId
  useEffect(() => {
    if (mode === 'reading') {
      viewRef.current?.destroy();
      viewRef.current = null;
      return;
    }

    const host = hostRef.current;
    if (!host) return;

    const handleImageFiles = async (view: EditorView, files: FileList | File[]) => {
      const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
      if (imageFiles.length === 0) return false;

      for (const file of imageFiles) {
        const placeholder = `![上传中...]()`;
        const insertPos = view.state.selection.main.head;
        view.dispatch({
          changes: { from: insertPos, to: insertPos, insert: placeholder },
        });
        const uploadedUrl = await onUploadImageRef.current(file);
        const currentDoc = view.state.doc.toString();
        const idx = currentDoc.indexOf(placeholder);
        if (idx !== -1) {
          const alt = file.name.replace(/\.[^.]+$/, '') || 'image';
          const replacement = uploadedUrl ? `![${alt}](${uploadedUrl})\n` : '';
          view.dispatch({
            changes: { from: idx, to: idx + placeholder.length, insert: replacement },
          });
        }
      }
      return true;
    };

    const livePlugin = buildLivePreviewPlugin(onOpenWikilinkRef, onClickTagRef);

    const state = EditorState.create({
      doc: value,
      extensions: [
        metaField,
        history(),
        closeBrackets(),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(markdownHighlightStyle),
        EditorView.lineWrapping,
        cmPlaceholder('输入正文，支持 Markdown、[[双向链接]]、#标签，直接粘贴截图上传...'),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        autocompletion({
          override: [wikilinkAndTagCompletion],
          activateOnTyping: true,
          icons: false,
        }),
        obsidianEditorTheme,
        livePlugin,
        EditorView.domEventHandlers({
          paste(event, view) {
            const files = event.clipboardData?.files;
            if (files && files.length > 0 && Array.from(files).some((f) => f.type.startsWith('image/'))) {
              event.preventDefault();
              void handleImageFiles(view, files);
              return true;
            }
            return false;
          },
          drop(event, view) {
            const files = event.dataTransfer?.files;
            if (files && files.length > 0 && Array.from(files).some((f) => f.type.startsWith('image/'))) {
              event.preventDefault();
              void handleImageFiles(view, files);
              return true;
            }
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !isExternalSyncRef.current) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet && onSelectionChangeRef.current) {
            const sel = update.state.selection.main;
            const text = sel.empty ? '' : update.state.doc.sliceString(sel.from, sel.to);
            onSelectionChangeRef.current(text);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    view.dispatch({
      effects: setMetaEffect.of({
        existingTitles: existingTitleSet,
        allTitles: allNoteTitles,
        allTags,
        livePreview: mode === 'live',
      }),
    });

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Recreate cleanly on noteId or entering/leaving reading mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, mode === 'reading']);

  // Sync mode (live <-> source) & metadata (titles/tags) without recreating CM6
  useEffect(() => {
    const view = viewRef.current;
    if (!view || mode === 'reading') return;
    view.dispatch({
      effects: setMetaEffect.of({
        existingTitles: existingTitleSet,
        allTitles: allNoteTitles,
        allTags,
        livePreview: mode === 'live',
      }),
    });
  }, [allNoteTitles, allTags, existingTitleSet, mode]);

  // Sync external doc replacements (e.g. AI insert/polish, daily task insert)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || mode === 'reading') return;
    const current = view.state.doc.toString();
    if (current !== value) {
      isExternalSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
      isExternalSyncRef.current = false;
    }
  }, [value, mode]);

  // Jump to outline heading line
  useEffect(() => {
    if (!jumpToLine || !viewRef.current || mode === 'reading') return;
    const view = viewRef.current;
    const safeLine = Math.max(1, Math.min(view.state.doc.lines, jumpToLine.line));
    const lineInfo = view.state.doc.line(safeLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'start', yMargin: 48 }),
    });
    view.focus();
  }, [jumpToLine, mode]);

  const readingMarkdown = useMemo(() => transformReadingMarkdown(value), [value]);

  if (mode === 'reading') {
    return (
      <div className="h-full w-full overflow-y-auto px-8 py-5">
        <div className="mx-auto max-w-[720px] pb-20">
          {value.trim() ? (
            <div className="prose prose-sm prose-gray max-w-none leading-7 note-reading-prose">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children }) => {
                    if (href?.startsWith('wikilink://')) {
                      const target = decodeURIComponent(href.slice('wikilink://'.length));
                      const exists = existingTitleSet.has(target.toLowerCase());
                      return (
                        <button
                          type="button"
                          onClick={() => onOpenWikilink(target)}
                          className={`inline font-medium underline-offset-4 transition-colors ${
                            exists
                              ? 'text-indigo-600 dark:text-indigo-400 hover:underline'
                              : 'text-gray-400 border-b border-dashed border-gray-400 hover:text-indigo-500'
                          }`}
                        >
                          {children}
                        </button>
                      );
                    }
                    if (href?.startsWith('notetag://')) {
                      const tag = decodeURIComponent(href.slice('notetag://'.length));
                      return (
                        <button
                          type="button"
                          onClick={() => onClickTag(tag)}
                          className="inline-flex items-center rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[12px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-[var(--surface-sidebar-active)] transition-colors no-underline"
                        >
                          {children}
                        </button>
                      );
                    }
                    return (
                      <a href={href} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400">
                        {children}
                      </a>
                    );
                  },
                  img: ({ src, alt }) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={typeof src === 'string' ? src : ''}
                      alt={alt || '笔记图片'}
                      className="max-h-[460px] rounded-xl border border-[var(--border-hairline)] object-contain shadow-sm"
                    />
                  ),
                }}
              >
                {readingMarkdown}
              </ReactMarkdown>
            </div>
          ) : (
            <div className="py-12 text-center text-[13px] text-gray-400">空白笔记，切换至实时预览开始写作</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={hostRef}
      className={`obsidian-cm-host h-full w-full overflow-hidden ${
        mode === 'source' ? 'is-source-mode' : 'is-live-mode'
      }`}
    />
  );
}
