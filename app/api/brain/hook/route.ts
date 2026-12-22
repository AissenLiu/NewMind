import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { handleAgentSessionHook } from '@/lib/brain/distiller';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isLocalHostRequest(request: Request): boolean {
  const host = (request.headers.get('host') || '').toLowerCase().split(':')[0];
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * 供 Claude Code (Stop / SessionEnd Hook) 等外部本地 Agent 触发的极轻信号端点：
 * 只接收本地回环信号，拉取原生会话增量并异步/即时执行蒸馏，保持严格读写分离。
 */
export async function POST(request: Request) {
  if (!isLocalHostRequest(request)) {
    return NextResponse.json({ error: '仅允许本机回环调用' }, { status: 403 });
  }

  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ ok: false, skipped: 'pro_required' }, { status: 200 });
    }

    const body = await request.json().catch(() => ({}));
    const result = await handleAgentSessionHook({
      agent: typeof body?.agent === 'string' ? body.agent : undefined,
      cwd: typeof body?.cwd === 'string' ? body.cwd : undefined,
      session_id: typeof body?.session_id === 'string' ? body.session_id : undefined,
      distill: body?.distill !== false,
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Hook 处理失败' },
      { status: 500 }
    );
  }
}
