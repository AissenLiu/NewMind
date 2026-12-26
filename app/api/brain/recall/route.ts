import { NextResponse } from 'next/server';
import type { AgentSourceType, BrainLayer } from '@/lib/brain/types';
import { readContextItem, recallContext } from '@/lib/brain/recall';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    let origin: string | undefined;
    try {
      origin = new URL(request.url).origin;
    } catch {}

    if (body?.action === 'read_item') {
      const detail = await readContextItem({
        layer: body.layer as BrainLayer,
        id: String(body.id || ''),
        page: typeof body?.page === 'number' ? body.page : undefined,
        origin,
      });
      return NextResponse.json(detail);
    }

    const result = await recallContext({
      query: String(body?.query || ''),
      project: typeof body?.project === 'string' ? body.project : undefined,
      layers: Array.isArray(body?.layers) ? (body.layers as BrainLayer[]) : undefined,
      dateFrom: typeof body?.date_from === 'string' ? body.date_from : undefined,
      dateTo: typeof body?.date_to === 'string' ? body.date_to : undefined,
      agentType: typeof body?.agent_type === 'string' ? (body.agent_type as AgentSourceType) : undefined,
      mode:
        body?.mode === 'deep'
          ? 'deep'
          : body?.mode === 'fast'
          ? 'fast'
          : 'compact',
      limit: typeof body?.limit === 'number' ? body.limit : 12,
      origin,
      enforceAccessPolicy: Boolean(body?.enforce_access_policy),
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '搜索测试失败，请稍后重试' },
      { status: 400 }
    );
  }
}
