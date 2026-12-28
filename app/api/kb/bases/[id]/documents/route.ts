import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  assignDocumentsTagBatch,
  ingestFileDocument,
  ingestTextDocument,
  ingestUrlDocument,
  listEnrichedDocuments,
  moveDocumentsBatchToKnowledgeBase,
  removeDocumentsBatchWithMeta,
  reparseFailedDocumentsInKb,
} from '@/lib/weknora/service';

const MAX_KB_UPLOAD_BYTES = 100 * 1024 * 1024;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);
    const page = Number(searchParams.get('page') || 1) || 1;
    const pageSize = Number(searchParams.get('pageSize') || 50) || 50;
    const keyword = searchParams.get('keyword') || undefined;
    const tagId = searchParams.get('tagId') || undefined;

    const result = await listEnrichedDocuments(id, { page, pageSize, keyword, tagId });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取文档列表失败' },
      { status: 500 }
    );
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
    const contentType = req.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file');
      const tagIdRaw = formData.get('tagId');
      const tagId = typeof tagIdRaw === 'string' && tagIdRaw.trim() ? tagIdRaw.trim() : undefined;

      if (!file || !(file instanceof File)) {
        return NextResponse.json({ error: '请选择要上传的文件' }, { status: 400 });
      }
      if (file.size > MAX_KB_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: '单个文档体积不能超过 100MB' },
          { status: 413 }
        );
      }

      const arrayBuf = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const doc = await ingestFileDocument({
        kbId: id,
        fileName: file.name || 'document',
        buffer,
        mimeType: file.type || 'application/octet-stream',
        tagId,
        origin: 'ui',
      });
      return NextResponse.json({ document: doc }, { status: 201 });
    }

    const body = (await req.json()) as {
      mode?: 'url' | 'text' | 'reparse_failed' | 'batch_move' | 'batch_tag' | 'batch_delete';
      url?: string;
      title?: string;
      content?: string;
      tagId?: string | null;
      knowledgeIds?: string[];
      targetKbId?: string;
      moveMode?: 'reuse_vectors' | 'reparse';
    };

    if (body.mode === 'reparse_failed') {
      const summary = await reparseFailedDocumentsInKb(id);
      return NextResponse.json({ success: true, ...summary });
    }

    if (body.mode === 'batch_move') {
      const knowledgeIds = Array.isArray(body.knowledgeIds)
        ? body.knowledgeIds.filter((v): v is string => typeof v === 'string')
        : [];
      const targetKbId = typeof body.targetKbId === 'string' ? body.targetKbId.trim() : '';
      if (!targetKbId) {
        return NextResponse.json({ error: '请选择目标知识库' }, { status: 400 });
      }
      const result = await moveDocumentsBatchToKnowledgeBase({
        knowledgeIds,
        sourceKbId: id,
        targetKbId,
        mode: body.moveMode === 'reparse' ? 'reparse' : 'reuse_vectors',
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (body.mode === 'batch_tag') {
      const knowledgeIds = Array.isArray(body.knowledgeIds)
        ? body.knowledgeIds.filter((v): v is string => typeof v === 'string')
        : [];
      await assignDocumentsTagBatch(
        knowledgeIds,
        typeof body.tagId === 'string' && body.tagId.trim() ? body.tagId.trim() : null
      );
      return NextResponse.json({ success: true, updated: knowledgeIds.length });
    }

    if (body.mode === 'batch_delete') {
      const knowledgeIds = Array.isArray(body.knowledgeIds)
        ? body.knowledgeIds.filter((v): v is string => typeof v === 'string')
        : [];
      const summary = await removeDocumentsBatchWithMeta(knowledgeIds);
      return NextResponse.json({ success: true, ...summary });
    }

    const tagId = typeof body.tagId === 'string' && body.tagId.trim() ? body.tagId.trim() : undefined;

    if (body.mode === 'url' || (body.url && !body.content)) {
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      if (!url) {
        return NextResponse.json({ error: '请输入有效的网页链接' }, { status: 400 });
      }
      const doc = await ingestUrlDocument({
        kbId: id,
        url,
        title: typeof body.title === 'string' ? body.title : undefined,
        tagId,
        origin: 'ui',
      });
      return NextResponse.json({ document: doc }, { status: 201 });
    }

    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!content) {
      return NextResponse.json({ error: '请输入文本内容' }, { status: 400 });
    }

    const doc = await ingestTextDocument({
      kbId: id,
      title: title || content.split('\n')[0].replace(/^#+\s*/, '').slice(0, 48) || '未命名文档',
      content,
      tagId,
      origin: 'ui',
    });
    return NextResponse.json({ document: doc }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '导入文档失败' },
      { status: 500 }
    );
  }
}
