import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  deleteKnowledgeBaseWithMeta,
  getEnrichedKnowledgeBase,
  updateKnowledgeBaseWithMeta,
} from '@/lib/weknora/service';
import { normalizeMcpAccess } from '@/lib/weknora/settings';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const base = await getEnrichedKnowledgeBase(id);
    return NextResponse.json({ base });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取知识库详情失败' },
      { status: 500 }
    );
  }
}

export async function PATCH(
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
      name?: string;
      description?: string;
      mcp_access?: string;
      chunk_size?: number;
      chunk_overlap?: number;
    };

    const updated = await updateKnowledgeBaseWithMeta(id, {
      name: typeof body.name === 'string' ? body.name : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      mcpAccess: body.mcp_access !== undefined ? normalizeMcpAccess(body.mcp_access) : undefined,
      chunkSize: typeof body.chunk_size === 'number' ? body.chunk_size : undefined,
      chunkOverlap: typeof body.chunk_overlap === 'number' ? body.chunk_overlap : undefined,
    });

    return NextResponse.json({ base: updated });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '更新知识库失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const { id } = await params;
    await deleteKnowledgeBaseWithMeta(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '删除知识库失败' },
      { status: 500 }
    );
  }
}
