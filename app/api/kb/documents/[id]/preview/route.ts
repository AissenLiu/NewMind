import { NextRequest, NextResponse } from 'next/server';
import path from 'node:path';
import { wkFetchKnowledgePreview, wkGetKnowledge } from '@/lib/weknora/client';

const EXT_MIME_MAP: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
};

function inferContentType(upstreamType: string, fileName?: string, fileType?: string): string {
  const normalized = upstreamType.split(';')[0].trim().toLowerCase();
  if (normalized && normalized !== 'application/octet-stream') {
    return upstreamType;
  }
  const ext =
    (fileName ? path.extname(fileName).toLowerCase() : '') ||
    (fileType ? `.${fileType.replace(/^\./, '').toLowerCase()}` : '');
  return EXT_MIME_MAP[ext] || 'application/octet-stream';
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const [doc, fileData] = await Promise.all([
      wkGetKnowledge(id).catch(() => null),
      wkFetchKnowledgePreview(id),
    ]);

    const fileName = doc?.file_name || doc?.title || 'document';
    const contentType = inferContentType(fileData.contentType, doc?.file_name, doc?.file_type);
    const encodedName = encodeURIComponent(fileName);

    return new NextResponse(fileData.buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `inline; filename*=UTF-8''${encodedName}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '预览源文件失败' },
      { status: 500 }
    );
  }
}
