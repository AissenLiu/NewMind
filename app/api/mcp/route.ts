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

  const profile = resolveProfile(request);
  const clientName = detectMcpClientFromRequest(request);
  let requestOrigin: string | undefined;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {}
  return runWithMcpClientContext({ clientName, requestOrigin }, () => handlers[profile](request));
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
