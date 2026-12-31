import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import {
  deleteIdeaBoard,
  getIdeaBoard,
  getIdeaBoardMeta,
  listIdeaBoardVersions,
  updateIdeaBoard,
} from '@/lib/services/ideas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    const metaOnly = url.searchParams.get('meta') === '1';
    const includeVersions = url.searchParams.get('versions') === '1';

    if (metaOnly) {
      const meta = await getIdeaBoardMeta(id);
      if (!meta) {
        return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
      }
      return NextResponse.json({ meta });
    }

    const board = await getIdeaBoard(id);
    if (!board) {
      return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
    }

    const versions = includeVersions ? await listIdeaBoardVersions(id, 25) : undefined;
    return NextResponse.json({ board, ...(versions ? { versions } : {}) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取灵感白板失败' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '编辑灵感白板需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      title?: string;
      content?: string;
      folder_id?: string | null;
      is_pinned?: boolean;
      recordVersion?: boolean;
      note?: string;
    };

    const prevBoard = await getIdeaBoard(id);
    if (!prevBoard) {
      return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
    }

    const board = await updateIdeaBoard(id, {
      title: body.title,
      content: body.content,
      folder_id: body.folder_id,
      is_pinned: body.is_pinned,
      source: 'manual',
      note: body.note,
      recordVersion: Boolean(body.recordVersion),
    });

    if (!board) {
      return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
    }
    const versions =
      board.version !== prevBoard.version ? await listIdeaBoardVersions(id, 30) : undefined;
    return NextResponse.json({ board, ...(versions ? { versions } : {}) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存灵感白板失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '删除灵感白板需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const ok = await deleteIdeaBoard(id);
    if (!ok) {
      return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '删除灵感白板失败' },
      { status: 500 }
    );
  }
}
