import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { listIdeaBoardVersions, saveIdeaBoardSnapshot } from '@/lib/services/ideas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const versions = await listIdeaBoardVersions(id, 30);
    return NextResponse.json({ versions });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '加载历史版本失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '保存版本快照需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { note?: string };
    const result = await saveIdeaBoardSnapshot(id, body.note);
    if (!result) {
      return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
    }
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存版本快照失败' },
      { status: 500 }
    );
  }
}
