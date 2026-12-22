import { AsyncLocalStorage } from 'node:async_hooks';

export interface McpRequestContext {
  clientName: string;
  requestOrigin?: string;
}

const storage = new AsyncLocalStorage<McpRequestContext>();

export function detectMcpClientFromRequest(request: Request): string {
  try {
    const url = new URL(request.url);
    const param = url.searchParams.get('client')?.trim();
    if (param) return normalizeClientLabel(param);
  } catch {}

  const customHeader =
    request.headers.get('x-mcp-client') ||
    request.headers.get('x-client-name') ||
    '';
  if (customHeader.trim()) {
    return normalizeClientLabel(customHeader);
  }

  const ua = (request.headers.get('user-agent') || '').toLowerCase();
  if (ua.includes('claude')) return 'Claude Code';
  if (ua.includes('cursor')) return 'Cursor';
  if (ua.includes('antigravity') || ua.includes('agy')) return 'Antigravity';
  if (ua.includes('codex')) return 'Codex CLI';
  if (ua.includes('workbuddy')) return 'WorkBuddy';
  if (ua.includes('codebuddy')) return 'CodeBuddy';
  if (ua.includes('opencode')) return 'OpenCode';
  if (ua.includes('cline') || ua.includes('roo')) return 'Cline';
  if (ua.includes('windsurf')) return 'Windsurf';
  if (ua.includes('cherry')) return 'Cherry Studio';
  if (ua.includes('trae')) return 'Trae';
  if (ua.includes('mcp-remote')) return 'MCP Remote';

  return 'MCP Client';
}

function normalizeClientLabel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('claude')) return 'Claude Code';
  if (lower.includes('cursor')) return 'Cursor';
  if (lower.includes('antigravity') || lower === 'agy') return 'Antigravity';
  if (lower.includes('codex')) return 'Codex CLI';
  if (lower.includes('workbuddy')) return 'WorkBuddy';
  if (lower.includes('codebuddy')) return 'CodeBuddy';
  if (lower.includes('opencode')) return 'OpenCode';
  if (lower.includes('cline') || lower.includes('roo')) return 'Cline';
  if (lower.includes('windsurf')) return 'Windsurf';
  if (lower.includes('cherry')) return 'Cherry Studio';
  if (lower.includes('trae')) return 'Trae';
  return raw.trim().slice(0, 32);
}

export function runWithMcpClientContext<T>(
  ctx: McpRequestContext,
  fn: () => Promise<T>
): Promise<T> {
  return storage.run(ctx, fn);
}

export function getCurrentMcpClient(): string | null {
  return storage.getStore()?.clientName ?? null;
}

export function getCurrentMcpOrigin(): string {
  const fromStore = storage.getStore()?.requestOrigin;
  if (fromStore) return fromStore.replace(/\/+$/, '');
  const envOrigin = process.env.NEWMIND_APP_ORIGIN?.trim();
  if (envOrigin) return envOrigin.replace(/\/+$/, '');
  const port = process.env.PORT?.trim() || '38749';
  return `http://127.0.0.1:${port}`;
}
