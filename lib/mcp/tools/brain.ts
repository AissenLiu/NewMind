import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { getLicenseStatus } from '@/lib/license';
import { failure, jsonResult } from '@/lib/mcp/result';
import type { BrainLayer, MemoryKind, MemoryPrivacyLevel, MemoryScope } from '@/lib/brain/types';
import { listBrainProjects, saveBrainMemory } from '@/lib/brain/memory-service';
import { getLakeSyncStatus } from '@/lib/brain/lake-sync';
import { getPersonalWikiOverview } from '@/lib/brain/wiki-bridge';
import { isEngineWarm } from '@/lib/weknora/runtime';
import { resolveModelForScene } from '@/lib/models/registry';
import { getWorkingState, readContextItem, recallContext } from '@/lib/brain/recall';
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
 * 注册 NewMind One Brain 精简 MCP 核心工具集：
 * - readonly 模式：4 个只读工具（recall_context / read_item / get_working_state / brain_context）
 * - brain 标准模式：7 个核心工具（省 Token、不迷路，支持五层统一召回与按层精准定向）
 */
export function registerBrainCoreTools(
  server: McpServer,
  options: { readOnly?: boolean } = {}
) {
  // 1. 王牌统一窗口：跨五层联合召回
  server.registerTool(
    'recall_context',
    {
      title: '召回个人上下文（L1~L5 统一窗口）',
      description:
        'NewMind One Brain 的统一检索窗口。留空 layers 时自动并发召回并按权威度与项目相关性软加权精排；当需要只查某层时传入 layers 数组（tasks/notes/kb/sessions/brain）。',
      inputSchema: z.object({
        query: z.string().describe('要检索的问题、关键词或主题描述'),
        project: z
          .string()
          .optional()
          .describe('可选：当前项目名或本地目录路径（用于软加权优先命中当前项目记忆，防多项目串台）'),
        layers: z
          .array(LAYER_ENUM)
          .optional()
          .describe(
            '可选：显式指定只查哪些层（tasks=L1待办, notes=L2笔记, kb=L3资料库, sessions=L4会话, brain=L5长期记忆）'
          ),
        kinds: z
          .array(KIND_ENUM)
          .optional()
          .describe('可选：仅过滤 L5 长期记忆的特定类型（如 rule / episode / fact）'),
        include_wiki: z
          .boolean()
          .optional()
          .describe('可选：是否包含 L5 个人百科词条召回，默认 true'),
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
          kinds: args.kinds as MemoryKind[] | undefined,
          includeWiki: args.include_wiki,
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
        '根据 recall_context 返回的 layer 与 id，穿透直达对应层级读取完整内容（整篇 L2 双链笔记、L3 资料库分段原文、个人百科词条、脱敏后的 L4 会话轮次、L5 记忆详情或 L1 待办）。',
      inputSchema: z.object({
        layer: LAYER_ENUM.describe('目标层级：tasks / notes / kb / sessions / brain'),
        id: z.string().describe('recall_context 返回的条目 id'),
        page: z.number().int().min(1).optional().describe('可选：长文档分页页码'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        const detail = await readContextItem({
          layer: args.layer as BrainLayer,
          id: args.id,
          page: args.page,
        });
        return jsonResult(detail);
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取条目详情失败');
      }
    }
  );

  // 3. L1 实时工作态
  server.registerTool(
    'get_working_state',
    {
      title: '读取当前实时工作态（待办 + 剪切板 + 置顶红线）',
      description:
        '一键获取用户今天的日期、近期未完成待办、最近剪切板片段及当前项目的置顶红线规则。',
      inputSchema: z.object({
        project: z.string().optional().describe('可选：当前项目名或目录路径'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        return jsonResult(await getWorkingState({ project: args.project }));
      } catch (err) {
        return failure(err instanceof Error ? err.message : '获取实时工作态失败');
      }
    }
  );

  // 4. 查看 One Brain 状态与活跃项目列表
  server.registerTool(
    'brain_context',
    {
      title: '查看 NewMind 个人大脑与活跃项目状态',
      description: '返回当前激活状态、可用五层列表以及自动识别的活跃项目与记忆统计。',
      inputSchema: z.object({}),
      annotations: ANNOTATION_READ,
    },
    async () => {
      try {
        const license = await getLicenseStatus();
        const [projects, syncStatus, wikiOverview, embedModel] = license.active
          ? await Promise.all([
              listBrainProjects(),
              getLakeSyncStatus().catch(() => null),
              getPersonalWikiOverview().catch(() => null),
              resolveModelForScene('embedding').catch(() => null),
            ])
          : [[], null, null, null];

        return jsonResult({
          pro_active: license.active,
          available_layers: license.active
            ? ['brain', 'kb', 'notes', 'tasks', 'sessions']
            : ['tasks'],
          lake_health: {
            semantic_engine_warm: isEngineWarm(),
            embedding_configured: Boolean(embedModel),
            pending_sync_count: syncStatus
              ? syncStatus.pending + syncStatus.retryWait
              : 0,
            synced_memories: syncStatus?.syncedMemories ?? 0,
            synced_notes: syncStatus?.syncedNotes ?? 0,
            wiki_pages_count: wikiOverview?.pages.length ?? 0,
          },
          projects: projects.map((p) => ({
            project_key: p.project_key,
            name: p.name,
            memory_count: p.memory_count,
            candidate_count: p.candidate_count,
            session_count: p.session_count,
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

  // 5. 兜底显式写入 L5 原子记忆
  server.registerTool(
    'save_memory',
    {
      title: '保存一条长期原子记忆',
      description:
        '仅当用户明确要求「记住某条偏好/规则/架构决策」时调用。严禁写入 API Key / 密码等密钥。',
      inputSchema: z.object({
        text: z.string().min(4).max(1200).describe('简洁、独立、脱离开当前对话也能看懂的记忆内容'),
        kind: KIND_ENUM.optional().describe(
          '记忆类型：profile / rule / preference / procedure / fact / reference / episode'
        ),
        scope: z.enum(['global', 'project']).optional().describe('global=通用个人记忆，project=归属指定项目'),
        project: z.string().optional().describe('可选：归属项目标识或项目名（scope=project 时填写）'),
        why: z.string().max(400).optional().describe('可选：为什么记住这条的背景原因'),
        tags: z.array(z.string()).max(8).optional().describe('可选：主题标签'),
        privacy_level: z
          .enum(['normal', 'local_only'])
          .optional()
          .describe('local_only 表示仅留本地 FTS5 索引，绝不上云向量化'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const license = await getLicenseStatus();
        if (!license.active) {
          return failure('写入长期记忆需要激活 NewMind Pro 专业版授权');
        }
        const projectKey =
          args.scope === 'global' || !args.project ? '' : args.project.trim();
        const saved = await saveBrainMemory({
          text: args.text,
          kind: args.kind as MemoryKind | undefined,
          scope: (args.scope as MemoryScope | undefined) ?? (projectKey ? 'project' : 'global'),
          projectKey,
          why: args.why,
          tags: args.tags,
          privacyLevel: args.privacy_level as MemoryPrivacyLevel | undefined,
          origin: 'agent',
          status: 'active',
        });
        return jsonResult({
          action: saved.action,
          memory: {
            id: saved.memory.id,
            project_key: saved.memory.project_key,
            project_name: saved.memory.project_name || '通用',
            kind: saved.memory.kind,
            status: saved.memory.status,
            text: saved.memory.text,
          },
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '保存长期记忆失败');
      }
    }
  );

  // 6. 沉淀长文至 L2 双链笔记
  server.registerTool(
    'capture_note',
    {
      title: '沉淀一篇 L2 双链笔记',
      description:
        '当用户要求把调研结论、方案设计、排错复盘等长内容沉淀为结构化笔记时调用，支持 Markdown 与 [[双向链接]]。',
      inputSchema: z.object({
        title: z.string().min(1).max(160).describe('笔记标题'),
        content: z.string().describe('Markdown 正文'),
        folder: z.string().optional().describe('可选：文件夹路径，例如 "技术方案/NewMind"'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const license = await getLicenseStatus();
        if (!license.active) {
          return failure('创建双链笔记需要激活 NewMind Pro 专业版授权');
        }
        let folderId: string | null = null;
        if (args.folder && args.folder.trim()) {
          const segments = args.folder
            .split('/')
            .map((s) => s.trim())
            .filter(Boolean);
          if (segments.length > 0) {
            folderId = await ensureFolderPath(segments);
          }
        }
        const note = await createNote({
          title: args.title.trim(),
          content: args.content,
          folder_id: folderId,
        });
        return jsonResult({
          id: note.id,
          title: note.title,
          folder_id: note.folder_id,
          word_count: note.word_count,
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '创建笔记失败');
      }
    }
  );

  // 7. 轻量操作 L1 待办
  server.registerTool(
    'manage_tasks',
    {
      title: '轻量管理 L1 今日待办',
      description: '支持新增待办、标记完成/取消完成或查看今日未完成清单。',
      inputSchema: z.object({
        action: z.enum(['list', 'create', 'complete', 'uncomplete']).describe('操作类型'),
        text: z.string().optional().describe('action=create 时的待办内容'),
        date: z.string().optional().describe('可选：YYYY-MM-DD 或「今日」，默认今天'),
        tag: z.string().optional().describe('可选：标签文本'),
        task_id: z.string().optional().describe('action=complete/uncomplete 时的待办 ID'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        if (args.action === 'list') {
          const tasks = await listTasks({ completed: false, limit: 25 });
          return jsonResult({
            total: tasks.length,
            tasks: tasks.map((t) => ({
              id: t.id,
              text: t.text,
              date: t.date,
              is_pinned: t.is_pinned,
              tag: t.tag_text,
            })),
          });
        }
        if (args.action === 'create') {
          if (!args.text || !args.text.trim()) {
            return failure('创建待办必须提供 text 内容');
          }
          const created = await createTask({
            text: args.text.trim(),
            date: args.date ? normalizeTaskDate(args.date) : undefined,
            tag_text: args.tag?.trim() || null,
          });
          return jsonResult({ created });
        }
        if (!args.task_id) {
          return failure('切换待办状态必须提供 task_id');
        }
        const updated = await setTaskCompleted(args.task_id, args.action === 'complete');
        if (!updated) return failure('未找到对应待办');
        return jsonResult({ updated });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '操作待办失败');
      }
    }
  );
}
