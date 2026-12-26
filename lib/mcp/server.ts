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
    'NewMind 本地个人资料 MCP 服务（6 个核心工具），整合本机待办、笔记、知识库与历史 AI 对话。',
    '1. 查找资料请调用 recall_context：支持关键词/语义搜索，也支持 date_from/date_to 日期筛选与 agent_type 工具筛选（按日期或工具查历史时 query 可留空）。',
    '2. 查看完整内容：当用户需要笔记全文、知识库文档正文或某段 AI 对话的完整记录时，用返回结果的 layer 与 id 调用 read_item 读取。',
    '3. 引用具体笔记、知识库文档、待办或历史对话时，尽量附上返回结果中的 open_url，方便用户直接打开查看。',
    '4. 注意每条结果的 freshness（fresh / aging / stale）与 updated_at：存在冲突时优先采信较新的记录；若依赖较早内容请提示用户核实。',
    '5. 当用户希望把重要结论、规范或复盘保存下来时，可调用 capture_note 保存为笔记或 manage_tasks 管理待办。',
  ].join('\n'),
  readonly: [
    'NewMind 本地个人资料 MCP 服务（只读模式）：开放 recall_context、read_item、get_working_state 与 brain_context，支持搜索并查看待办、笔记、知识库与历史 AI 对话，不会修改任何数据。',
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
          error: isError ? '访问未成功' : null,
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

/** 构建精简版 NewMind MCP Server 实例（6 个核心工具，或 readonly 4 只读工具） */
export function buildNewMindMcpServer(
  server: McpServer,
  profile: McpBuildProfile = 'brain'
) {
  instrumentToolAudit(server);
  registerBrainCoreTools(server, { readOnly: profile === 'readonly' });
}
