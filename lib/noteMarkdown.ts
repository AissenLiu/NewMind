import { Marked, type Tokens, type TokenizerAndRendererExtension } from 'marked';
import type { JSONContent } from '@tiptap/core';

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const YAML_KEY_LINE_RE = /^[A-Za-z0-9_\u4e00-\u9fff.-]+\s*:/;
const YAML_ALLOWED_LINE_RE = /^(?:#.*|[A-Za-z0-9_\u4e00-\u9fff.-]+\s*:|\s+.*|-\s+.*)$/;

function isLikelyYamlFrontmatter(block: string): boolean {
  const lines = block.split(/\r?\n/);
  let hasKeyValue = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (YAML_KEY_LINE_RE.test(line)) {
      hasKeyValue = true;
      continue;
    }
    if (!YAML_ALLOWED_LINE_RE.test(line)) {
      return false;
    }
  }
  return hasKeyValue;
}

/**
 * Splits optional YAML frontmatter from Markdown body so WYSIWYG editing
 * preserves imported .md frontmatter untouched without swallowing prose
 * wrapped in `---` horizontal rules.
 */
export function splitFrontmatter(raw: string): { frontmatter: string; body: string } {
  const match = raw.match(FRONTMATTER_BLOCK_RE);
  if (!match || !isLikelyYamlFrontmatter(match[1])) {
    return { frontmatter: '', body: raw };
  }
  return {
    frontmatter: match[0],
    body: raw.slice(match[0].length),
  };
}

export function joinFrontmatter(frontmatter: string, body: string): string {
  if (!frontmatter) return body;
  const normalizedFm = frontmatter.endsWith('\n') ? frontmatter : `${frontmatter}\n`;
  if (!body) return normalizedFm;
  return `${normalizedFm}${body}`;
}

