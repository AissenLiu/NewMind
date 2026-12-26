export type NoteFolder = {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  is_expanded: boolean;
  created_at: string;
  updated_at: string;
};

export type NoteRecord = {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  is_pinned: boolean;
  word_count: number;
  tags: string[];
  created_at: string;
  updated_at: string;
};

export type NoteDetail = NoteRecord;

export type NoteTagCount = {
  tag: string;
  count: number;
};

export type NoteOutlineItem = {
  level: number;
  text: string;
  line: number;
  from: number;
};

export function normalizeNoteTitle(title: unknown, content?: unknown): string {
  const titleText = typeof title === 'string' ? title.trim() : '';
  if (titleText) {
    return titleText.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || '无标题';
  }

  const contentText = typeof content === 'string' ? stripFrontmatter(content).trim() : '';
  const firstLine = contentText
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean);

  if (firstLine) {
    return firstLine.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || '无标题';
  }

  return '无标题';
}

export function normalizeFolderName(name: unknown): string {
  const text = typeof name === 'string' ? name.trim() : '';
  const cleaned = text.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 60) || '新建文件夹';
}

export function stripFrontmatter(content: string): string {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (!match) return content;
  return content.slice(match[0].length);
}

export function extractFrontmatterTags(content: string): string[] {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return [];
  const yaml = match[1];
  const tags: string[] = [];

  // Inline array: tags: [a, b]
  const inlineMatch = yaml.match(/^tags\s*:\s*\[([^\]]*)\]/m);
  if (inlineMatch?.[1]) {
    for (const part of inlineMatch[1].split(',')) {
      const cleaned = normalizeTag(part.replace(/^['"]|['"]$/g, ''));
      if (cleaned) tags.push(cleaned);
    }
  } else {
    // Multi-line YAML list or single scalar
    const blockMatch = yaml.match(/^tags\s*:\s*(.*)$/m);
    if (blockMatch) {
      const scalar = blockMatch[1].trim();
      if (scalar) {
        for (const part of scalar.split(/[,\s]+/)) {
          const cleaned = normalizeTag(part.replace(/^['"]|['"]$/g, ''));
          if (cleaned) tags.push(cleaned);
        }
      } else {
        const lines = yaml.slice((blockMatch.index ?? 0) + blockMatch[0].length).split(/\r?\n/);
        for (const line of lines) {
          const item = line.match(/^\s*-\s+(.+)$/);
          if (item?.[1]) {
            const cleaned = normalizeTag(item[1].replace(/^['"]|['"]$/g, ''));
            if (cleaned) tags.push(cleaned);
          } else if (line.trim() && !line.startsWith(' ') && !line.startsWith('\t')) {
            break;
          }
        }
      }
    }
  }

  return Array.from(new Set(tags));
}

export function normalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned)) return null;
  if (/^[0-9a-fA-F]{3,8}$/.test(cleaned) && !cleaned.includes('/')) {
    // Avoid hex color codes accidentally parsed
    return null;
  }
  return cleaned.slice(0, 60);
}

/**
 * Strip fenced code blocks and inline code spans while preserving line boundaries
 * so link/tag extractors ignore code snippets.
 */
function stripCodeBlocks(content: string): string {
  const withoutFences = content.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (block) =>
    block.replace(/[^\n]/g, ' ')
  );
  return withoutFences.replace(/`[^`\n]+`/g, (span) => ' '.repeat(span.length));
}

export function extractNoteTags(content: string): string[] {
  const tagSet = new Set<string>(extractFrontmatterTags(content));
  const safeBody = stripCodeBlocks(stripFrontmatter(content))
    // Remove markdown links & URLs so anchors like https://example.com#section are ignored
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ');

  const re = /(^|[\s,，。；;：:(\[（【])#([\p{L}\p{N}_\-\u4e00-\u9fa5][\p{L}\p{N}_\-/\u4e00-\u9fa5]*)/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(safeBody)) !== null) {
    const normalized = normalizeTag(match[2]);
    if (normalized) {
      tagSet.add(normalized);
    }
  }

  return Array.from(tagSet).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function extractOutline(content: string): NoteOutlineItem[] {
  const items: NoteOutlineItem[] = [];
  const lines = content.split(/\r?\n/);
  let offset = 0;
  let inFence = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      offset += line.length + 1;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---') {
        inFrontmatter = false;
      }
      offset += line.length + 1;
      continue;
    }

    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      offset += line.length + 1;
      continue;
    }

    if (!inFence) {
      const m = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (m) {
        const text = m[2]
          .replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, '$2')
          .replace(/\[\[([^[\]]+)\]\]/g, '$1')
          .replace(/[*_`~]/g, '')
          .trim();
        if (text) {
          items.push({
            level: m[1].length,
            text,
            line: i + 1,
            from: offset,
          });
        }
      }
    }

    offset += line.length + 1;
  }

  return items;
}

export function countNoteWords(content: string): number {
  const text = stripFrontmatter(content).trim();
  if (!text) return 0;
  const cjk = text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const nonCjk = text
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .match(/[A-Za-z0-9_]+/g)?.length ?? 0;
  return cjk + nonCjk;
}

export function getNotePreview(content: string): string {
  const compact = stripFrontmatter(content)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
    .replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, '$2')
    .replace(/\[\[([^[\]]+)\]\]/g, '$1')
    .replace(/[#>*`~\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact) return '空白笔记';
  return compact.slice(0, 88);
}

export function buildFolderPathMap(folders: NoteFolder[]): Map<string, string[]> {
  const byId = new Map<string, NoteFolder>();
  for (const folder of folders) {
    byId.set(folder.id, folder);
  }

  const result = new Map<string, string[]>();
  for (const folder of folders) {
    const chain: string[] = [];
    const visited = new Set<string>();
    let cur: NoteFolder | undefined = folder;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.unshift(cur.name);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    result.set(folder.id, chain);
  }
  return result;
}

export function sortNotes<T extends { updated_at: string; is_pinned?: boolean | number; title?: string }>(
  notes: T[]
): T[] {
  return [...notes].sort((a, b) => {
    const pinA = a.is_pinned ? 1 : 0;
    const pinB = b.is_pinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    if (a.updated_at !== b.updated_at) {
      return a.updated_at < b.updated_at ? 1 : -1;
    }
    return (a.title ?? '').localeCompare(b.title ?? '', 'zh-CN');
  });
}

function pad(value: number) {
  return String(value).padStart(2, '0');
}

function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatNoteTime(input: string): string {
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return input;

  const now = new Date();
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

  if (isSameDay(date, now)) return clock;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return `昨天 ${clock}`;

  const monthDay = `${date.getMonth() + 1}/${date.getDate()}`;
  if (date.getFullYear() === now.getFullYear()) return `${monthDay} ${clock}`;

  return `${date.getFullYear()}/${monthDay} ${clock}`;
}

export function formatNoteFullTime(input: string): string {
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return input;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatLocalDateYmd(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
