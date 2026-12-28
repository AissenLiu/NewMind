import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import { reorderKnowledgeBases } from '@/lib/weknora/service';

export async function POST(req: NextRequest) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const body = (await req.json()) as { ids?: unknown };
    if (!Array.isArray(body.ids)) {
      return NextResponse.json({ error: '请提供有效的知识库排序列表' }, { status: 400 });
    }
    const ids = body.ids.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    await reorderKnowledgeBases(ids);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '保存知识库排序失败' },
      { status: 500 }
    );
  }
}