function escapeHtmlText(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const highlightExtension: TokenizerAndRendererExtension = {
  name: 'highlightMark',
  level: 'inline',
  start(src: string) {
    return src.indexOf('==');
  },
  tokenizer(src: string) {
    const match = src.match(/^==([^=\n]+)==/);
    if (!match) return undefined;
    return {
      type: 'highlightMark',
      raw: match[0],
      text: match[1],
      tokens: this.lexer.inlineTokens(match[1]),
    };
  },
  renderer(token) {
    const t = token as unknown as { tokens?: Tokens.Generic[]; text: string };
    const inner = t.tokens ? this.parser.parseInline(t.tokens) : escapeHtmlText(t.text);
    return `<mark>${inner}</mark>`;
  },
};

function createMarkedInstance(): Marked {
  const instance = new Marked({
    gfm: true,
    breaks: false,
  });

  instance.use({
    extensions: [highlightExtension],
    renderer: {
      list(token: Tokens.List): string {
        const hasTask = token.items.some((item) => item.task);
        if (!hasTask) {
          const tag = token.ordered ? 'ol' : 'ul';
          const startAttr = token.ordered && token.start !== 1 ? ` start="${token.start}"` : '';
          const body = token.items.map((item) => this.listitem(item)).join('');
          return `<${tag}${startAttr}>${body}</${tag}>\n`;
        }

        // TipTap 的 taskList 仅允许 taskItem 子节点：若同一列表混排任务项与普通列表项，按连续分组拆分输出
        const allTask = token.items.every((item) => item.task);
        if (allTask) {
          const body = token.items.map((item) => this.listitem(item)).join('');
          return `<ul data-type="taskList">${body}</ul>\n`;
        }

        const tag = token.ordered ? 'ol' : 'ul';
        const parts: string[] = [];
        let runIsTask: boolean | null = null;
        let runItems: Tokens.ListItem[] = [];

        const flushRun = () => {
          if (runItems.length === 0) return;
          const body = runItems.map((item) => this.listitem(item)).join('');
          if (runIsTask) {
            parts.push(`<ul data-type="taskList">${body}</ul>\n`);
          } else {
            parts.push(`<${tag}>${body}</${tag}>\n`);
          }
          runItems = [];
        };

        for (const item of token.items) {
          const isTask = Boolean(item.task);
          if (runIsTask !== null && runIsTask !== isTask) {
            flushRun();
          }
          runIsTask = isTask;
          runItems.push(item);
        }
        flushRun();
        return parts.join('');
      },
      listitem(item: Tokens.ListItem): string {
        if (item.task) {
          const checked = Boolean(item.checked);
          const bodyHtml = this.parser.parse(item.tokens);
          const cleaned = bodyHtml.replace(/<input\b[^>]*type="checkbox"[^>]*>\s*/i, '');
          const wrapped = /^\s*<(p|ul|ol|blockquote|pre|div)\b/i.test(cleaned)
            ? cleaned
            : `<p>${cleaned}</p>`;
          return `<li data-type="taskItem" data-checked="${checked ? 'true' : 'false'}"><label><input type="checkbox"${checked ? ' checked="checked"' : ''}><span></span></label><div>${wrapped}</div></li>\n`;
        }
        const body = this.parser.parse(item.tokens);
        return `<li>${body}</li>\n`;
      },
    },
  });

  return instance;
}

const markedParser = createMarkedInstance();

/**
 * Converts Markdown body (without frontmatter) into HTML for TipTap.
 */
export function markdownToTipTapHtml(markdown: string): string {
  const trimmed = markdown.replace(/\r\n/g, '\n');
  if (!trimmed.trim()) return '';
  const html = markedParser.parse(trimmed);
  return typeof html === 'string' ? html : '';
}

// ==================== TipTap JSON -> Pure Markdown ====================

function serializeMarks(text: string, marks?: NonNullable<JSONContent['marks']>): string {
  if (!marks || marks.length === 0) return text;

  const leadingMatch = text.match(/^(\s*)/);
  const trailingMatch = text.match(/(\s*)$/);
  const leading = leadingMatch ? leadingMatch[1] : '';
  const trailing = trailingMatch ? trailingMatch[1] : '';
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;

  let out = core;

  const codeMark = marks.find((m) => m.type === 'code');
  if (codeMark) {
    const backtickRuns = out.match(/`+/g);
    const maxRun = backtickRuns ? Math.max(...backtickRuns.map((m) => m.length)) : 0;
    const fence = '`'.repeat(maxRun + 1);
    const pad = out.startsWith('`') || out.endsWith('`') ? ' ' : '';
    out = `${fence}${pad}${out}${pad}${fence}`;
  }

  for (const mark of marks) {
    if (mark.type === 'code') continue;
    switch (mark.type) {
      case 'bold':
        out = `**${out}**`;
        break;
      case 'italic':
        out = `*${out}*`;
        break;
      case 'strike':
        out = `~~${out}~~`;
        break;
      case 'highlight':
        out = `==${out}==`;
        break;
      case 'underline':
        out = `<u>${out}</u>`;
        break;
      case 'link': {
        const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
        if (href) out = `[${out}](${href})`;
        break;
      }
      default:
        break;
    }
  }

  return `${leading}${out}${trailing}`;
}

function serializeInline(nodes?: JSONContent[], inTableCell = false): string {
  if (!nodes || nodes.length === 0) return '';
  let result = '';

  for (const node of nodes) {
    switch (node.type) {
      case 'text': {
        const rawText = node.text ?? '';
        const text = inTableCell ? rawText.replace(/\|/g, '\\|') : rawText;
        result += serializeMarks(text, node.marks);
        break;
      }
      case 'hardBreak':
        result += inTableCell ? '<br>' : '  \n';
        break;
      case 'image': {
        const src = String(node.attrs?.src ?? '');
        const alt = String(node.attrs?.alt ?? '');
        if (src) result += `![${alt}](${src})`;
        break;
      }
      default: {
        if (node.content) {
          result += serializeInline(node.content, inTableCell);
        }
        break;
      }
    }
  }

  return result;
}

function indentLines(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((line, idx) => (idx === 0 ? line : line ? `${prefix}${line}` : ''))
    .join('\n');
}

function serializeListItemChildren(children: JSONContent[] | undefined, indent: string): string {
  if (!children || children.length === 0) return '';
  const parts: string[] = [];

  for (const child of children) {
    if (child.type === 'paragraph') {
      parts.push(serializeInline(child.content));
    } else if (
      child.type === 'bulletList' ||
      child.type === 'orderedList' ||
      child.type === 'taskList'
    ) {
      const nested = serializeBlock(child);
      if (nested) {
        parts.push(
          nested
            .split('\n')
            .map((line) => (line ? `${indent}${line}` : ''))
            .join('\n')
        );
      }
    } else {
      const block = serializeBlock(child);
      if (block) {
        parts.push(indentLines(block, indent));
      }
    }
  }

  return parts.join('\n');
}

function serializeTable(node: JSONContent): string {
  const rows = node.content ?? [];
  if (rows.length === 0) return '';

  const matrix: string[][] = [];
  for (const row of rows) {
    const cells = (row.content ?? []).map((cell) => {
      const cellParts = (cell.content ?? [])
        .map((child) => serializeInline(child.content, true))
        .filter((s) => s.length > 0);
      return cellParts.join('<br>').trim();
    });
    if (cells.length > 0) matrix.push(cells);
  }

  if (matrix.length === 0) return '';
  const colCount = Math.max(...matrix.map((r) => r.length));
  const padRow = (row: string[]) => {
    const padded = [...row];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };

  const headerLine = padRow(matrix[0]);
  const sepLine = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const bodyLines = matrix.slice(1).map(padRow);

  return [headerLine, sepLine, ...bodyLines].join('\n');
}

function serializeBlock(node: JSONContent): string {
  switch (node.type) {
    case 'paragraph':
      return serializeInline(node.content);

    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level ?? 1)));
      const text = serializeInline(node.content);
      return `${'#'.repeat(level)} ${text}`;
    }

    case 'bulletList': {
      const items = node.content ?? [];
      return items
        .map((item) => {
          const body = serializeListItemChildren(item.content, '  ');
          return `- ${body}`;
        })
        .join('\n');
    }

    case 'orderedList': {
      const start = Number(node.attrs?.start ?? 1);
      const items = node.content ?? [];
      return items
        .map((item, idx) => {
          const prefix = `${start + idx}. `;
          const indent = ' '.repeat(prefix.length);
          const body = serializeListItemChildren(item.content, indent);
          return `${prefix}${body}`;
        })
        .join('\n');
    }

    case 'taskList': {
      const items = node.content ?? [];
      return items
        .map((item) => {
          const checked = Boolean(item.attrs?.checked);
          const body = serializeListItemChildren(item.content, '  ');
          return `- [${checked ? 'x' : ' '}] ${body}`;
        })
        .join('\n');
    }

    case 'blockquote': {
      const inner = serializeBlocks(node.content ?? []);
      return inner
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    }

    case 'codeBlock': {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language.trim() : '';
      const code = (node.content ?? []).map((c) => c.text ?? '').join('');
      const backtickRuns = code.match(/`+/g);
      const maxRun = backtickRuns ? Math.max(...backtickRuns.map((m) => m.length)) : 0;
      const fence = '`'.repeat(Math.max(3, maxRun + 1));
      return `${fence}${lang}\n${code}\n${fence}`;
    }

    case 'horizontalRule':
      return '---';

    case 'image': {
      const src = String(node.attrs?.src ?? '');
      const alt = String(node.attrs?.alt ?? '');
      return src ? `![${alt}](${src})` : '';
    }

    case 'table':
      return serializeTable(node);

    default:
      if (node.content) {
        return serializeBlocks(node.content);
      }
      return '';
  }
}

function serializeBlocks(nodes: JSONContent[]): string {
  const blocks: string[] = [];
  for (const node of nodes) {
    blocks.push(serializeBlock(node));
  }
  while (blocks.length > 1 && blocks[blocks.length - 1] === '') {
    blocks.pop();
  }
  if (blocks.length === 1 && blocks[0] === '') return '';
  return blocks.join('\n\n');
}

export function tiptapJsonToMarkdown(doc: JSONContent): string {
  if (!doc || !Array.isArray(doc.content)) return '';
  return serializeBlocks(doc.content);
}
