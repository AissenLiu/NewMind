import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { getLicenseStatus } from '@/lib/license';
import { failure, jsonResult } from '@/lib/mcp/result';
import type { AgentSourceType, BrainLayer } from '@/lib/brain/types';
import { listBrainProjects } from '@/lib/brain/sessions/project';
import { getLakeSyncStatus } from '@/lib/brain/lake-sync';
import { isEngineWarm } from '@/lib/weknora/runtime';
import { resolveModelForScene } from '@/lib/models/registry';
import { getWorkingState, readContextItem, recallContext } from '@/lib/brain/recall';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  isLayerAllowed,
  isProjectAllowed,
  LAYER_DISPLAY_NAME,
} from '@/lib/brain/access';
import { redactForMcpEgress } from '@/lib/brain/privacy';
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

const LAYER_ENUM = z.enum(['tasks', 'notes', 'kb', 'sessions', 'ideas']);
const ACTIVE_SOURCE_LAYERS: BrainLayer[] = ['tasks', 'notes', 'kb', 'sessions', 'ideas'];

const AGENT_ENUM = z.enum([
  'claude_code',
  'claude_desktop',
  'cursor',
  'antigravity',
  'antigravity_cli',
  'codex',
  'workbuddy',
  'workbuddy_ai',
  'codebuddy',
  'zcode',
  't3_code',
  'deepseek_harness',
  'kimi',
  'qoder',
  'qoder_cn',
  'pi',
  'droid',
  'opencode',
  'cline',
  'web_import',
]);

/**
 * 注册 NewMind 精简 MCP 核心工具集：
 * - readonly 模式：4 个只读工具（recall_context / read_item / get_working_state / brain_context）
 * - brain 标准模式：6 个核心工具（支持 4 个数据源统一召回与按层定向）
 */
