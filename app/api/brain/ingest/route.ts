import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import {
  getFourSourceIngestionOverview,
  ingestAllFourSources,
  ingestFromKb,
  ingestFromNotes,
  ingestFromSessions,
  ingestFromTasks,
} from '@/lib/brain/ingest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const overview = await getFourSourceIngestionOverview();
    return NextResponse.json(overview);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取入库状态失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const body = await request.json().catch(() => ({}));
    const source = String(body?.source || 'all');

    if (source === 'tasks') {
      return NextResponse.json({ results: [await ingestFromTasks()] });
    }
    if (source === 'notes') {
      return NextResponse.json({ results: [await ingestFromNotes(body?.maxItems ?? 8)] });
    }
    if (source === 'kb') {
      return NextResponse.json({ results: [await ingestFromKb(body?.maxItems ?? 6)] });
    }
    if (source === 'sessions') {
      return NextResponse.json({ results: [await ingestFromSessions(body?.maxItems ?? 5)] });
    }
    if (source === 'all') {
      const results = await ingestAllFourSources();
      return NextResponse.json({ results });
    }

    return NextResponse.json({ error: `不支持的来源：${source}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '入库失败' },
      { status: 500 }
    );
  }
}
