import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  assignDocumentTag,
  moveDocumentToKnowledgeBase,
  readDocumentWindow,
  removeDocumentWithMeta,
  reparseDocument,
} from '@/lib/weknora/service';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const page = Number(searchParams.get('page') || 1) || 1;
    const pageSize = Number(searchParams.get('pageSize') || 20) || 20;
    const detail = await readDocumentWindow({ knowledgeId: id, page, pageSize });
    return NextResponse.json(detail);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取文档详情失败' },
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
      action?: string;
      tagId?: string | null;
      sourceKbId?: string;
      targetKbId?: string;
      mode?: 'reuse_vectors' | 'reparse';
    };

    if (body.action === 'reparse') {
      const doc = await reparseDocument(id);
      return NextResponse.json({ document: doc });
    }

    if (body.action === 'move') {
      const targetKbId = typeof body.targetKbId === 'string' ? body.targetKbId.trim() : '';
      if (!targetKbId) {
        return NextResponse.json({ error: '请选择目标知识库' }, { status: 400 });
      }
      const result = await moveDocumentToKnowledgeBase({
        knowledgeId: id,
        sourceKbId: typeof body.sourceKbId === 'string' ? body.sourceKbId : undefined,
        targetKbId,
        mode: body.mode === 'reparse' ? 'reparse' : 'reuse_vectors',
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (body.tagId !== undefined) {
      await assignDocumentTag(id, body.tagId ? String(body.tagId) : null);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: '无效的更新操作' }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '更新文档失败' },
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
    await removeDocumentWithMeta(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '删除文档失败' },
      { status: 500 }
    );
  }
}
