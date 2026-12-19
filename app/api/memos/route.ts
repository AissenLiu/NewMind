import { NextRequest, NextResponse } from 'next/server';
import { createMemo, listMemos } from '@/lib/services/memos';

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams.get('q')?.trim() || undefined;
    const category = req.nextUrl.searchParams.get('category')?.trim() || undefined;
    const limitRaw = req.nextUrl.searchParams.get('limit');
    const limit = limitRaw ? Number(limitRaw) : 200;
    const memos = await listMemos({ keyword: q, category, limit });
    return NextResponse.json(memos);
  } catch (error) {
    console.error('Failed to fetch memos:', error);
    return NextResponse.json({ error: 'Failed to fetch memos' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const memo = await createMemo({
      title: typeof body.title === 'string' ? body.title : undefined,
      content: typeof body.content === 'string' ? body.content : '',
      category: typeof body.category === 'string' ? body.category : null,
      is_pinned: Boolean(body.is_pinned),
    });
    return NextResponse.json(memo, { status: 201 });
  } catch (error) {
    console.error('Failed to create memo:', error);
    return NextResponse.json({ error: 'Failed to create memo' }, { status: 500 });
  }
}
