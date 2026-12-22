import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import {
  adoptWikiPageToNote,
  getPersonalWikiGraph,
  getPersonalWikiOverview,
  getPersonalWikiPageDetail,
  revertPersonalWikiPage,
  syncPersonalWikiSnapshots,
} from '@/lib/brain/wiki-bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }

    const url = new URL(request.url);
    const slug = url.searchParams.get('slug')?.trim();
    const view = url.searchParams.get('view')?.trim();
    const q = url.searchParams.get('q')?.trim() || undefined;

    if (slug) {
      const detail = await getPersonalWikiPageDetail(slug);
      return NextResponse.json(detail);
    }

    if (view === 'graph') {
      const graph = await getPersonalWikiGraph();
      return NextResponse.json({ graph });
    }

    const overview = await getPersonalWikiOverview(q);
    return NextResponse.json(overview);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取个人百科失败' },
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
    const action = String(body?.action || 'sync');

    if (action === 'sync') {
      const result = await syncPersonalWikiSnapshots({
        force: Boolean(body?.force),
        projectKey: typeof body?.projectKey === 'string' ? body.projectKey : undefined,
      });
      return NextResponse.json(result);
    }

    if (action === 'adopt_note' && typeof body?.slug === 'string') {
      const created = await adoptWikiPageToNote(body.slug);
      return NextResponse.json(created, { status: 201 });
    }

    if (action === 'revert' && typeof body?.slug === 'string' && typeof body?.version === 'number') {
      const page = await revertPersonalWikiPage(body.slug, body.version);
      return NextResponse.json({ page });
    }

    return NextResponse.json({ error: '不支持的百科操作' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '执行个人百科操作失败' },
      { status: 500 }
    );
  }
}
