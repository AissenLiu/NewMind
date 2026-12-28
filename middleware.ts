import { NextRequest, NextResponse } from 'next/server';

const ALLOWED_LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const ALLOWED_TAURI_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end === -1 ? '' : trimmed.slice(0, end + 1);
  }
  const colonIdx = trimmed.indexOf(':');
  return colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx);
}

function isAllowedOrigin(originHeader: string, requestHost: string): boolean {
  const trimmed = originHeader.trim();
  if (!trimmed || trimmed === 'null') return false;
  if (ALLOWED_TAURI_ORIGINS.has(trimmed.toLowerCase())) return true;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const originHostname = parsed.hostname.toLowerCase();
    if (!ALLOWED_LOCAL_HOSTNAMES.has(originHostname)) {
      return false;
    }
    // 要求与当前请求的 Host:Port 一致，防止本机其他端口上的恶意服务跨源调用
    if (requestHost && parsed.host.toLowerCase() !== requestHost.toLowerCase()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 全局本地 API 防护中间件：
 * 1. Host 白名单校验（防 DNS Rebinding）
 * 2. Origin / Sec-Fetch-Site 同源校验（防恶意网页通过 no-cors / 简单表单发起本地 CSRF）
 * 3. 写请求拒绝 text/plain 与 x-www-form-urlencoded 简单跨站负载
 *
 * 外部非浏览器 MCP 客户端（Claude Desktop / Cursor / CLI）不发送 Origin / Sec-Fetch-Site，
 * 仅凭本机 Host 头即可正常访问 /api/mcp。
 */
export function middleware(req: NextRequest) {
  const rawHost = req.headers.get('host') || '';
  const hostname = extractHostname(rawHost);

  if (!ALLOWED_LOCAL_HOSTNAMES.has(hostname)) {
    return NextResponse.json({ error: 'Forbidden host' }, { status: 403 });
  }

  const origin = req.headers.get('origin');
  if (origin !== null && !isAllowedOrigin(origin, rawHost.trim())) {
    return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 });
  }

  const secFetchSite = req.headers.get('sec-fetch-site')?.toLowerCase();
  if (secFetchSite) {
    if (MUTATING_METHODS.has(req.method)) {
      if (secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        return NextResponse.json({ error: 'Cross-site mutation blocked' }, { status: 403 });
      }
    } else if (secFetchSite === 'cross-site') {
      return NextResponse.json({ error: 'Cross-site request blocked' }, { status: 403 });
    }
  }

  if (
    MUTATING_METHODS.has(req.method) &&
    origin !== null &&
    !req.nextUrl.pathname.startsWith('/api/mcp')
  ) {
    const contentType = (req.headers.get('content-type') || '').toLowerCase();
    if (
      contentType.startsWith('text/plain') ||
      contentType.startsWith('application/x-www-form-urlencoded')
    ) {
      return NextResponse.json({ error: 'Unsupported Content-Type' }, { status: 415 });
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/api/:path*'],
};
