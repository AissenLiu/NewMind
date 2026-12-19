import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { failure, jsonResult } from '@/lib/mcp/result';
import {
  createNote,
  createNoteFolder,
  deleteNote,
  ensureFolderPath,
  getNote,
  getNoteBacklinks,
  getOrCreateDailyNote,
  listNoteFolders,
  listNotes,
  listNoteTags,
  updateNote,
} from '@/lib/services/notes';

const ANNOTATION_READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const ANNOTATION_WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const ANNOTATION_DELETE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

export function registerNoteTools(server: McpServer) {
  server.registerTool(
    'list_notes',
    {
      title: '查询笔记列表',
      description: '列出笔记，支持关键词、文件夹 ID 或标签筛选，按置顶与最近更新排序。',
      inputSchema: z.object({
        keyword: z.string().optional().describe('在标题、正文和标签中模糊搜索'),
        folder_id: z.string().optional().describe('按文件夹 ID 筛选（传 root 表示根目录）'),
        tag: z.string().optional().describe('按标签筛选，如 工作 或 工作/周报'),
        limit: z.number().int().min(1).max(200).optional().describe('返回条数上限，默认 50'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      const notes = await listNotes({
        keyword: args.keyword,
        folderId: args.folder_id,
        tag: args.tag,
        limit: args.limit ?? 50,
      });
      return jsonResult({ count: notes.length, notes });
    }
  );

  server.registerTool(
    'get_note',
    {
      title: '读取单篇笔记详情',
      description: '按 id 获取笔记完整正文、标签、反向链接与出链。',
      inputSchema: z.object({ id: z.string().describe('笔记 id') }),
      annotations: ANNOTATION_READ,
    },
    async ({ id }) => {
      const note = await getNote(id);
      if (!note) return failure(`未找到笔记：${id}`);
      return jsonResult(note);
    }
  );

  server.registerTool(
    'create_note',
    {
      title: '新建笔记',
      description: '创建一篇 Markdown 笔记，支持 [[双向链接]] 与 #标签，可指定文件夹路径（如 工作/项目）或文件夹 ID。',
      inputSchema: z.object({
        title: z.string().optional().describe('笔记标题，省略则自动取首行'),
        content: z.string().describe('Markdown 正文'),
        folder_id: z.string().optional().describe('目标文件夹 ID'),
        folder_path: z.string().optional().describe('目标文件夹路径，如 工作/会议纪要，不存在会自动创建'),
        is_pinned: z.boolean().optional().describe('是否置顶'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ title, content, folder_id, folder_path, is_pinned }) => {
      let resolvedFolderId = folder_id ?? null;
      if (!resolvedFolderId && folder_path && folder_path.trim()) {
        resolvedFolderId = await ensureFolderPath(folder_path.split('/'));
      }
      const note = await createNote({
        title,
        content,
        folder_id: resolvedFolderId,
        is_pinned,
      });
      return jsonResult(note);
    }
  );

  server.registerTool(
    'update_note',
    {
      title: '修改笔记',
      description: '修改笔记的标题、正文、所属文件夹或置顶状态。重命名标题会自动同步其他笔记中的 [[双链]]。',
      inputSchema: z.object({
        id: z.string().describe('笔记 id'),
        title: z.string().optional(),
        content: z.string().optional(),
        folder_id: z.string().nullable().optional(),
        is_pinned: z.boolean().optional(),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ id, title, content, folder_id, is_pinned }) => {
      const updated = await updateNote(id, { title, content, folder_id, is_pinned });
      if (!updated) return failure(`未找到笔记：${id}`);
      return jsonResult(updated);
    }
  );

  server.registerTool(
    'delete_note',
    {
      title: '删除笔记',
      description: '按 id 永久删除一篇笔记。此操作不可撤销。',
      inputSchema: z.object({ id: z.string().describe('笔记 id') }),
      annotations: ANNOTATION_DELETE,
    },
    async ({ id }) => {
      const existing = await getNote(id);
      if (!existing) return failure(`未找到笔记：${id}`);
      const removed = await deleteNote(id);
      return jsonResult({ deleted: removed, id, title: existing.title });
    }
  );

  server.registerTool(
    'list_note_folders',
    {
      title: '列出笔记文件夹与标签',
      description: '获取所有多级文件夹列表与全库标签统计。',
      inputSchema: z.object({}),
      annotations: ANNOTATION_READ,
    },
    async () => {
      const [folders, tags] = await Promise.all([listNoteFolders(), listNoteTags()]);
      return jsonResult({ folders, tags });
    }
  );

  server.registerTool(
    'create_note_folder',
    {
      title: '创建笔记文件夹',
      description: '创建一个新的笔记文件夹，可指定 parent_id 创建子目录。',
      inputSchema: z.object({
        name: z.string().describe('文件夹名称'),
        parent_id: z.string().nullable().optional().describe('父文件夹 ID，不传则在根目录创建'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ name, parent_id }) => {
      const folder = await createNoteFolder({ name, parent_id: parent_id ?? null });
      return jsonResult(folder);
    }
  );

  server.registerTool(
    'get_note_backlinks',
    {
      title: '查询笔记反向链接',
      description: '列出所有通过 [[双链]] 引用了指定笔记的来源笔记及上下文片段。',
      inputSchema: z.object({ id: z.string().describe('笔记 id') }),
      annotations: ANNOTATION_READ,
    },
    async ({ id }) => {
      const note = await getNote(id);
      if (!note) return failure(`未找到笔记：${id}`);
      const backlinks = await getNoteBacklinks(id, note.title);
      return jsonResult({ id, title: note.title, count: backlinks.length, backlinks });
    }
  );

  server.registerTool(
    'get_or_create_daily_note',
    {
      title: '打开或创建日记',
      description: '获取指定日期（默认今天）的日记；若不存在则自动在「日记」文件夹中按模板创建。',
      inputSchema: z.object({
        date: z.string().optional().describe('日期，支持 YYYY-MM-DD 或 今天/昨天/明天'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ date }) => {
      const result = await getOrCreateDailyNote(date);
      return jsonResult(result);
    }
  );
}
