import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getNoteAssetsDir } from '@/lib/db';

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename } = await params;
    if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.includes('..')) {
      return NextResponse.json({ error: '非法文件名' }, { status: 400 });
    }

    const ext = path.extname(filename).toLowerCase();
    const contentType = EXT_TO_MIME[ext];
    if (!contentType) {
      return NextResponse.json({ error: '不支持的文件类型' }, { status: 400 });
    }

    const fullPath = path.join(getNoteAssetsDir(), filename);
    const data = await fs.readFile(fullPath);

    const isSvg = ext === '.svg';
    return new NextResponse(data, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': isSvg
          ? `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
          : 'inline',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  } catch {
    return NextResponse.json({ error: '图片不存在' }, { status: 404 });
  }
}
