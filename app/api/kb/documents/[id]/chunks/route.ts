import { NextRequest, NextResponse } from 'next/server';
import { listDocumentChunks, updateDocumentChunk } from '@/lib/weknora/service';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const page = Number(searchParams.get('page') || 1) || 1;
    const pageSize = Number(searchParams.get('pageSize') || 30) || 30;
    const result = await listDocumentChunks(id, page, pageSize);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取分块失败' },
      { status: 500 }
    );
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = (await req.json()) as {
      chunkId?: string;
      content?: string;
      isEnabled?: boolean;
    };
    if (!body.chunkId || typeof body.content !== 'string') {
      return NextResponse.json({ error: '缺少 chunkId 或 content' }, { status: 400 });
    }
    const chunk = await updateDocumentChunk(id, body.chunkId, body.content, body.isEnabled);
    return NextResponse.json({ chunk });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '更新分块失败' },
      { status: 500 }
    );
  }
}
