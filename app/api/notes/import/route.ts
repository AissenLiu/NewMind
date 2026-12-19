import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { strFromU8, unzipSync } from 'fflate';
import { importVaultEntries } from '@/lib/services/notes';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const targetFolderRaw = formData.get('targetFolderId');
    const targetFolderId =
      typeof targetFolderRaw === 'string' && targetFolderRaw.trim() ? targetFolderRaw.trim() : null;

    const files = formData.getAll('files').filter((f): f is File => f instanceof File);
    const paths = formData.getAll('paths').map((p) => (typeof p === 'string' ? p : ''));

    if (files.length === 0) {
      return NextResponse.json({ error: '请选择需要导入的 Markdown 或 ZIP 文件' }, { status: 400 });
    }

    const markdownFiles: Array<{ relativePath: string; content: string }> = [];
    const assetFiles: Array<{ relativePath: string; data: Uint8Array }> = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const relPath = (paths[i] || file.name || '').replace(/\\/g, '/');
      const ext = path.extname(relPath || file.name).toLowerCase();

      if (ext === '.zip') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const unzipped = unzipSync(bytes);
        for (const [entryPath, data] of Object.entries(unzipped)) {
          if (entryPath.endsWith('/') || entryPath.includes('__MACOSX/')) continue;
          const entryExt = path.extname(entryPath).toLowerCase();
          if (entryExt === '.md' || entryExt === '.markdown' || entryExt === '.txt') {
            markdownFiles.push({
              relativePath: entryPath.replace(/\.(markdown|txt)$/i, '.md'),
              content: strFromU8(data),
            });
          } else if (IMAGE_EXTS.has(entryExt)) {
            assetFiles.push({ relativePath: entryPath, data });
          }
        }
      } else if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
        const content = await file.text();
        markdownFiles.push({
          relativePath: relPath.replace(/\.(markdown|txt)$/i, '.md'),
          content,
        });
      } else if (IMAGE_EXTS.has(ext)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        assetFiles.push({ relativePath: relPath, data: bytes });
      }
    }

    if (markdownFiles.length === 0) {
      return NextResponse.json({ error: '未在所选文件中找到可导入的 Markdown 文件' }, { status: 400 });
    }

    const result = await importVaultEntries({
      markdownFiles,
      assetFiles,
      targetFolderId,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error('Failed to import notes:', error);
    return NextResponse.json({ error: '导入笔记失败，请检查文件格式' }, { status: 500 });
  }
}
