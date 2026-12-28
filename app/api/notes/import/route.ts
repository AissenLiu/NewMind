import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { strFromU8, unzipSync } from 'fflate';
import { checkProWriteAccess } from '@/lib/license';
import { importVaultEntries } from '@/lib/services/notes';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_UNZIPPED_BYTES = 150 * 1024 * 1024;
const MAX_IMPORT_ENTRIES = 2000;

export async function POST(req: NextRequest) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }

    const formData = await req.formData();
    const targetFolderRaw = formData.get('targetFolderId');
    const targetFolderId =
      typeof targetFolderRaw === 'string' && targetFolderRaw.trim() ? targetFolderRaw.trim() : null;

    const files = formData.getAll('files').filter((f): f is File => f instanceof File);
    const paths = formData.getAll('paths').map((p) => (typeof p === 'string' ? p : ''));

    if (files.length === 0) {
      return NextResponse.json({ error: '请选择要导入的笔记文件或压缩包' }, { status: 400 });
    }
    if (files.length > MAX_IMPORT_ENTRIES) {
      return NextResponse.json({ error: '单次导入文件数量超过 2000 个上限' }, { status: 413 });
    }

    const markdownFiles: Array<{ relativePath: string; content: string }> = [];
    const assetFiles: Array<{ relativePath: string; data: Uint8Array }> = [];
    let totalBytes = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.size > MAX_UPLOAD_FILE_BYTES) {
        return NextResponse.json(
          { error: `文件「${file.name}」超过 50MB 单文件大小上限` },
          { status: 413 }
        );
      }

      const relPath = (paths[i] || file.name || '').replace(/\\/g, '/');
      const ext = path.extname(relPath || file.name).toLowerCase();

      if (ext === '.zip') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let entryCount = 0;
        let zipLimitError: string | null = null;
        const unzipped = unzipSync(bytes, {
          filter(entry) {
            if (entry.name.endsWith('/') || entry.name.includes('__MACOSX/')) return false;
            entryCount++;
            totalBytes += entry.originalSize || 0;
            if (entryCount > MAX_IMPORT_ENTRIES) {
              zipLimitError = '压缩包内文件数量超过 2000 个上限';
              return false;
            }
            if (totalBytes > MAX_TOTAL_UNZIPPED_BYTES) {
              zipLimitError = '导入内容解压总体积超过 150MB 上限';
              return false;
            }
            const entryExt = path.extname(entry.name).toLowerCase();
            return (
              entryExt === '.md' ||
              entryExt === '.markdown' ||
              entryExt === '.txt' ||
              IMAGE_EXTS.has(entryExt)
            );
          },
        });
        if (zipLimitError) {
          return NextResponse.json({ error: zipLimitError }, { status: 413 });
        }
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
        totalBytes += file.size;
        if (totalBytes > MAX_TOTAL_UNZIPPED_BYTES) {
          return NextResponse.json({ error: '导入内容总体积超过 150MB 上限' }, { status: 413 });
        }
        const content = await file.text();
        markdownFiles.push({
          relativePath: relPath.replace(/\.(markdown|txt)$/i, '.md'),
          content,
        });
      } else if (IMAGE_EXTS.has(ext)) {
        totalBytes += file.size;
        if (totalBytes > MAX_TOTAL_UNZIPPED_BYTES) {
          return NextResponse.json({ error: '导入内容总体积超过 150MB 上限' }, { status: 413 });
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        assetFiles.push({ relativePath: relPath, data: bytes });
      }
    }

    if (markdownFiles.length === 0) {
      return NextResponse.json({ error: '所选文件中没有可导入的笔记内容' }, { status: 400 });
    }

    const result = await importVaultEntries({
      markdownFiles,
      assetFiles,
      targetFolderId,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error('Failed to import notes:', error);
    return NextResponse.json({ error: '导入笔记失败，请确认所选为笔记文件或压缩包后重试' }, { status: 500 });
  }
}