export function registerBrainCoreTools(
  server: McpServer,
  options: { readOnly?: boolean } = {}
) {
  // 1. 统一检索窗口：跨 4 个数据源联合召回（支持关键词/语义搜索，也支持按日期/Agent/来源过滤）
  server.registerTool(
    'recall_context',
    {
      title: '搜索全部本地资料（AI 对话 / 笔记 / 知识库 / 待办）',
      description:
        '统一搜索入口：支持关键词或语义搜索，也支持按 date_from/date_to 日期范围与 agent_type 工具筛选（按日期或工具查历史时 query 可留空）。如需查看完整内容或完整对话记录，用返回的 layer 与 id 调用 read_item，并附带 open_url 方便用户打开。',
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .default('')
          .describe('要搜索的问题或关键词（按日期范围或 agent_type 查询时可留空）'),
        project: z
          .string()
          .optional()
          .describe('可选：当前项目名或本地目录路径（优先匹配当前项目的对话与资料）'),
        layers: z
          .array(LAYER_ENUM)
          .optional()
          .describe(
            '可选：指定只查哪些来源（sessions=AI对话, notes=笔记, kb=知识库, tasks=待办, ideas=灵感白板）'
          ),
        date_from: z
          .string()
          .optional()
          .describe('可选：起始日期 YYYY-MM-DD（含当日），适合回答「上周/某天做了啥、聊了啥」'),
        date_to: z
          .string()
          .optional()
          .describe('可选：结束日期 YYYY-MM-DD（含当日）'),
        agent_type: AGENT_ENUM.optional().describe(
          '可选：仅筛选特定 AI 工具的历史对话（如 claude_code / cursor / antigravity / codex / workbuddy）'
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
          dateFrom: args.date_from,
          dateTo: args.date_to,
          agentType: args.agent_type as AgentSourceType | undefined,
          mode: args.mode,
          limit: args.limit,
          enforceAccessPolicy: true,
        });
        return jsonResult(res);
      } catch (err) {
        return failure(err instanceof Error ? err.message : '搜索本地资料失败');
      }
    }
  );

  // 2. 查看单条搜索结果的完整正文
  server.registerTool(
    'read_item',
    {
      title: '查看完整内容',
      description:
        '根据 recall_context 返回的 layer 与 id 读取完整内容：整篇笔记、知识库文档正文分页、已做隐私保护的 AI 对话完整记录或待办详情，并返回打开链接 open_url。',
      inputSchema: z.object({
        layer: LAYER_ENUM.describe('目标来源：tasks / notes / kb / sessions / ideas'),
        id: z.string().describe('recall_context 返回的条目 id'),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('可选：长文档或长 AI 对话的分页页码（从 1 开始）'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        const detail = await readContextItem({
          layer: args.layer as BrainLayer,
          id: args.id,
          page: args.page,
          enforceAccessPolicy: true,
        });
        return jsonResult(detail);
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取条目详情失败');
      }
    }
  );

  // 3. 当前工作概览
  server.registerTool(
    'get_working_state',
    {
      title: '查看当前工作（待办 + 置顶笔记 + 灵感白板 + 近期 AI 对话）',
      description:
        '获取用户今天的日期、近期未完成待办、置顶笔记、置顶灵感白板（手绘 / 思维）及最近的 AI 对话摘要，方便快速了解手头正在做的事。',
      inputSchema: z.object({
        project: z.string().optional().describe('可选：当前项目名或目录路径'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        return jsonResult(
          await getWorkingState({ project: args.project, enforceAccessPolicy: true })
        );
      } catch (err) {
        return failure(err instanceof Error ? err.message : '获取当前工作概览失败');
      }
    }
  );

  // 4. 查看资料与项目概览
  server.registerTool(
    'brain_context',
    {
      title: '查看资料与项目概览',
      description: '返回当前可用资料来源、访问权限设置，以及自动识别的项目与 AI 对话统计。',
      inputSchema: z.object({}),
      annotations: ANNOTATION_READ,
    },
    async () => {
      try {
        const [license, settings] = await Promise.all([
          getLicenseStatus(),
          getBrainSettings(),
        ]);
        const policy = settings.access_policy;
        if (!policy.mcp_enabled) {
          return failure('已暂停外部 AI 访问，请先在「上下文 → 权限与隐私」中恢复开启');
        }
        const sessionsAllowed = license.active && isLayerAllowed('sessions', policy);
        const [projects, syncStatus, embedModel] = license.active
          ? await Promise.all([
              sessionsAllowed ? listBrainProjects() : Promise.resolve([]),
              getLakeSyncStatus().catch(() => null),
              resolveModelForScene('embedding').catch(() => null),
            ])
          : [[], null, null];

        const baseLayers: BrainLayer[] = license.active ? ACTIVE_SOURCE_LAYERS : ['tasks'];
        const allowedLayers = baseLayers.filter((l) => isLayerAllowed(l, policy));
        const visibleProjects = sessionsAllowed
          ? projects.filter((p) => isProjectAllowed(p.project_key, policy))
          : [];

        return jsonResult({
          pro_active: license.active,
          available_layers: allowedLayers,
          access_policy: {
            write_mode: policy.write_mode,
            project_scope_mode: policy.project_scope_mode,
            egress_redact_enabled: policy.egress_redact_enabled,
          },
          index_health: {
            fts5_fulltext_ready: true,
            semantic_engine_warm: isEngineWarm(),
            embedding_configured: Boolean(embedModel),
            pending_sync_count: syncStatus
              ? syncStatus.pending + syncStatus.retryWait
              : 0,
            synced_notes: syncStatus?.syncedNotes ?? 0,
          },
          projects: visibleProjects.map((p) => ({
            project_key: p.project_key,
            name: p.name,
            session_count: p.session_count,
          })),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取资料概览失败');
      }
    }
  );

  if (options.readOnly) {
    return;
  }

  // 5. 保存为笔记
  server.registerTool(
    'capture_note',
    {
      title: '保存为笔记',
      description:
        '将整理好的调研结论、方案或复盘直接保存为工作台笔记，支持自动归入指定文件夹。',
      inputSchema: z.object({
        title: z.string().min(1).max(160).describe('笔记标题'),
        content: z.string().describe('笔记正文'),
        folder: z.string().optional().describe('可选：文件夹路径，例如 "工作项目/方案"'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const [license, settings] = await Promise.all([
          getLicenseStatus(),
          getBrainSettings(),
        ]);
        if (!license.active) {
          return failure('创建笔记需要开通 NewMind Pro');
        }
        const policy = settings.access_policy;
        if (!policy.mcp_enabled || policy.write_mode !== 'full') {
          return failure(
            !policy.mcp_enabled
              ? '已暂停外部 AI 访问，请先在「上下文 → 权限与隐私」中恢复开启'
              : '当前为仅允许读取模式，不允许外部 AI 创建笔记'
          );
        }
        if (!isLayerAllowed('notes', policy)) {
          return failure(`你已关闭「${LAYER_DISPLAY_NAME.notes}」的外部 AI 访问权限`);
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

  // 6. 管理待办
  server.registerTool(
    'manage_tasks',
    {
      title: '管理待办',
      description: '支持新增待办、标记完成/取消完成或查看未完成待办列表。',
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
        const settings = await getBrainSettings();
        const policy = settings.access_policy;
        if (!policy.mcp_enabled) {
          return failure('已暂停外部 AI 访问，请先在「上下文 → 权限与隐私」中恢复开启');
        }
        if (!isLayerAllowed('tasks', policy)) {
          return failure(`你已关闭「${LAYER_DISPLAY_NAME.tasks}」的外部 AI 访问权限`);
        }
        const redactOut = (text: string) =>
          redactForMcpEgress(text, {
            policy,
            privacyRules: settings.privacy_rules,
            privacyRedactEnabled: settings.privacy_redact_enabled,
          }).text;
        const sanitizeTask = (t: Awaited<ReturnType<typeof createTask>>) => ({
          ...t,
          text: redactOut(t.text),
          notes: t.notes ? redactOut(t.notes) : '',
          subtasks: t.subtasks.map((s) => ({ ...s, text: redactOut(s.text) })),
        });

        if (args.action === 'list') {
          const tasks = await listTasks({ completed: false, limit: 25 });
          return jsonResult({
            total: tasks.length,
            tasks: tasks.map((t) => ({
              id: t.id,
              text: redactOut(t.text),
              date: t.date,
              is_pinned: t.is_pinned,
              tag: t.tag_text,
            })),
          });
        }
        if (policy.write_mode !== 'full') {
          return failure('当前为仅允许读取模式，不允许外部 AI 修改待办');
        }
        if (args.action === 'create') {
          if (!args.text || !args.text.trim()) {
            return failure('请输入待办内容');
          }
          const created = await createTask({
            text: args.text.trim(),
            date: args.date ? normalizeTaskDate(args.date) : undefined,
            tag_text: args.tag?.trim() || null,
          });
          return jsonResult({ created: sanitizeTask(created) });
        }
        if (!args.task_id) {
          return failure('未指定要更新的待办');
        }
        const updated = await setTaskCompleted(args.task_id, args.action === 'complete');
        if (!updated) return failure('未找到对应待办');
        return jsonResult({ updated: sanitizeTask(updated) });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '操作待办失败');
      }
    }
  );
}
