import { NextResponse } from 'next/server';
import type { BrainLayer } from '@/lib/brain/types';
import { readContextItem, recallContext } from '@/lib/brain/recall';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (body?.action === 'read_item') {
      const detail = await readContextItem({
        layer: body.layer as BrainLayer,
        id: String(body.id || ''),
      });
      return NextResponse.json(detail);
    }

    const result = await recallContext({
      query: String(body?.query || ''),
      project: typeof body?.project === 'string' ? body.project : undefined,
      layers: Array.isArray(body?.layers) ? (body.layers as BrainLayer[]) : undefined,
      mode: body?.mode === 'deep' ? 'deep' : 'compact',
      limit: typeof body?.limit === 'number' ? body.limit : 12,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '召回调试失败' },
      { status: 400 }
    );
  }
}
