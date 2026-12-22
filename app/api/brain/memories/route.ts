import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import type { MemoryKind, MemoryScope, MemoryStatus } from '@/lib/brain/types';
import {
  archiveProjectMemories,
  listBrainMemories,
  promoteMemoriesToGlobal,
  saveBrainMemory,
} from '@/lib/brain/memory-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const url = new URL(request.url);
    const projectKey = url.searchParams.get('projectKey') || 'all';
    const kind = (url.searchParams.get('kind') || 'all') as MemoryKind | 'all';
    const status = (url.searchParams.get('status') || 'active') as MemoryStatus | 'all';
    const tag = url.searchParams.get('tag') || '';
    const query = url.searchParams.get('q') || '';
    const limit = Number(url.searchParams.get('limit') || 200);

    const memories = await listBrainMemories({ projectKey, kind, status, tag, query, limit });
    return NextResponse.json({ memories });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取记忆失败' },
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
    const body = await request.json();

    if (body?.action === 'promote_global' && Array.isArray(body?.memoryIds)) {
      const promoted = await promoteMemoriesToGlobal(body.memoryIds.map(String));
      return NextResponse.json({ memory: promoted });
    }

    if (body?.action === 'archive_project' && typeof body?.projectKey === 'string') {
      const archivedCount = await archiveProjectMemories(body.projectKey);
      return NextResponse.json({ archivedCount });
    }

    const res = await saveBrainMemory({
      text: String(body?.text || ''),
      why: typeof body?.why === 'string' ? body.why : '',
      kind: body?.kind as MemoryKind | undefined,
      scope: body?.scope as MemoryScope | undefined,
      projectKey: typeof body?.project_key === 'string' ? body.project_key : undefined,
      projectName: typeof body?.project_name === 'string' ? body.project_name : undefined,
      tags: Array.isArray(body?.tags) ? body.tags.map(String) : [],
      origin: 'user',
      isPinned: Boolean(body?.is_pinned),
    });

    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存记忆失败' },
      { status: 400 }
    );
  }
}
