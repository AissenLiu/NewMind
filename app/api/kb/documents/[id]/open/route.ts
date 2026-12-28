import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getWeKnoraDataDir } from '@/lib/db';
import { wkGetKnowledge } from '@/lib/weknora/client';
import { getKbSettings } from '@/lib/weknora/settings';

const SAFE_OPEN_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.pages',
  '.numbers',
  '.key',
  '.rtf',
  '.epub',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.yaml',
  '.yml',
  '.log',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

function normalizeForContainment(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSafeSubPath(rootDir: string, targetPath: string): boolean {
  try {
    const realRoot = existsSync(rootDir) ? realpathSync(rootDir) : path.resolve(rootDir);
    const realTarget = existsSync(targetPath) ? realpathSync(targetPath) : path.resolve(targetPath);
    const normRoot = normalizeForContainment(realRoot);
    const normTarget = normalizeForContainment(realTarget);
    const sep = path.sep;
    return normTarget === normRoot || normTarget.startsWith(normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`);
  } catch {
    return false;
  }
}

/**
 * 在本地 weknora-data/files 目录下定位知识库文档对应的真实本地原文件。
 * WeKnora Lite 默认按 files/<tenant_id>/<knowledge_id>/<timestamp>.<ext> 存储原件。
 */
function findLocalSourceFile(knowledgeId: string, tenantId?: number, filePathHint?: string): string | null {
  const dataDir = getWeKnoraDataDir();
  const filesRoot = path.join(dataDir, 'files');
  if (!existsSync(filesRoot)) return null;

  // 1. 若 file_path 是真实本地路径且严格位于 filesRoot 内，直接使用
  if (filePathHint && !filePathHint.startsWith('resource://')) {
    const candidate = path.isAbsolute(filePathHint)
      ? filePathHint
      : path.join(filesRoot, filePathHint);
    if (isSafeSubPath(filesRoot, candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return realpathSync(candidate);
    }
  }

  const tenantDirs: string[] = [];
  if (tenantId) tenantDirs.push(String(tenantId));
  try {
    for (const entry of readdirSync(filesRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && !tenantDirs.includes(entry.name)) {
        tenantDirs.push(entry.name);
      }
    }
  } catch {
    return null;
  }

  for (const tDir of tenantDirs) {
    const docDir = path.join(filesRoot, tDir, knowledgeId);
    if (!isSafeSubPath(filesRoot, docDir) || !existsSync(docDir)) continue;
    try {
      const files = readdirSync(docDir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => {
          const full = path.join(docDir, e.name);
          if (!isSafeSubPath(filesRoot, full)) return null;
          return { full: realpathSync(full), mtimeMs: statSync(full).mtimeMs };
        })
        .filter((item): item is { full: string; mtimeMs: number } => item !== null)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (files.length > 0) {
        return files[0].full;
      }
    } catch {}
  }

  return null;
}

function openWithSystemApp(targetPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform === 'darwin') {
      execFile('open', [targetPath], (err) => (err ? reject(err) : resolve()));
      return;
    }
    if (process.platform === 'win32') {
      // 通过环境变量传参给 Start-Process -LiteralPath，避免 cmd /c start 的 & | %VAR% 命令注入
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          'Start-Process -LiteralPath $env:NEWMIND_OPEN_TARGET',
        ],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: {
            ...process.env,
            NEWMIND_OPEN_TARGET: targetPath,
          },
        }
      );
      child.once('error', reject);
      child.unref();
      resolve();
      return;
    }
    execFile('xdg-open', [targetPath], (err) => (err ? reject(err) : resolve()));
  });
}

function revealInFileManager(targetPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform === 'darwin') {
      execFile('open', ['-R', targetPath], (err) => (err ? reject(err) : resolve()));
      return;
    }
    if (process.platform === 'win32') {
      const child = spawn('explorer.exe', [`/select,${targetPath}`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.once('error', reject);
      child.unref();
      resolve();
      return;
    }
    execFile('xdg-open', [path.dirname(targetPath)], (err) => (err ? reject(err) : resolve()));
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as { action?: 'open' | 'reveal' };
    const action = body.action === 'reveal' ? 'reveal' : 'open';
    const [doc, kbSettings] = await Promise.all([wkGetKnowledge(id), getKbSettings()]);

    // 网页链接：直接返回原 URL 由前端打开
    if (action === 'open' && doc.type === 'url' && doc.source && /^https?:\/\//i.test(doc.source)) {
      return NextResponse.json({ mode: 'url', url: doc.source });
    }

    // 外置 WeKnora 服务时原文件不在本机目录
    if (kbSettings.engineMode === 'external') {
      if (action === 'reveal') {
        return NextResponse.json(
          { error: '当前连接的是外部知识库服务，源文件不在本机目录中' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        mode: 'preview_url',
        url: `/api/kb/documents/${encodeURIComponent(id)}/preview`,
      });
    }

    const localPath = findLocalSourceFile(id, doc.tenant_id, doc.file_path);
    if (!localPath) {
      return NextResponse.json(
        { error: '未在本地找到该文档的原始文件（可能是纯文本或同步笔记）' },
        { status: 404 }
      );
    }

    if (action === 'reveal') {
      await revealInFileManager(localPath);
      return NextResponse.json({
        mode: 'reveal',
        opened: true,
        fileName: doc.file_name || path.basename(localPath),
      });
    }

    const ext = path.extname(localPath).toLowerCase();
    if (!SAFE_OPEN_EXTENSIONS.has(ext)) {
      return NextResponse.json(
        { error: `出于安全考虑，不允许直接执行或打开 ${ext || '未知'} 格式文件，请改用「在文件夹中显示」查看` },
        { status: 400 }
      );
    }

    await openWithSystemApp(localPath);
    return NextResponse.json({
      mode: 'system',
      opened: true,
      fileName: doc.file_name || path.basename(localPath),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '打开源文件失败' },
      { status: 500 }
    );
  }
}
