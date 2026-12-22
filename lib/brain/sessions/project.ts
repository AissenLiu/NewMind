import fs from 'node:fs/promises';
import path from 'node:path';

export interface ResolvedProjectRef {
  projectKey: string;
  projectName: string;
  projectRoot: string;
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
        const pointer = await fs.readFile(gitEntry, 'utf8');
        const m = pointer.match(/^gitdir:\s*(.+)$/im);
        if (m?.[1]) {
          gitDir = path.resolve(current, m[1].trim());
        }
      }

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

/**
 * 轻量推导来源项目标识（不写任何独立容器表，仅返回用于软加权和筛选的轻量元数据）。
 */
export async function resolveProjectFromCwd(
  cwd: string | null | undefined
): Promise<ResolvedProjectRef | null> {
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
          projectKey: remoteKey,
          projectName: repoName,
          projectRoot: resolvedPath,
        };
      }
    }
  } catch {
    // Directory may not exist locally; still derive deterministic fallback key
  }

  return {
    projectKey: `dir:${folderName.toLowerCase()}`,
    projectName: folderName,
    projectRoot: resolvedPath,
  };
}

export function deriveProjectDisplayName(projectKey: string, fallbackName?: string): string {
  if (fallbackName && fallbackName.trim()) return fallbackName.trim();
  const clean = (projectKey || '').trim();
  if (!clean) return '通用';
  const stripped = clean.replace(/^project:/i, '').replace(/^dir:/i, '');
  const parts = stripped.split('/').filter(Boolean);
  return parts[parts.length - 1] || stripped;
}

export async function projectRootExistsOnThisMachine(rootPaths: string[]): Promise<boolean> {
  const valid = (rootPaths || []).filter(Boolean);
  if (valid.length === 0) return true;
  for (const p of valid) {
    try {
      const st = await fs.stat(p);
      if (st.isDirectory()) return true;
    } catch {
      // continue checking
    }
  }
  return false;
}
