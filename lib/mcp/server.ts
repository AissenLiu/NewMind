import type { McpServer } from '@modelcontextprotocol/server';
import { extractToolTraceSummary, recordToolCall } from '@/lib/mcp/audit';
import { getCurrentMcpClient } from '@/lib/mcp/client-context';
import { registerBrainCoreTools } from '@/lib/mcp/tools/brain';
import { registerIdeaBoardMcpTools } from '@/lib/mcp/tools/ideas';

export type McpBuildProfile = 'brain' | 'readonly';

export const MCP_SERVER_INFO = {
  name: 'newmind',
  version: '3.0.0',
};

export const MCP_INSTRUCTIONS_BY_PROFILE: Record<McpBuildProfile, string> = {
  brain: [
    'NewMind 本地个人资料 MCP 服务，整合本机待办、笔记、知识库、历史 AI 对话以及灵感白板（手绘 + 思维）。',
    '1. 查找资料请调用 recall_context：支持关键词/语义搜索，也支持 date_from/date_to 日期筛选与 agent_type 工具筛选（layers 可选 tasks / notes / kb / sessions / ideas）。',
    '2. 查看完整内容：当用户需要笔记全文、知识库文档正文、AI 对话完整记录或灵感白板详情时，用返回结果的 layer 与 id 调用 read_item 读取。',
    '3. 引用具体内容时尽量附上返回结果中的 open_url，方便用户直接打开查看。',
    '4. 注意每条结果的 freshness（fresh / aging / stale）与 updated_at：存在冲突时优先采信较新的记录；若依赖较早内容请提示用户核实。',
    '5. 当用户希望沉淀结论时，可调用 capture_note 保存为笔记或 manage_tasks 管理待办。',
    '6. 灵感白板读写：调用 read_idea_board 列出/读取手绘（sketch）与思维（diagram）白板；调用 write_sketch_board 创建/覆盖/追加手绘白板；调用 write_diagram_board 创建/覆盖 XML/增量修改思维图表。',
  ].join('\n'),
  readonly: [
    'NewMind 本地个人资料 MCP 服务（只读模式）：开放 recall_context、read_item、get_working_state、brain_context 与 read_idea_board，支持搜索并查看待办、笔记、知识库、历史 AI 对话和灵感白板（手绘/思维），不会修改任何数据。',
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

/** 构建 NewMind MCP Server 实例（含灵感白板手绘/思维读写工具；readonly 仅注册只读工具） */
export function buildNewMindMcpServer(
  server: McpServer,
  profile: McpBuildProfile = 'brain'
) {
  instrumentToolAudit(server);
  registerBrainCoreTools(server, { readOnly: profile === 'readonly' });
  registerIdeaBoardMcpTools(server, { readOnly: profile === 'readonly' });
}
