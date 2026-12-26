import { NextResponse } from 'next/server';
import { strToU8, zipSync } from 'fflate';
import { collectVaultExportData } from '@/lib/services/notes';
import { formatLocalDateYmd } from '@/lib/notes';

export async function GET() {
  try {
    const { markdownFiles, assetFiles } = await collectVaultExportData();
    const files: Record<string, Uint8Array> = {};

    for (const md of markdownFiles) {
      files[md.path] = strToU8(md.content);
    }
    for (const asset of assetFiles) {
      files[asset.path] = asset.data;
    }

    const zipped = zipSync(files, { level: 6 });
    const filename = `newmind-notes-${formatLocalDateYmd()}.zip`;

    return new NextResponse(Buffer.from(zipped), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error('Failed to export notes vault:', error);
    return NextResponse.json({ error: '导出笔记失败，请稍后重试' }, { status: 500 });
  }
}
