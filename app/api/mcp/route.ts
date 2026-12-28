import { createMcpHandler } from 'mcp-handler';
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from '@modelcontextprotocol/server';
import {
  buildNewMindMcpServer,
  MCP_INSTRUCTIONS_BY_PROFILE,
  MCP_SERVER_INFO,
  type McpBuildProfile,
} from '@/lib/mcp/server';
import {
  detectMcpClientFromRequest,
  runWithMcpClientContext,
} from '@/lib/mcp/client-context';
import { recordToolCall } from '@/lib/mcp/audit';
import { getBrainSettings } from '@/lib/brain/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function makeHandler(profile: McpBuildProfile) {
  return createMcpHandler(
    (server) => {
      buildNewMindMcpServer(server, profile);
    },
    {
      serverInfo: MCP_SERVER_INFO,
      instructions: MCP_INSTRUCTIONS_BY_PROFILE[profile],
      verboseLogs: false,
      onEvent: (event) => {
        if (event.type === 'ERROR') {
          console.error(`[mcp:${profile}] handler error:`, event.error);
        }
      },
    }
  );
}

const handlers: Record<McpBuildProfile, ReturnType<typeof createMcpHandler>> = {
  brain: makeHandler('brain'),
  readonly: makeHandler('readonly'),
};

function resolveProfile(request: Request): McpBuildProfile {
  try {
    const url = new URL(request.url);
    if (url.searchParams.get('mode')?.toLowerCase() === 'readonly') {
      return 'readonly';
    }
  } catch {}
  return 'brain';
}

/**
 * MCP 规范要求服务端自行校验 Host 与 Origin，防止恶意网页通过 DNS 重绑定访问本机服务。
 * 统一采用精简 7 工具模式；附加 ?mode=readonly 可切换为仅 4 个只读工具的安全端点。
 */
async function handle(request: Request): Promise<Response> {
  const rejected =
    hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
    originValidationResponse(request, localhostAllowedOrigins());

  if (rejected) return rejected;

  const clientName = detectMcpClientFromRequest(request);
  let settings: Awaited<ReturnType<typeof getBrainSettings>>;
  try {
    settings = await getBrainSettings();
  } catch (err) {
    console.error('[mcp] 读取权限策略失败，已按 Fail-Closed 拒绝请求:', err);
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'NewMind 权限策略读取失败，已出于安全原因拒绝访问。',
        },
        id: null,
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
  const policy = settings.access_policy;

  if (!policy.mcp_enabled) {
    void recordToolCall({
      tool_name: 'mcp_gate',
      args: { method: request.method },
      result_summary: {
        action_label: '已拦截（外部 AI 连接已暂停）',
        layers_hit: [],
        hit_count: 0,
        items: [],
      },
      ok: false,
      error: '你已暂停外部 AI 连接',
      duration_ms: 0,
      client_origin: clientName,
    });
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32003,
          message: 'NewMind 外部 AI 连接已暂停，请在 NewMind 的「AI 连接 → 访问权限」中重新开启。',
        },
        id: null,
      }),
      {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  let profile = resolveProfile(request);
  if (policy.write_mode === 'disabled') {
    profile = 'readonly';
  }
  let requestOrigin: string | undefined;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {}
  return runWithMcpClientContext({ clientName, requestOrigin }, () => handlers[profile](request));
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
