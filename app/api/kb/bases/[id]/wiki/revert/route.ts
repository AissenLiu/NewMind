import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import { getWikiPageRevision, revertWikiPageVersion } from '@/lib/weknora/service';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const slug = (searchParams.get('slug') || '').trim();
    const version = Number(searchParams.get('version') || 0);
    if (!slug || version < 1) {
      return NextResponse.json({ error: '未指定有效的词条或版本号' }, { status: 400 });
    }
    const revision = await getWikiPageRevision(id, slug, version);
    return NextResponse.json({ revision });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取历史版本失败' },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    const body = (await req.json()) as { slug?: string; version?: number };
    const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
    const version = Number(body.version || 0);
    if (!slug || version < 1) {
      return NextResponse.json({ error: '未指定有效的词条或版本号' }, { status: 400 });
    }

    const page = await revertWikiPageVersion(id, slug, version);
    return NextResponse.json({ success: true, page });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '恢复历史版本失败' },
      { status: 500 }
    );
  }
}
