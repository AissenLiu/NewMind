import { NextRequest, NextResponse } from 'next/server';
import { getWikiGraphForKb } from '@/lib/weknora/service';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const mode = searchParams.get('mode') === 'ego' ? 'ego' : 'overview';
    const center = searchParams.get('center') || undefined;
    const depth = searchParams.get('depth') ? Number(searchParams.get('depth')) : undefined;
    const limit = searchParams.get('limit') ? Number(searchParams.get('limit')) : 300;
    const typesRaw = searchParams.get('types') || '';
    const types = typesRaw
      ? typesRaw
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : undefined;

    const graph = await getWikiGraphForKb(id, { mode, center, depth, types, limit });
    return NextResponse.json({ graph });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取知识图谱失败' },
      { status: 500 }
    );
  }
}
