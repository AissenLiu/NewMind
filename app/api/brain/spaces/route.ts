import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { createBrainSpace, listBrainSpaces } from '@/lib/brain/memory-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const spaces = await listBrainSpaces();
    return NextResponse.json({ spaces });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取空间列表失败' },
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
    const space = await createBrainSpace({
      name: String(body?.name || ''),
      description: typeof body?.description === 'string' ? body.description : '',
      kind: body?.kind === 'domain' ? 'domain' : 'project',
      rootPaths: Array.isArray(body?.root_paths) ? body.root_paths : [],
      linkedKbIds: Array.isArray(body?.linked_kb_ids) ? body.linked_kb_ids : [],
    });
    return NextResponse.json(space, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '创建空间失败' },
      { status: 400 }
    );
  }
}
