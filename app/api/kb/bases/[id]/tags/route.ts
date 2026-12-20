import { NextRequest, NextResponse } from 'next/server';
import { createKbTag, deleteKbTag, listKbTags } from '@/lib/weknora/service';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const tags = await listKbTags(id);
    return NextResponse.json({ tags });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取标签列表失败' },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = (await req.json()) as { name?: string; color?: string };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json({ error: '请输入标签名称' }, { status: 400 });
    }
    const tag = await createKbTag(id, name, typeof body.color === 'string' ? body.color : undefined);
    return NextResponse.json({ tag }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '创建标签失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const tagId = searchParams.get('tagId') || '';
    if (!tagId) {
      return NextResponse.json({ error: '缺少 tagId 参数' }, { status: 400 });
    }
    await deleteKbTag(id, tagId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '删除标签失败' },
      { status: 500 }
    );
  }
}
