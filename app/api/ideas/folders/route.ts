import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { createIdeaFolder, listIdeaFolders } from '@/lib/services/ideas';
import type { IdeaBoardKind } from '@/lib/ideas/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const kindParam = url.searchParams.get('kind');
    const kind: IdeaBoardKind | undefined =
      kindParam === 'sketch' || kindParam === 'diagram' ? kindParam : undefined;
    const folders = await listIdeaFolders(kind);
    return NextResponse.json({ folders });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '加载灵感文件夹失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '创建灵感文件夹需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      kind?: string;
      name?: string;
      parent_id?: string | null;
    };
    const kind: IdeaBoardKind = body.kind === 'diagram' ? 'diagram' : 'sketch';
    const folder = await createIdeaFolder({
      kind,
      name: body.name ?? '',
      parent_id: body.parent_id ?? null,
    });
    return NextResponse.json({ folder }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '创建灵感文件夹失败' },
      { status: 500 }
    );
  }
}
