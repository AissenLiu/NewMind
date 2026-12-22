import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';

export interface ResolvedProjectSpace {
  spaceKey: string;
  name: string;
  rootPath: string;
}

function normalizeGitRemoteUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.trim().replace(/\.git$/i, '');
  if (!cleaned) return null;

  // git@github.com:owner/repo -> github.com/owner/repo
  const sshMatch = cleaned.match(/^git@([^:]+):(.+)$/i);
  if (sshMatch) {
    return `${sshMatch[1].toLowerCase()}/${sshMatch[2].replace(/^\/+/, '')}`;
  }

  // https://github.com/owner/repo -> github.com/owner/repo
  try {
    const parsed = new URL(cleaned);
    const pathname = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (parsed.hostname && pathname) {
      return `${parsed.hostname.toLowerCase()}/${pathname}`;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

async function readGitRemoteKey(dirPath: string): Promise<string | null> {
  let current = path.resolve(dirPath);
  for (let depth = 0; depth < 6; depth++) {
    const gitEntry = path.join(current, '.git');
    try {
      const stat = await fs.stat(gitEntry);
      let gitDir = gitEntry;
      if (stat.isFile()) {
        // worktree / submodule: gitdir: ...
        const pointer = await fs.readFile(gitEntry, 'utf8');
        const m = pointer.match(/^gitdir:\s*(.+)$/im);
        if (m?.[1]) {
          gitDir = path.resolve(current, m[1].trim());
        }
      }

      // If worktree, commondir points to main .git
      let configPath = path.join(gitDir, 'config');
      try {
        await fs.access(configPath);
      } catch {
        const commondirFile = path.join(gitDir, 'commondir');
        const commonRel = (await fs.readFile(commondirFile, 'utf8')).trim();
        configPath = path.join(path.resolve(gitDir, commonRel), 'config');
      }

      const configText = await fs.readFile(configPath, 'utf8');
      const originBlock = configText.match(/\[remote\s+"origin"\]([\s\S]*?)(?:\n\[|$)/i);
      const urlMatch = (originBlock?.[1] ?? configText).match(/^\s*url\s*=\s*(.+)$/im);
      if (urlMatch?.[1]) {
        const key = normalizeGitRemoteUrl(urlMatch[1]);
        if (key) return key;
      }
      return null;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return null;
}

export async function resolveProjectSpaceFromCwd(
  cwd: string | null | undefined
): Promise<ResolvedProjectSpace | null> {
  const cleaned = (cwd || '').trim();
  if (!cleaned) return null;

  const resolvedPath = path.resolve(cleaned);
  const folderName = path.basename(resolvedPath) || 'workspace';

  try {
    const stat = await fs.stat(resolvedPath);
    if (stat.isDirectory()) {
      const remoteKey = await readGitRemoteKey(resolvedPath);
      if (remoteKey) {
        const repoName = remoteKey.split('/').pop() || folderName;
        return {
          spaceKey: `project:${remoteKey}`,
          name: repoName,
          rootPath: resolvedPath,
        };
      }
    }
  } catch {
    // Directory may not exist on this computer anymore; still derive a deterministic key
  }

  return {
    spaceKey: `project:dir:${folderName.toLowerCase()}`,
    name: folderName,
    rootPath: resolvedPath,
  };
}

export async function ensureProjectSpace(
  resolved: ResolvedProjectSpace | null
): Promise<string> {
  if (!resolved) return 'global';
  const db = await getDb();
  const now = new Date().toISOString();

  const existing = (await db.get(
    `SELECT id, root_paths_json FROM brain_spaces WHERE space_key = ?`,
    [resolved.spaceKey]
  )) as { id: string; root_paths_json: string } | undefined;

  if (existing) {
    let paths: string[] = [];
    try {
      paths = JSON.parse(existing.root_paths_json || '[]');
    } catch {}
    if (resolved.rootPath && !paths.includes(resolved.rootPath)) {
      paths.push(resolved.rootPath);
      await db.run(
        `UPDATE brain_spaces SET root_paths_json = ?, updated_at = ? WHERE id = ?`,
        [JSON.stringify(paths.slice(-8)), now, existing.id]
      );
    }
    return resolved.spaceKey;
  }

  await db.run(
    `INSERT OR IGNORE INTO brain_spaces
     (id, space_key, name, description, kind, root_paths_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'project', ?, ?, ?)`,
    [
      randomUUID(),
      resolved.spaceKey,
      resolved.name,
      `项目空间（${resolved.spaceKey.replace(/^project:/, '')}）`,
      JSON.stringify(resolved.rootPath ? [resolved.rootPath] : []),
      now,
      now,
    ]
  );

  return resolved.spaceKey;
}

/** 校验某个项目空间在本机是否至少有一个已存在的目录根路径（用于 Digest 过滤） */
export async function spaceExistsOnThisMachine(rootPaths: string[]): Promise<boolean> {
  if (!rootPaths || rootPaths.length === 0) return true;
  for (const p of rootPaths) {
    try {
      const st = await fs.stat(p);
      if (st.isDirectory()) return true;
    } catch {
      // continue checking other paths
    }
  }
  return false;
}
