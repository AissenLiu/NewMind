import { NextRequest, NextResponse } from 'next/server';
import { getOrCreateDailyNote } from '@/lib/services/notes';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { date?: string };
    const result = await getOrCreateDailyNote(typeof body.date === 'string' ? body.date : undefined);
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    console.error('Failed to get/create daily note:', error);
    return NextResponse.json({ error: '打开今日日记失败' }, { status: 500 });
  }
}
