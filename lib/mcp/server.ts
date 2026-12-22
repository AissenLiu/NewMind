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
    'NewMind v3.0（本地个人 Context Lake）统一精简 MCP 窗口（7 个核心工具）。',
    '内部整合待办工作态、个人笔记、本地知识库、AI 会话记录与 Context Lake 长期记忆/技能（全局 + 项目空间）。',
    '遇到个人偏好、项目经验、外部规章或历史决策时，直接调用 recall_context（留空 layers 自动跨源路由，传入 layers 可精准定向指定来源）；需要原文详情时调 read_item；了解此刻手头任务时调 get_working_state。',
    '平时无需主动调用 save_memory（NewMind 后台会自动四源增量入库），仅在用户明确要求「记住」时再调用。',
  ].join('\n'),
  readonly: [
    'NewMind v3.0（只读上下文模式）：仅开放 recall_context、read_item、get_working_state 与 brain_context 四个只读工具，绝不修改任何用户数据。',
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
