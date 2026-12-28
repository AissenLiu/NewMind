import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  createWikiPageForKb,
  disableWikiForKnowledgeBase,
  enableWikiForKnowledgeBase,
  getEnrichedKnowledgeBase,
  getWikiStatsForKb,
  listWikiPagesForKb,
  rebuildWikiLinksForKb,
  triggerWikiCompileForKnowledgeBase,
  updateWikiConfigForKnowledgeBase,
} from '@/lib/weknora/service';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const query = searchParams.get('query') || undefined;
    const pageType = searchParams.get('pageType') || undefined;
    const page = Number(searchParams.get('page') || 1) || 1;
    const pageSize = Number(searchParams.get('pageSize') || 100) || 100;

    const kb = await getEnrichedKnowledgeBase(id);
    const wikiEnabled = Boolean(kb.indexing_strategy?.wiki_enabled);

    if (!wikiEnabled) {
      return NextResponse.json({
        wikiEnabled: false,
        stats: null,
        pages: [],
        total: 0,
      });
    }

    const [stats, pageList] = await Promise.all([
      getWikiStatsForKb(id),
      listWikiPagesForKb(id, { page, pageSize, pageType, query }),
    ]);

    return NextResponse.json({
      wikiEnabled: true,
      stats,
      pages: pageList.pages,
      total: pageList.total,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : '读取 Wiki 信息失败';
    if (msg.toLowerCase().includes('not enabled')) {
      return NextResponse.json({
        wikiEnabled: false,
        stats: null,
        pages: [],
        total: 0,
      });
    }
    return NextResponse.json({ error: msg }, { status: 500 });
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
    const body = (await req.json()) as {
      action?: 'enable' | 'disable' | 'compile' | 'rebuild_links' | 'create_page' | 'update_config';
      rebuildExisting?: boolean;
      extractionGranularity?: string;
      autoGenerate?: boolean;
      slug?: string;
      title?: string;
      page_type?: string;
      content?: string;
      summary?: string;
    };

    if (body.action === 'enable') {
      const result = await enableWikiForKnowledgeBase(id, {
        rebuildExisting: body.rebuildExisting !== false,
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (body.action === 'disable') {
      const kb = await disableWikiForKnowledgeBase(id);
      return NextResponse.json({ success: true, kb });
    }

    if (body.action === 'update_config') {
      const kb = await updateWikiConfigForKnowledgeBase(id, {
        extractionGranularity: body.extractionGranularity,
        autoGenerate: body.autoGenerate,
      });
      return NextResponse.json({ success: true, kb });
    }

    if (body.action === 'compile') {
      await triggerWikiCompileForKnowledgeBase(id);
      return NextResponse.json({ success: true });
    }

    if (body.action === 'rebuild_links') {
      await rebuildWikiLinksForKb(id);
      return NextResponse.json({ success: true });
    }

    if (body.action === 'create_page') {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const content = typeof body.content === 'string' ? body.content : '';
      if (!title) {
        return NextResponse.json({ error: '请输入词条标题' }, { status: 400 });
      }
      const rawSlug =
        typeof body.slug === 'string' && body.slug.trim()
          ? body.slug.trim()
          : `concept/${title
              .toLowerCase()
              .replace(/\s+/g, '-')
              .replace(/[^a-z0-9\u4e00-\u9fa5\-_/]/g, '')
              .slice(0, 60) || Date.now().toString(36)}`;
      const page = await createWikiPageForKb(id, {
        slug: rawSlug,
        title,
        page_type: body.page_type || 'concept',
        content: content || `# ${title}\n`,
        summary: typeof body.summary === 'string' ? body.summary : '',
      });
      return NextResponse.json({ success: true, page }, { status: 201 });
    }

    return NextResponse.json({ error: '无效的 Wiki 操作' }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '执行 Wiki 操作失败' },
      { status: 500 }
    );
  }
}
