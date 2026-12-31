import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { listIdeaBoardVersions, restoreIdeaBoardVersion } from '@/lib/services/ideas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '恢复历史版本需要开启 NewMind Pro' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { versionId?: string };
    const versionId = body.versionId?.trim();
    if (!versionId) {
      return NextResponse.json({ error: '缺少 versionId 参数' }, { status: 400 });
    }

    const board = await restoreIdeaBoardVersion(id, versionId);
    if (!board) {
      return NextResponse.json({ error: '未找到对应的历史版本' }, { status: 404 });
    }
    const versions = await listIdeaBoardVersions(id, 25);
    return NextResponse.json({ board, versions });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '恢复历史版本失败' },
      { status: 500 }
    );
  }
}
