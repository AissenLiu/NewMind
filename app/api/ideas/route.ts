import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { createIdeaBoard, listIdeaBoards, listIdeaFolders } from '@/lib/services/ideas';
import type { IdeaBoardKind } from '@/lib/ideas/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const kindParam = url.searchParams.get('kind');
    const kind: IdeaBoardKind | undefined =
      kindParam === 'sketch' || kindParam === 'diagram' ? kindParam : undefined;
    const query = url.searchParams.get('q')?.trim() || undefined;
    const limitParam = Number(url.searchParams.get('limit') || 100);
    const limit = Number.isFinite(limitParam) ? limitParam : 100;

    const [boards, folders] = await Promise.all([
      listIdeaBoards({ kind, query, limit }),
      listIdeaFolders(kind),
    ]);
    return NextResponse.json({ boards, folders });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '加载灵感白板列表失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '创建灵感白板需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      kind?: string;
      title?: string;
      content?: string;
      folder_id?: string | null;
      is_pinned?: boolean;
    };
    const kind: IdeaBoardKind = body.kind === 'diagram' ? 'diagram' : 'sketch';
    const board = await createIdeaBoard({
      kind,
      title: body.title,
      content: body.content,
      folder_id: body.folder_id ?? null,
      is_pinned: body.is_pinned,
      source: 'manual',
      note: '手动创建',
    });
    return NextResponse.json({ board }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '创建灵感白板失败' },
      { status: 500 }
    );
  }
}
