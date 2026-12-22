import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import {
  applyClaudeHookChange,
  applyClientMcpChange,
  listClientInstallStatuses,
  previewClaudeHookChange,
  previewClientMcpChange,
  type InstallableClientId,
} from '@/lib/brain/client-installer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_CLIENTS = new Set<InstallableClientId>([
  'claude_code',
  'cursor',
  'antigravity',
  'codex',
]);

function resolveOrigin(request: Request, explicitOrigin?: unknown): string {
  if (typeof explicitOrigin === 'string' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(explicitOrigin.trim())) {
    return explicitOrigin.trim();
  }
  const url = new URL(request.url);
  return url.origin;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const readonly = url.searchParams.get('readonly') === '1';
    const origin = resolveOrigin(request, url.searchParams.get('origin'));
    const clients = listClientInstallStatuses(origin, readonly);
    return NextResponse.json({ origin, clients });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '探测本机 AI 客户端失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }

    const body = await request.json();
    const action = String(body?.action || '');
    const origin = resolveOrigin(request, body?.origin);
    const readonly = Boolean(body?.readonly);

    if (action === 'preview_mcp' || action === 'install_mcp' || action === 'uninstall_mcp') {
      const clientId = String(body?.clientId || '') as InstallableClientId;
      if (!VALID_CLIENTS.has(clientId)) {
        return NextResponse.json({ error: '不支持的客户端类型' }, { status: 400 });
      }
      const op: 'install' | 'uninstall' =
        action === 'uninstall_mcp' || body?.op === 'uninstall' ? 'uninstall' : 'install';

      if (action === 'preview_mcp') {
        const preview = previewClientMcpChange({
          clientId,
          baseOrigin: origin,
          readonly,
          action: op,
        });
        return NextResponse.json(preview);
      }

      const client = applyClientMcpChange({
        clientId,
        baseOrigin: origin,
        readonly,
        action: op,
      });
      return NextResponse.json({ client });
    }

    if (action === 'preview_hook' || action === 'install_hook' || action === 'uninstall_hook') {
      const op: 'install' | 'uninstall' =
        action === 'uninstall_hook' || body?.op === 'uninstall' ? 'uninstall' : 'install';
      if (action === 'preview_hook') {
        return NextResponse.json(previewClaudeHookChange({ baseOrigin: origin, action: op }));
      }
      return NextResponse.json(applyClaudeHookChange({ baseOrigin: origin, action: op }));
    }

    return NextResponse.json({ error: '不支持的操作' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '配置写入失败' },
      { status: 400 }
    );
  }
}
