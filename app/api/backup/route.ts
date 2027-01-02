import { NextResponse } from 'next/server';
import {
  createConsistentBackupZip,
  exportBackupToDirectory,
  getBackupEnvironmentInfo,
  inspectBackupZip,
  restoreBackupZip,
  runAutoBackupIfDue,
  updateAutoBackupConfig,
} from '@/lib/backup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    if (url.searchParams.get('download') === '1') {
      const includeKbFiles = url.searchParams.get('includeKb') === '1';
      const includeSecrets = url.searchParams.get('includeSecrets') === '1';
      const { filename, buffer } = await createConsistentBackupZip({
        includeKbFiles,
        includeSecrets,
      });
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
    console.error('[backup GET] failed:', err);
    return NextResponse.json(
      { error: '导出备份失败，请稍后重试' },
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
      const mode = String(form.get('mode') || 'inspect').trim().toLowerCase();
      if (!(file instanceof File)) {
        return NextResponse.json({ error: '请选择有效的 NewMind 备份文件（.zip）' }, { status: 400 });
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (mode === 'restore') {
        const restored = await restoreBackupZip(bytes);
        return NextResponse.json(restored, { status: restored.ok ? 200 : 400 });
      }
      const inspected = inspectBackupZip(bytes);
      return NextResponse.json(inspected, { status: inspected.valid ? 200 : 400 });
    }

    const body = await request.json();
    if (body?.action === 'export_to_dir' && typeof body?.targetDir === 'string') {
      if (!body.targetDir.trim()) {
        return NextResponse.json({ error: '请先填写备份保存路径' }, { status: 400 });
      }
      const res = await exportBackupToDirectory(body.targetDir, {
        includeKbFiles: Boolean(body.includeKbFiles),
        includeSecrets: Boolean(body.includeSecrets),
      });
      return NextResponse.json(res);
    }

    if (body?.action === 'update_auto_backup') {
      const config = await updateAutoBackupConfig({
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
        targetDir: typeof body.targetDir === 'string' ? body.targetDir : undefined,
        keepCount: body.keepCount !== undefined ? Number(body.keepCount) : undefined,
        includeKbFiles:
          body.includeKbFiles !== undefined ? Boolean(body.includeKbFiles) : undefined,
      });
      return NextResponse.json({ ok: true, autoBackup: config });
    }

    if (body?.action === 'run_auto_backup_now') {
      const result = await runAutoBackupIfDue({ force: true });
      const info = await getBackupEnvironmentInfo();
      return NextResponse.json({ ...result, autoBackup: info.autoBackup }, { status: result.error ? 500 : 200 });
    }

    return NextResponse.json({ error: '不支持的备份操作' }, { status: 400 });
  } catch (err) {
    console.error('[backup POST] failed:', err);
    return NextResponse.json(
      { error: '备份保存失败，请检查文件夹路径是否有效且有写入权限' },
      { status: 500 }
    );
  }
}
