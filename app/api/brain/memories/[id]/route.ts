import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import {
  deleteBrainMemory,
  promoteMemoryToNote,
  updateBrainMemory,
} from '@/lib/brain/memory-service';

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

    if (body?.action === 'promote_note') {
      const result = await promoteMemoryToNote(id);
      return NextResponse.json(result);
    }

    const updated = await updateBrainMemory(id, body, 'user');
    if (!updated) {
      return NextResponse.json({ error: '记忆不存在' }, { status: 404 });
    }
    return NextResponse.json({ memory: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '更新记忆失败' },
      { status: 400 }
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const { id } = await context.params;
    const url = new URL(request.url);
    const dismiss = url.searchParams.get('dismiss') === '1';
    const ok = await deleteBrainMemory(id, dismiss);
    if (!ok) {
      return NextResponse.json({ error: '记忆不存在' }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '删除记忆失败' },
      { status: 500 }
    );
  }
}
