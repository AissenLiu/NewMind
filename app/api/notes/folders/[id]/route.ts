import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import { deleteNoteFolder, updateNoteFolder } from '@/lib/services/notes';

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
    const updated = await updateNoteFolder(id, {
      name: typeof body.name === 'string' ? body.name : undefined,
      parent_id:
        body.parent_id !== undefined
          ? typeof body.parent_id === 'string'
            ? body.parent_id
            : null
          : undefined,
      sort_order: typeof body.sort_order === 'number' ? body.sort_order : undefined,
      is_expanded: body.is_expanded !== undefined ? Boolean(body.is_expanded) : undefined,
    });
    if (!updated) {
      return NextResponse.json({ error: '文件夹不存在' }, { status: 404 });
    }
    return NextResponse.json(updated);
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : '';
    if (rawMsg.includes('自身或子文件夹') || rawMsg.includes('不存在')) {
      return NextResponse.json({ error: rawMsg }, { status: 400 });
    }
    console.error('Failed to update note folder:', error);
    return NextResponse.json({ error: '更新文件夹失败，请稍后重试' }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    const deleteNotes = req.nextUrl.searchParams.get('deleteNotes') === '1';
    await deleteNoteFolder(id, { deleteNotes });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('Failed to delete note folder:', error);
    return NextResponse.json({ error: '删除文件夹失败，请稍后重试' }, { status: 500 });
  }
}
