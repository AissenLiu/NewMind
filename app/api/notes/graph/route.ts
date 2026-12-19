import { NextRequest, NextResponse } from 'next/server';
import { getNoteGraph } from '@/lib/services/notes';

export async function GET(req: NextRequest) {
  try {
    const centerId = req.nextUrl.searchParams.get('centerId') || null;
    const depthRaw = Number(req.nextUrl.searchParams.get('depth') || '1');
    const depth = Number.isFinite(depthRaw) ? depthRaw : 1;
    const graph = await getNoteGraph({ centerId, depth });
    return NextResponse.json(graph);
  } catch (error) {
    console.error('Failed to fetch note graph:', error);
    return NextResponse.json({ error: '获取关系图谱失败' }, { status: 500 });
  }
}
