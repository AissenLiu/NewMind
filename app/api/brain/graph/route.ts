import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { buildContextLakeGraph } from '@/lib/brain/graph';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const url = new URL(request.url);
    const projectKey = url.searchParams.get('projectKey') || undefined;
    const graph = await buildContextLakeGraph({ projectKey });
    return NextResponse.json(graph);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '构建知识图谱失败' },
      { status: 500 }
    );
  }
}
