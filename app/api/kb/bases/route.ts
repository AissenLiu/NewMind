import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  createKnowledgeBaseWithMeta,
  listEnrichedKnowledgeBases,
} from '@/lib/weknora/service';
import { normalizeMcpAccess } from '@/lib/weknora/settings';

export async function GET() {
  try {
    const bases = await listEnrichedKnowledgeBases();
    return NextResponse.json({ bases });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取知识库列表失败' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const body = (await req.json()) as {
      name?: string;
      description?: string;
      mcp_access?: string;
      chunk_size?: number;
      chunk_overlap?: number;
    };

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json({ error: '请输入知识库名称' }, { status: 400 });
    }

    const created = await createKnowledgeBaseWithMeta({
      name,
      description: typeof body.description === 'string' ? body.description : '',
      mcpAccess: body.mcp_access ? normalizeMcpAccess(body.mcp_access) : 'readonly',
      chunkSize: typeof body.chunk_size === 'number' ? body.chunk_size : undefined,
      chunkOverlap: typeof body.chunk_overlap === 'number' ? body.chunk_overlap : undefined,
    });

    return NextResponse.json({ base: created }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '创建知识库失败' },
      { status: 500 }
    );
  }
}
