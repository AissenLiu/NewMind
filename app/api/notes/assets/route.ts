import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getNoteAssetsDir } from '@/lib/db';
import { checkProWriteAccess } from '@/lib/license';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
};

export async function POST(req: NextRequest) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const formData = await req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: '请选择要上传的图片' }, { status: 400 });
    }

    const extFromMime = MIME_TO_EXT[file.type.toLowerCase()];
    const extFromName = path.extname(file.name || '').toLowerCase();
    const ext =
      extFromMime ||
      (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(extFromName)
        ? extFromName
        : '');

    if (!ext) {
      return NextResponse.json(
        { error: '暂不支持该图片格式，请选择 PNG、JPG、WebP、GIF 或 SVG 图片' },
        { status: 400 }
      );
    }

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: '图片大小不能超过 10MB' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const assetsDir = getNoteAssetsDir();
    await fs.mkdir(assetsDir, { recursive: true });

    const filename = `${randomUUID()}${ext}`;
    await fs.writeFile(path.join(assetsDir, filename), buffer);

    return NextResponse.json(
      {
        filename,
        url: `/api/notes/assets/${filename}`,
        size: file.size,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Failed to upload note asset:', error);
    return NextResponse.json({ error: '图片上传失败，请稍后重试' }, { status: 500 });
  }
}
