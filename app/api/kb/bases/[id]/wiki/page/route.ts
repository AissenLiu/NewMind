import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  deleteWikiPageForKb,
  getWikiPageDetail,
  listWikiPageRevisions,
  updateWikiPageForKb,
} from '@/lib/weknora/service';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const slug = (searchParams.get('slug') || '').trim();
    if (!slug) {
      return NextResponse.json({ error: '未指定要查看的词条' }, { status: 400 });
    }

    const [page, rev] = await Promise.all([
      getWikiPageDetail(id, slug),
      listWikiPageRevisions(id, slug, 30).catch(() => ({
        revisions: [],
        total: 0,
        currentVersion: 1,
      })),
    ]);

    return NextResponse.json({
      page,
      revisions: rev.revisions,
      currentVersion: rev.currentVersion || page.version || 1,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取 Wiki 词条失败' },
      { status: 500 }
    );
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    const body = (await req.json()) as {
      slug?: string;
      title?: string;
      content?: string;
      summary?: string;
      aliases?: string[];
    };
    const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
    if (!slug) {
      return NextResponse.json({ error: '未指定要保存的词条' }, { status: 400 });
    }

    const updated = await updateWikiPageForKb(id, slug, {
      title: typeof body.title === 'string' ? body.title : undefined,
      content: typeof body.content === 'string' ? body.content : undefined,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      aliases: Array.isArray(body.aliases) ? body.aliases : undefined,
    });
    return NextResponse.json({ page: updated });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '更新 Wiki 词条失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const slug = (searchParams.get('slug') || '').trim();
    if (!slug) {
      return NextResponse.json({ error: '未指定要删除的词条' }, { status: 400 });
    }
    await deleteWikiPageForKb(id, slug);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '删除 Wiki 词条失败' },
      { status: 500 }
    );
  }
}
