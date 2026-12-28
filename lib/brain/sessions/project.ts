import fs from 'node:fs/promises';
import path from 'node:path';
import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';
import { joinRuntimePath, resolveRuntimePath } from '@/lib/runtime-paths';
import type { BrainProjectSummary } from '@/lib/brain/types';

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
  let current = resolveRuntimePath(dirPath);
  for (let depth = 0; depth < 6; depth++) {
    const gitEntry = joinRuntimePath(current, '.git');
    try {
      const stat = await fs.stat(gitEntry);
      let gitDir = gitEntry;
      if (stat.isFile()) {
        const pointer = await fs.readFile(gitEntry, 'utf8');
        const m = pointer.match(/^gitdir:\s*(.+)$/im);
        if (m?.[1]) {
          gitDir = resolveRuntimePath(current, m[1].trim());
        }
      }

      let configPath = joinRuntimePath(gitDir, 'config');
      try {
        await fs.access(configPath);
      } catch {
        const commondirFile = joinRuntimePath(gitDir, 'commondir');
        const commonRel = (await fs.readFile(commondirFile, 'utf8')).trim();
        configPath = joinRuntimePath(resolveRuntimePath(gitDir, commonRel), 'config');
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

function normalizeCwdPath(raw: string): { resolvedPath: string; folderName: string; isForeignOsPath: boolean } {
  const cleaned = raw.trim().replace(/[\\/]+$/, '');
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(cleaned);
  const isUnc = cleaned.startsWith('\\\\') || cleaned.startsWith('//');
  const isForeignOsPath =
    (process.platform !== 'win32' && (isWinDrive || isUnc)) ||
    (process.platform === 'win32' && cleaned.startsWith('/') && !cleaned.startsWith('//'));

  const resolvedPath = isForeignOsPath || isUnc ? cleaned : path.resolve(cleaned);
  const segments = resolvedPath.split(/[\\/]+/).filter(Boolean);
  const folderName = segments[segments.length - 1] || 'workspace';
  return { resolvedPath, folderName, isForeignOsPath };
}

/**
 * 轻量推导来源项目标识（不写任何独立容器表，仅返回用于软加权和筛选的轻量元数据）。
 */
export async function resolveProjectFromCwd(
  cwd: string | null | undefined
): Promise<ResolvedProjectRef | null> {
  const cleaned = (cwd || '').trim();
  if (!cleaned) return null;

  const { resolvedPath, folderName, isForeignOsPath } = normalizeCwdPath(cleaned);
  return getOrComputeCached({
    key: `project:cwd:${resolvedPath}`,
    ttlMs: 5 * 60 * 1000,
    loader: async () => {
      if (!isForeignOsPath) {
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
      }

      return {
        projectKey: `dir:${folderName.toLowerCase()}`,
        projectName: folderName,
        projectRoot: resolvedPath,
      };
    },
  });
}

export function deriveProjectDisplayName(projectKey: string, fallbackName?: string): string {
  if (fallbackName && fallbackName.trim()) return fallbackName.trim();
  const clean = (projectKey || '').trim();
  if (!clean) return '通用';
  const stripped = clean.replace(/^project:/i, '').replace(/^dir:/i, '');
  const parts = stripped.split(/[/\\]+/).filter(Boolean);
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

/**
 * 列出从本机 AI 会话自动识别出的活跃项目清单（用于软加权防串台与项目隔离权限管控）。
 */
export async function listBrainProjects(): Promise<BrainProjectSummary[]> {
  return getOrComputeCached({
    key: 'brain:projects',
    ttlMs: 30_000,
    domains: ['sessions'],
    loader: async () => {
      const db = await getDb();
      const sessRows = await db.all<
        Array<{
          project_key: string;
          project_name: string;
          project_cwd: string;
          session_count: number;
        }>
      >(
        `SELECT project_key,
                MAX(project_name) AS project_name,
                MAX(project_cwd) AS project_cwd,
                COUNT(*) AS session_count
         FROM agent_sessions
         WHERE project_key <> ''
         GROUP BY project_key`
      );

      const map = new Map<string, BrainProjectSummary>();
      for (const r of sessRows) {
        const key = String(r.project_key || '').trim();
        if (!key || key === 'global') continue;
        const existing = map.get(key);
        if (existing) {
          existing.session_count += Number(r.session_count || 0);
          if (r.project_cwd && !existing.root_paths.includes(r.project_cwd)) {
            existing.root_paths.push(r.project_cwd);
          }
        } else {
          map.set(key, {
            project_key: key,
            name: deriveProjectDisplayName(key, r.project_name),
            root_paths: r.project_cwd ? [r.project_cwd] : [],
            session_count: Number(r.session_count || 0),
          });
        }
      }

      return Array.from(map.values()).sort((a, b) => b.session_count - a.session_count);
    },
  });
}
