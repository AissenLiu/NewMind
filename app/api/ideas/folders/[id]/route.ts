import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { deleteIdeaFolder, updateIdeaFolder } from '@/lib/services/ideas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '编辑灵感文件夹需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      name?: string;
      parent_id?: string | null;
      is_expanded?: boolean;
      sort_order?: number;
    };
    const folder = await updateIdeaFolder(id, body);
    if (!folder) {
      return NextResponse.json({ error: '未找到对应的灵感文件夹' }, { status: 404 });
    }
    return NextResponse.json({ folder });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '更新灵感文件夹失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '删除灵感文件夹需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const ok = await deleteIdeaFolder(id);
    if (!ok) {
      return NextResponse.json({ error: '未找到对应的灵感文件夹' }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '删除灵感文件夹失败' },
      { status: 500 }
    );
  }
}
