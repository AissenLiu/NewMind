import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import { deleteNote, getNote, updateNote } from '@/lib/services/notes';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const note = await getNote(id);
    if (!note) {
      return NextResponse.json({ error: '笔记不存在' }, { status: 404 });
    }
    return NextResponse.json(note);
  } catch (error) {
    console.error('Failed to fetch note:', error);
    return NextResponse.json({ error: '读取笔记失败' }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    const body = (await req.json()) as Record<string, unknown>;
    const updated = await updateNote(id, {
      title: typeof body.title === 'string' ? body.title : undefined,
      content: typeof body.content === 'string' ? body.content : undefined,
      folder_id:
        body.folder_id !== undefined
          ? typeof body.folder_id === 'string'
            ? body.folder_id
            : null
          : undefined,
      is_pinned: body.is_pinned !== undefined ? Boolean(body.is_pinned) : undefined,
    });

    if (!updated) {
      return NextResponse.json({ error: '笔记不存在' }, { status: 404 });
    }
    return NextResponse.json(updated);
  } catch (error) {
    console.error('Failed to update note:', error);
    return NextResponse.json({ error: '更新笔记失败' }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    await deleteNote(id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('Failed to delete note:', error);
    return NextResponse.json({ error: '删除笔记失败' }, { status: 500 });
  }
}
