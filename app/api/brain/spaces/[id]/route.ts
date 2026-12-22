import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { deleteBrainSpace, updateBrainSpace } from '@/lib/brain/memory-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const { id } = await context.params;
    const body = await request.json();
    const updated = await updateBrainSpace(id, body);
    if (!updated) {
      return NextResponse.json({ error: '空间不存在' }, { status: 404 });
    }
    return NextResponse.json(updated);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '更新空间失败' },
      { status: 400 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const { id } = await context.params;
    const ok = await deleteBrainSpace(id);
    if (!ok) {
      return NextResponse.json({ error: '全局空间不可删除或空间不存在' }, { status: 400 });
    }
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '删除空间失败' },
      { status: 500 }
    );
  }
}
