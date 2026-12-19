import { NextRequest, NextResponse } from 'next/server';
import {
  createNote,
  listNoteFolders,
  listNotes,
  listNoteTags,
} from '@/lib/services/notes';

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams.get('q')?.trim() || undefined;
    const folderId = req.nextUrl.searchParams.get('folderId') || undefined;
    const tag = req.nextUrl.searchParams.get('tag')?.trim() || undefined;
    const pinnedOnly = req.nextUrl.searchParams.get('pinned') === '1';
    const limitParam = req.nextUrl.searchParams.get('limit');
    const limit = limitParam ? Number(limitParam) : undefined;
    const includeMeta = req.nextUrl.searchParams.get('meta') === '1';

    if (includeMeta) {
      const [notes, folders, tags] = await Promise.all([
        listNotes({ keyword: q, folderId, tag, pinnedOnly, limit }),
        listNoteFolders(),
        listNoteTags(),
      ]);
      return NextResponse.json({ notes, folders, tags });
    }

    const notes = await listNotes({ keyword: q, folderId, tag, pinnedOnly, limit });
    return NextResponse.json(notes);
  } catch (error) {
    console.error('Failed to fetch notes:', error);
    return NextResponse.json({ error: '读取笔记失败' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const note = await createNote({
      id: typeof body.id === 'string' ? body.id : undefined,
      title: typeof body.title === 'string' ? body.title : undefined,
      content: typeof body.content === 'string' ? body.content : '',
      folder_id:
        typeof body.folder_id === 'string'
          ? body.folder_id
          : body.folder_id === null
          ? null
          : undefined,
      is_pinned: Boolean(body.is_pinned),
      is_daily: Boolean(body.is_daily),
      daily_date: typeof body.daily_date === 'string' ? body.daily_date : null,
    });
    return NextResponse.json(note, { status: 201 });
  } catch (error) {
    console.error('Failed to create note:', error);
    return NextResponse.json({ error: '创建笔记失败' }, { status: 500 });
  }
}
