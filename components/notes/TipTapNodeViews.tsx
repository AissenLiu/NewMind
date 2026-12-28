'use client';

import { useEffect, useRef, useState } from 'react';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Image, { type ImageOptions } from '@tiptap/extension-image';
import { common, createLowlight } from 'lowlight';
import { Check, Copy, Maximize2, Trash2 } from 'lucide-react';

// 仅注册编辑器实际暴露的 13 种语言语法，减少运行时语法匹配与内存占用
const lowlight = createLowlight({
  typescript: common.typescript,
  javascript: common.javascript,
  python: common.python,
  bash: common.bash,
  json: common.json,
  sql: common.sql,
  xml: common.xml,
  css: common.css,
  markdown: common.markdown,
  go: common.go,
  rust: common.rust,
  java: common.java,
  yaml: common.yaml,
});

const CODE_LANGUAGES = [
  { value: '', label: '纯文本' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'bash', label: 'Bash' },
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'java', label: 'Java' },
  { value: 'yaml', label: 'YAML' },
];

function CodeBlockNodeView({ node, updateAttributes }: NodeViewProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const language = typeof node.attrs.language === 'string' ? node.attrs.language : '';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = () => {
    const text = node.textContent || '';
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 1500);
      })
      .catch(() => {});
  };

  return (
    <NodeViewWrapper className="nm-codeblock-wrapper group relative my-3.5">
      <div
        contentEditable={false}
        className="absolute right-2.5 top-2 z-10 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100"
      >
        <select
          value={language}
          onChange={(e) => updateAttributes({ language: e.target.value })}
          aria-label="选择代码语言"
          className="h-6 cursor-pointer rounded-md border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-1.5 text-[11px] text-gray-500 outline-none transition-colors hover:border-[var(--border-control)] hover:text-gray-900"
        >
          {CODE_LANGUAGES.map((lang) => (
            <option key={lang.value || 'plain'} value={lang.value}>
              {lang.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={handleCopy}
          title={copied ? '已复制' : '复制代码'}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 text-[11px] text-gray-500 transition-colors hover:border-[var(--border-control)] hover:text-gray-900"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-600" />
              <span className="text-emerald-600">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>

      <pre className="!my-0">
        <NodeViewContent<'code'> as="code" className={language ? `language-${language}` : undefined} />
      </pre>
    </NodeViewWrapper>
  );
}

export const NotionCodeBlock = CodeBlockLowlight.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => {
        if (!this.editor.isActive('codeBlock')) return false;
        return this.editor.commands.insertContent('  ');
      },
      'Shift-Tab': () => {
        if (!this.editor.isActive('codeBlock')) return false;
        const { state, view } = this.editor;
        const { from } = state.selection;
        const $from = state.selection.$from;
        const blockStart = $from.start();
        const textBefore = state.doc.textBetween(blockStart, from, '\n');
        const lastNewline = textBefore.lastIndexOf('\n');
        const lineStartPos = blockStart + (lastNewline === -1 ? 0 : lastNewline + 1);
        const linePrefix = state.doc.textBetween(
          lineStartPos,
          Math.min(state.doc.content.size, lineStartPos + 2),
          '\n'
        );
        let removeCount = 0;
        if (linePrefix.startsWith('  ')) removeCount = 2;
        else if (linePrefix.startsWith(' ') || linePrefix.startsWith('\t')) removeCount = 1;
        if (removeCount > 0) {
          view.dispatch(state.tr.delete(lineStartPos, lineStartPos + removeCount));
        }
        return true;
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView);
  },
}).configure({
  lowlight,
});

export type NotionImageOptions = ImageOptions & {
  onPreviewImage?: (src: string, alt: string) => void;
};

function ImageNodeView({ node, selected, deleteNode, extension }: NodeViewProps) {
  const src = String(node.attrs.src || '');
  const alt = String(node.attrs.alt || '笔记图片');
  const onPreview = (extension.options as NotionImageOptions).onPreviewImage;

  return (
    <NodeViewWrapper className="nm-image-wrapper group relative my-3.5 block">
      <div className="relative inline-block max-w-full">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          onClick={() => onPreview?.(src, alt)}
          className={`!my-0 block max-h-[480px] max-w-full cursor-zoom-in rounded-xl border object-contain transition-shadow ${
            selected
              ? 'border-gray-900/40 ring-2 ring-gray-900/15'
              : 'border-[var(--border-hairline)]'
          }`}
        />

        <div
          contentEditable={false}
          className="absolute right-2 top-2 flex items-center gap-1 rounded-lg border border-black/10 bg-black/60 p-1 text-[#ffffff] opacity-0 backdrop-blur-md transition-opacity duration-150 group-hover:opacity-100"
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPreview?.(src, alt);
            }}
            title="放大查看"
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-[#ffffff]/20"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              deleteNode();
            }}
            title="删除图片"
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-red-500/80"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </NodeViewWrapper>
  );
}

export const NotionImage = Image.extend<NotionImageOptions>({
  addOptions() {
    return {
      inline: false,
      allowBase64: false,
      HTMLAttributes: {},
      resize: false,
      ...this.parent?.(),
      onPreviewImage: undefined,
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});
