import { NextResponse } from 'next/server';
import {
  createConsistentBackupZip,
  exportBackupToDirectory,
  getBackupEnvironmentInfo,
  inspectBackupZip,
} from '@/lib/backup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    if (url.searchParams.get('download') === '1') {
      const { filename, buffer } = await createConsistentBackupZip();
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const info = await getBackupEnvironmentInfo();
    return NextResponse.json(info);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '生成整库快照失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ error: '请上传 .newmind-backup.zip 文件' }, { status: 400 });
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const inspected = inspectBackupZip(bytes);
      return NextResponse.json(inspected, { status: inspected.valid ? 200 : 400 });
    }

    const body = await request.json();
    if (body?.action === 'export_to_dir' && typeof body?.targetDir === 'string') {
      if (!body.targetDir.trim()) {
        return NextResponse.json({ error: '请填写归档备份目录路径' }, { status: 400 });
      }
      const res = await exportBackupToDirectory(body.targetDir);
      return NextResponse.json(res);
    }

    return NextResponse.json({ error: '不支持的备份操作' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '执行备份操作失败' },
      { status: 500 }
    );
  }
}
