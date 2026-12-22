import type { McpServer } from '@modelcontextprotocol/server';
import { extractToolTraceSummary, recordToolCall } from '@/lib/mcp/audit';
import { getCurrentMcpClient } from '@/lib/mcp/client-context';
import { registerBrainCoreTools } from '@/lib/mcp/tools/brain';

export type McpBuildProfile = 'brain' | 'readonly';

export const MCP_SERVER_INFO = {
  name: 'newmind',
  version: '3.0.0',
};

export const MCP_INSTRUCTIONS_BY_PROFILE: Record<McpBuildProfile, string> = {
  brain: [
    'NewMind 本地个人上下文中心 MCP（7 个核心工具）。整合待办、个人笔记、本地知识库、本机 AI 对话记录与长期记忆。',
    '1. 检索上下文调用 recall_context：支持模糊关键词/语义搜索，也支持 date_from/date_to 日期筛选与 agent_type 客户端筛选（按日期或客户端查历史时 query 可留空）。',
    '2. 顺藤摸瓜看原文：当用户问及笔记原文、知识库具体文档、完整对话内容，或某条记忆带有 citation.origin_layer / origin_ref_id 时，继续调用 read_item 读取完整原文。',
    '3. 引用具体笔记、知识库文档、待办或历史对话时，尽量把返回结果中的 open_url 附给用户，方便一键在 NewMind 中打开查看。',
    '4. 平时无需主动调用 save_memory（后台会自动同步提炼），仅在用户明确要求「记住」时调用。',
  ].join('\n'),
  readonly: [
    'NewMind 本地个人上下文中心 MCP（只读模式）：开放 recall_context、read_item、get_working_state 与 brain_context，支持跨源模糊/精准检索与原文溯源，绝不修改任何用户数据。',
  ].join('\n'),
};

export const MCP_INSTRUCTIONS = MCP_INSTRUCTIONS_BY_PROFILE.brain;

type ToolHandler = (args: never, extra: never) => Promise<unknown>;

/**
 * 给 registerTool 统一套一层审计与知识路由追踪。
 */
function instrumentToolAudit(server: McpServer) {
  const originalRegisterTool = server.registerTool.bind(server) as (
    name: string,
    config: unknown,
    handler: ToolHandler
  ) => unknown;

  (server as unknown as { registerTool: unknown }).registerTool = (
    name: string,
    config: unknown,
    handler: ToolHandler
  ) =>
    originalRegisterTool(name, config, async (args, extra) => {
      const started = Date.now();
      try {
        const result = await handler(args, extra);
        const isError = Boolean(
          result && typeof result === 'object' && (result as { isError?: boolean }).isError
        );
        const summary = extractToolTraceSummary(name, args, result, isError);
        void recordToolCall({
          tool_name: name,
          args,
          result_summary: summary,
          ok: !isError,
          error: isError ? 'tool returned isError' : null,
          duration_ms: Date.now() - started,
          client_origin: getCurrentMcpClient(),
        });
        return result;
      } catch (error) {
        const summary = extractToolTraceSummary(name, args, null, true);
        void recordToolCall({
          tool_name: name,
          args,
          result_summary: summary,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          duration_ms: Date.now() - started,
          client_origin: getCurrentMcpClient(),
        });
        throw error;
      }
    });
}

/** 构建精简版 NewMind MCP Server 实例（7 核心工具，或 readonly 4 只读工具） */
export function buildNewMindMcpServer(
  server: McpServer,
  profile: McpBuildProfile = 'brain'
) {
  instrumentToolAudit(server);
  registerBrainCoreTools(server, { readOnly: profile === 'readonly' });
}

/** 兼容旧函数名 */
export function buildTodoMcpServer(server: McpServer) {
  buildNewMindMcpServer(server, 'brain');
}
