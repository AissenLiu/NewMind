import { NextRequest, NextResponse } from 'next/server';
import { deleteMemo, updateMemo } from '@/lib/services/memos';

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = (await req.json()) as Record<string, unknown>;
    const updated = await updateMemo(id, {
      title: typeof body.title === 'string' ? body.title : undefined,
      content: typeof body.content === 'string' ? body.content : undefined,
      category:
        body.category !== undefined
          ? typeof body.category === 'string'
            ? body.category
            : null
          : undefined,
      is_pinned: body.is_pinned !== undefined ? Boolean(body.is_pinned) : undefined,
    });
    if (!updated) {
      return NextResponse.json({ error: '备忘录不存在' }, { status: 404 });
    }
    return NextResponse.json(updated);
  } catch (error) {
    console.error('Failed to update memo:', error);
    return NextResponse.json({ error: 'Failed to update memo' }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    await deleteMemo(id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('Failed to delete memo:', error);
    return NextResponse.json({ error: 'Failed to delete memo' }, { status: 500 });
  }
}
