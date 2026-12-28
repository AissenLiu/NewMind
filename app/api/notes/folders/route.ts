import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import { createNoteFolder, listNoteFolders } from '@/lib/services/notes';

export async function GET() {
  try {
    const folders = await listNoteFolders();
    return NextResponse.json(folders);
  } catch (error) {
    console.error('Failed to fetch note folders:', error);
    return NextResponse.json({ error: '获取文件夹失败' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const body = (await req.json()) as Record<string, unknown>;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name : '新建文件夹';
    const parentId = typeof body.parent_id === 'string' ? body.parent_id : null;
    const folder = await createNoteFolder({ name, parent_id: parentId });
    return NextResponse.json(folder, { status: 201 });
  } catch (error) {
    console.error('Failed to create note folder:', error);
    return NextResponse.json({ error: '创建文件夹失败' }, { status: 500 });
  }
}
