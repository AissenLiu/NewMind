import type { McpServer } from '@modelcontextprotocol/server';
import { recordToolCall } from '@/lib/mcp/audit';
import { registerClipboardTools } from '@/lib/mcp/tools/clipboard';
import { registerCommandTools } from '@/lib/mcp/tools/commands';
import { registerCountdownTools } from '@/lib/mcp/tools/countdowns';
import { registerKnowledgeTools } from '@/lib/mcp/tools/knowledge';
import { registerMemoTools } from '@/lib/mcp/tools/memos';
import { registerNoteTools } from '@/lib/mcp/tools/notes';
import { registerPomodoroTools } from '@/lib/mcp/tools/pomodoro';
import { registerStatsTools } from '@/lib/mcp/tools/stats';
import { registerSettingsTools } from '@/lib/mcp/tools/settings';
import { registerTaskTools } from '@/lib/mcp/tools/tasks';

export const MCP_SERVER_INFO = {
  name: 'newmind',
  version: '2.0.0',
};

export const MCP_INSTRUCTIONS = [
  'NewMind（你的本地 AI 第二大脑与个人上下文湖）的 MCP 服务。',
  '可以读写待办、双链笔记（含文件夹/标签/双链/日记，兼容旧备忘录接口）、本地 AI 知识库（基于 WeKnora Lite 引擎，支持混合检索、自动 Wiki 图谱、分段读原文及对可写库沉淀文本/网页/文件与打标签）、倒计时、番茄钟设置与统计、快捷指令和剪切板历史。',
  '知识库受每库独立权限控制（private/readonly/readwrite），且不提供删除类工具。',
  '日期字段支持「今天 / 明天 / 昨天」或 2026-09-12 这类写法。',
  '删除类操作不可撤销，执行前请与用户确认。',
].join('\n');

type ToolHandler = (args: never, extra: never) => Promise<unknown>;

/**
 * 给 registerTool 统一套一层审计。
 *
 * 不用 handler 的 onEvent 是因为它的 REQUEST_COMPLETED 事件只带
 * method / duration / status，拿不到具体是哪个工具、传了什么参数，
 * 无法满足「谁在什么时候删了什么」的追溯诉求。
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
        void recordToolCall({
          tool_name: name,
          args,
          ok: !isError,
          error: isError ? 'tool returned isError' : null,
          duration_ms: Date.now() - started,
        });
        return result;
      } catch (error) {
        void recordToolCall({
          tool_name: name,
          args,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          duration_ms: Date.now() - started,
        });
        throw error;
      }
    });
}

/** 把所有领域的工具注册到一个 MCP Server 实例上。 */
export function buildTodoMcpServer(server: McpServer) {
  instrumentToolAudit(server);

  registerTaskTools(server);
  registerNoteTools(server);
  registerKnowledgeTools(server);
  registerMemoTools(server);
  registerCountdownTools(server);
  registerPomodoroTools(server);
  registerStatsTools(server);
  registerCommandTools(server);
  registerClipboardTools(server);
  registerSettingsTools(server);
}
