import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { getLicenseStatus } from '@/lib/license';
import { failure, jsonResult } from '@/lib/mcp/result';
import type { BrainLayer, MemoryKind, MemoryScope } from '@/lib/brain/types';
import {
  listBrainSpaces,
  saveBrainMemory,
} from '@/lib/brain/memory-service';
import {
  getWorkingState,
  readContextItem,
  recallContext,
} from '@/lib/brain/recall';
import { createNote, ensureFolderPath } from '@/lib/services/notes';
import {
  createTask,
  listTasks,
  normalizeTaskDate,
  setTaskCompleted,
} from '@/lib/services/tasks';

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

const LAYER_ENUM = z.enum(['tasks', 'notes', 'kb', 'sessions', 'brain']);
const KIND_ENUM = z.enum([
  'profile',
  'preference',
  'rule',
  'reference',
  'fact',
  'procedure',
  'episode',
]);

/**
 * 注册 NewMind L5 中枢大脑核心精简工具集：
 * - 只读模式（readonly）：仅注册前 4 个只读工具（recall_context / read_item / get_working_state / brain_context）
 * - 标准中枢模式（brain）：全部 7 个核心工具（省 Token、不迷路，支持五层自动路由与按层精准检索）
 */
export function registerBrainCoreTools(
  server: McpServer,
  options: { readOnly?: boolean } = {}
) {
  // 1. 王牌统一窗口：跨五层联合召回（留空自动路由，传 layers 则精准直达对应层）
  server.registerTool(
    'recall_context',
    {
      title: '召回个人上下文（L1~L5 统一窗口）',
      description:
        'NewMind 第五层中枢大脑的统一检索窗口。留空 layers 时由 NewMind 中枢自动并发召回并按权威度融合排序（L5 中枢记忆 > L3 外部知识库 > L2 双链笔记 > L1 待办 > L4 会话）；当用户明确要求「只查待办 / 只查笔记 / 只查知识库 / 只查会话」时，传入 layers 数组即可精准定向检索对应层。',
      inputSchema: z.object({
        query: z.string().describe('要检索的问题、关键词或主题描述'),
        project: z
          .string()
          .optional()
          .describe('可选：当前项目名、目录路径或空间 key（留空自动从 query 推断并包含全局空间）'),
        layers: z
          .array(LAYER_ENUM)
          .optional()
          .describe(
            '可选：显式指定只查哪些层（tasks=L1待办, notes=L2笔记, kb=L3知识库, sessions=L4会话, brain=L5中枢记忆）；不传则由中枢大脑自动路由'
          ),
        mode: z
          .enum(['compact', 'deep'])
          .optional()
          .describe('compact 返回精炼摘要（默认），deep 返回更长片段'),
        limit: z.number().int().min(1).max(30).optional().describe('最多返回条数，默认 10'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        const res = await recallContext({
          query: args.query,
          project: args.project,
          layers: args.layers as BrainLayer[] | undefined,
          mode: args.mode,
          limit: args.limit,
        });
        return jsonResult(res);
      } catch (err) {
        return failure(err instanceof Error ? err.message : '上下文召回失败');
      }
    }
  );

  // 2. 穿透直达任意一层读完整详情
  server.registerTool(
    'read_item',
    {
      title: '读取单条上下文完整原文',
      description:
        '根据 recall_context 返回的 layer 与 id，穿透直达对应层级读取完整内容（如整篇 L2 双链笔记、L3 知识库文档分段原文、L4 会话轮次、L5 中枢记忆详情或 L1 待办详情）。',
      inputSchema: z.object({
        layer: LAYER_ENUM.describe('目标层级：tasks / notes / kb / sessions / brain'),
        id: z.string().describe('recall_context 返回的条目 id'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        const detail = await readContextItem({
          layer: args.layer as BrainLayer,
          id: args.id,
        });
        return jsonResult(detail);
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取详情失败');
      }
    }
  );

  // 3. 一键读取 L1 实时工作态
  server.registerTool(
    'get_working_state',
    {
      title: '获取当前工作态（L1 待办与剪切板）',
      description:
        '快速获取用户此刻手头未完成的待办清单与最近剪切板片段，了解用户当前的工作重点与上下文节奏。',
      inputSchema: z.object({}),
      annotations: ANNOTATION_READ,
    },
    async () => {
      try {
        const state = await getWorkingState();
        return jsonResult(state);
      } catch (err) {
        return failure(err instanceof Error ? err.message : '获取工作态失败');
      }
    }
  );

  // 4. 查询中枢大脑空间与能力状态
  server.registerTool(
    'brain_context',
    {
      title: '查看中枢大脑空间与层级状态',
      description:
        '列出 NewMind 第五层中枢大脑当前已建立的「全局自我 + 项目/领域空间」、Pro 授权状态以及各层可用能力概览。',
      inputSchema: z.object({}),
      annotations: ANNOTATION_READ,
    },
    async () => {
      try {
        const [license, spaces] = await Promise.all([getLicenseStatus(), listBrainSpaces()]);
        return jsonResult({
          pro_active: license.active,
          available_layers: license.active
            ? ['tasks', 'notes', 'kb', 'sessions', 'brain']
            : ['tasks'],
          spaces: spaces.map((s) => ({
            space_key: s.space_key,
            name: s.name,
            kind: s.kind,
            memory_count: s.memory_count ?? 0,
            candidate_count: s.candidate_count ?? 0,
            session_count: s.session_count ?? 0,
          })),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取大脑状态失败');
      }
    }
  );

  if (options.readOnly) {
    return;
  }

  // 5. 克制兜底写入：仅在用户明确要求记住时调用
  server.registerTool(
    'save_memory',
    {
      title: '显式保存一条长期记忆至 L5 中枢',
      description:
        '兜底写入工具：平时无需主动调用（NewMind 后台会自动从会话日志蒸馏记忆）；仅当用户在对话中明确要求「记住这件事/以后必须这样」时调用，将一条独立精炼的长期记忆存入第五层中枢大脑。严禁保存 API Key 或密码。',
      inputSchema: z.object({
        text: z.string().min(2).max(1200).describe('一条独立完整的长期记忆陈述'),
        kind: KIND_ENUM.optional().describe('记忆类型：profile / rule / preference / procedure / fact / reference / episode'),
        scope: z.enum(['global', 'project']).optional().describe('global 跨项目生效，project 仅归属指定项目'),
        space_key: z.string().optional().describe('归属空间 key（如 project:github.com/owner/repo，全局留空）'),
        why: z.string().optional().describe('为什么要记住它的简短原因'),
        tags: z.array(z.string()).optional().describe('检索标签'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const license = await getLicenseStatus();
        if (!license.active) {
          return failure('L5 中枢记忆属于 NewMind Pro 专业版功能，请先在设置中激活授权。');
        }
        const saved = await saveBrainMemory({
          text: args.text,
          kind: args.kind as MemoryKind | undefined,
          scope: args.scope as MemoryScope | undefined,
          spaceKey: args.space_key,
          why: args.why,
          tags: args.tags,
          origin: 'agent',
        });
        return jsonResult({
          action: saved.action,
          memory: {
            id: saved.memory.id,
            space_key: saved.memory.space_key,
            kind: saved.memory.kind,
            status: saved.memory.status,
            text: saved.memory.text,
          },
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '保存记忆失败');
      }
    }
  );

  // 6. 轻量沉淀至 L2 双链笔记
  server.registerTool(
    'capture_note',
    {
      title: '将调研或总结沉淀为 L2 双链笔记',
      description:
        '将结构化长文、技术调研、复盘或方案总结直接保存为 NewMind 第二层（L2）双链笔记，支持自动归入指定文件夹路径。',
      inputSchema: z.object({
        title: z.string().min(1).describe('笔记标题'),
        content: z.string().min(1).describe('Markdown 正文内容，可使用 [[双向链接]] 与 #标签'),
        folder_path: z.string().optional().describe('可选文件夹路径，如 "技术调研/架构"'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const license = await getLicenseStatus();
        if (!license.active) {
          return failure('L2 双链笔记属于 NewMind Pro 专业版功能，请先在设置中激活授权。');
        }
        let folderId: string | null = null;
        if (args.folder_path && args.folder_path.trim()) {
          const segments = args.folder_path
            .split('/')
            .map((s) => s.trim())
            .filter(Boolean);
          if (segments.length > 0) {
            folderId = await ensureFolderPath(segments);
          }
        }
        const note = await createNote({
          title: args.title,
          content: args.content,
          folder_id: folderId,
        });
        return jsonResult({
          id: note.id,
          title: note.title,
          folder_id: note.folder_id,
          updated_at: note.updated_at,
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '创建笔记失败');
      }
    }
  );

  // 7. 轻量 L1 待办管理
  server.registerTool(
    'manage_tasks',
    {
      title: '轻量管理 L1 待办任务',
      description:
        '对第一层（L1）待办执行高频操作：list 列出待办、create 新增一条待办、complete 标记完成或取消完成。',
      inputSchema: z.object({
        action: z.enum(['list', 'create', 'complete']).describe('执行动作'),
        text: z.string().optional().describe('create 时必填：待办内容'),
        date: z.string().optional().describe('日期，支持 今天/明天/昨天 或 YYYY-MM-DD'),
        tag: z.string().optional().describe('可选标签'),
        is_pinned: z.boolean().optional().describe('是否置顶'),
        task_id: z.string().optional().describe('complete 时必填：待办 ID'),
        completed: z.boolean().optional().describe('complete 时设置完成状态，默认 true'),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        if (args.action === 'list') {
          const tasks = await listTasks({
            date: args.date ? normalizeTaskDate(args.date) : undefined,
            completed: args.completed,
            limit: args.limit ?? 20,
          });
          return jsonResult({ count: tasks.length, tasks });
        }
        if (args.action === 'create') {
          if (!args.text?.trim()) return failure('create 操作必须提供 text');
          const created = await createTask({
            text: args.text.trim(),
            date: args.date ? normalizeTaskDate(args.date) : undefined,
            tag_text: args.tag,
            is_pinned: args.is_pinned,
          });
          return jsonResult({ created });
        }
        if (args.action === 'complete') {
          if (!args.task_id) return failure('complete 操作必须提供 task_id');
          const updated = await setTaskCompleted(args.task_id, args.completed ?? true);
          if (!updated) return failure('未找到对应待办');
          return jsonResult({ updated });
        }
        return failure('不支持的 action');
      } catch (err) {
        return failure(err instanceof Error ? err.message : '待办操作失败');
      }
    }
  );
}
