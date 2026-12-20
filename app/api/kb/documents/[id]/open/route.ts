import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getWeKnoraDataDir } from '@/lib/db';
import { wkGetKnowledge } from '@/lib/weknora/client';
import { getKbSettings } from '@/lib/weknora/settings';

function isSafeSubPath(rootDir: string, targetPath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`);
}

/**
 * 在本地 weknora-data/files 目录下定位知识库文档对应的真实本地原文件。
 * WeKnora Lite 默认按 files/<tenant_id>/<knowledge_id>/<timestamp>.<ext> 存储原件。
 */
function findLocalSourceFile(knowledgeId: string, tenantId?: number, filePathHint?: string): string | null {
  const dataDir = getWeKnoraDataDir();
  const filesRoot = path.join(dataDir, 'files');

  // 1. 若 file_path 是真实本地路径且位于数据目录内，直接使用
  if (filePathHint && !filePathHint.startsWith('resource://')) {
    const candidate = path.isAbsolute(filePathHint)
      ? filePathHint
      : path.join(filesRoot, filePathHint);
    if (isSafeSubPath(dataDir, candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }

  if (!existsSync(filesRoot)) return null;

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
          return { full, mtimeMs: statSync(full).mtimeMs };
        })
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
      const child = spawn('cmd', ['/c', 'start', '', targetPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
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
      const child = spawn('explorer', [`/select,${targetPath}`], {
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
          { error: '当前连接的是外部 WeKnora 服务，源文件不在本机目录中' },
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
