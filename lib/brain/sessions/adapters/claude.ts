import fs from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeHomeDir, joinRuntimePath } from '@/lib/runtime-paths';
import { getRunningWslHomes, joinWslPath } from '@/lib/brain/sessions/wsl';
import {
  DISCOVER_READ_BYTES,
  MAX_READ_BYTES,
  cleanUserPromptNoise,
  deriveTitle,
  expandHome,
  extractTextFromContent,
  fileUriToLocalPath,
  getAppDataDir,
  getCachedDiscoveredFile,
  getLocalAppDataDir,
  isSamePath,
  mapWithConcurrency,
  openExternalSqliteReadOnly,
  parseJsonlLines,
  safeReadHeadUtf8,
  safeReadUtf8,
  safeStat,
  setCachedDiscoveredFile,
  walkFiles,
  type DiscoveredSession,
  type ExternalSqliteConn,
  type LocalSessionAdapter,
  type TranscriptTurn,
} from '@/lib/brain/sessions/adapter-utils';

function getClaudeProjectRoots(): string[] {
  const home = getRuntimeHomeDir();
  const candidates: string[] = [];
  const envDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (envDir) {
    candidates.push(joinRuntimePath(expandHome(envDir), 'projects'));
  }
  candidates.push(joinRuntimePath(home, '.claude', 'projects'));
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    candidates.push(joinRuntimePath(expandHome(xdgConfig), 'claude', 'projects'));
  }
  candidates.push(joinRuntimePath(home, '.config', 'claude', 'projects'));
  return Array.from(new Set(candidates));
}

async function getClaudeProjectRootsWithWsl(): Promise<string[]> {
  const roots = getClaudeProjectRoots();
  const wslHomes = await getRunningWslHomes();
  for (const w of wslHomes) {
    roots.push(joinWslPath(w.windowsHome, '.claude', 'projects'));
  }
  return Array.from(new Set(roots));
}

// -----------------------------------------------------------------------------
// 1. Claude Code Adapter (参考 Magpie claude.go & claude_dirs.go & wsl.go，兼容 macOS / Windows / WSL)
// -----------------------------------------------------------------------------
export const claudeCodeAdapter: LocalSessionAdapter = {
  agentType: 'claude_code',
  async discover({ sinceMs, maxSessions }) {
    const roots = await getClaudeProjectRootsWithWsl();
    const allFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const root of roots) {
      const files = await walkFiles(
        root,
        (fp, name) =>
          name.endsWith('.jsonl') &&
          !name.startsWith('agent-') &&
          !fp.includes(`${path.sep}subagents${path.sep}`),
        4,
        maxSessions * 2
      );
      allFiles.push(...files);
    }
    allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const sessions: DiscoveredSession[] = [];
    const seenIds = new Set<string>();

    for (const file of allFiles) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const externalId = path.basename(file.fullPath, '.jsonl');
      if (seenIds.has(externalId)) continue;

      const raw = await safeReadHeadUtf8(file.fullPath, DISCOVER_READ_BYTES);
      const rows = parseJsonlLines(raw);
      let cwd = '';
      let customTitle = '';
      let aiTitle = '';
      let summaryTitle = '';

      for (const r of rows) {
        if (!cwd && typeof r.cwd === 'string' && r.cwd.trim()) cwd = r.cwd.trim();
        if (r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) {
          customTitle = r.customTitle.trim();
        }
        if (r.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) {
          aiTitle = r.aiTitle.trim();
        }
        if (r.type === 'summary' && typeof r.summary === 'string' && r.summary.trim()) {
          summaryTitle = r.summary.trim();
        }
      }

      const turns = extractClaudeTurns(rows);
      if (turns.length === 0 && !customTitle && !aiTitle && !summaryTitle) continue;
      seenIds.add(externalId);

      sessions.push({
        agentType: 'claude_code',
        externalId,
        filePath: file.fullPath,
        projectCwd: cwd,
        title:
          customTitle ||
          aiTitle ||
          summaryTitle ||
          deriveTitle(turns, `Claude Code · ${externalId.slice(0, 8)}`),
        messageCount: turns.length,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    }
    return sessions;
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractClaudeTurns(parseJsonlLines(raw));
  },
};

export function extractClaudeTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    if (row.isMeta === true || row.isSidechain === true) continue;
    const type = String(row.type || '');
    const msg = row.message as Record<string, unknown> | undefined;
    const role =
      type === 'user' || msg?.role === 'user'
        ? 'user'
        : type === 'assistant' || msg?.role === 'assistant'
        ? 'assistant'
        : null;
    if (!role) continue;

    const rawText = extractTextFromContent(msg?.content ?? row.content);
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) continue;
    turns.push({
      index: turns.length,
      role,
      text: text.slice(0, 6000),
      timestamp: typeof row.timestamp === 'string' ? row.timestamp : undefined,
    });
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 1b. Claude Desktop Adapter (参考 Magpie desktopdir.go & desktop_titles.go)
// 兼容 macOS (~/Library/Application Support/Claude[-3p])、
// Windows (%APPDATA%\Claude、%LOCALAPPDATA%\Claude[-3p] 及 MSIX Packages\Claude_*\LocalCache\...)
// 与 Linux ($XDG_CONFIG_HOME/Claude[-3p])
// -----------------------------------------------------------------------------
async function getClaudeDesktopBaseDirs(): Promise<string[]> {
  const home = getRuntimeHomeDir();
  const dirs: string[] = [];

  if (process.platform === 'darwin') {
    const base = joinRuntimePath(home, 'Library', 'Application Support');
    dirs.push(joinRuntimePath(base, 'Claude'), joinRuntimePath(base, 'Claude-3p'));
  } else if (process.platform === 'win32') {
    const appData = getAppDataDir();
    const localAppData = getLocalAppDataDir();
    dirs.push(
      joinRuntimePath(appData, 'Claude'),
      joinRuntimePath(localAppData, 'Claude'),
      joinRuntimePath(localAppData, 'Claude-3p')
    );

    // Windows MSIX / Microsoft Store 安装包目录：
    // %LOCALAPPDATA%\Packages\Claude_<publisher>\LocalCache\{Roaming,Local}\Claude(-3p)
    const packagesDir = joinRuntimePath(localAppData, 'Packages');
    try {
      const entries = await fs.readdir(packagesDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (!/^(?:AnthropicPBC\.)?Claude_/i.test(e.name)) continue;
        const localCache = joinRuntimePath(packagesDir, e.name, 'LocalCache');
        dirs.push(
          joinRuntimePath(localCache, 'Roaming', 'Claude'),
          joinRuntimePath(localCache, 'Local', 'Claude'),
          joinRuntimePath(localCache, 'Local', 'Claude-3p')
        );
      }
    } catch {}
  } else {
    const cfg = getAppDataDir();
    dirs.push(joinRuntimePath(cfg, 'Claude'), joinRuntimePath(cfg, 'Claude-3p'));
  }

  const existing: string[] = [];
  for (const d of dirs) {
    if (!(await safeStat(d))) continue;
    let dup = false;
    for (const prev of existing) {
      if (await isSamePath(prev, d)) {
        dup = true;
        break;
      }
    }
    if (!dup) existing.push(d);
  }
  return existing;
}

export const claudeDesktopAdapter: LocalSessionAdapter = {
  agentType: 'claude_desktop',
  async discover({ sinceMs, maxSessions }) {
    const metaFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const baseDir of await getClaudeDesktopBaseDirs()) {
      for (const sub of ['claude-code-sessions', 'local-agent-mode-sessions']) {
        const found = await walkFiles(
          path.join(baseDir, sub),
          (_fp, name) => name.startsWith('local_') && name.endsWith('.json'),
          5,
          maxSessions * 2
        );
        metaFiles.push(...found);
      }
    }
    if (metaFiles.length === 0) return [];
    metaFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const claudeJsonlById = new Map<string, string>();
    for (const root of getClaudeProjectRoots()) {
      const files = await walkFiles(
        root,
        (fp, name) =>
          name.endsWith('.jsonl') &&
          !name.startsWith('agent-') &&
          !fp.includes(`${path.sep}subagents${path.sep}`),
        4,
        600
      );
      for (const f of files) {
        const id = path.basename(f.fullPath, '.jsonl');
        if (!claudeJsonlById.has(id)) {
          claudeJsonlById.set(id, f.fullPath);
        }
      }
    }

    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    for (const file of metaFiles) {
      if (sessions.length >= maxSessions) break;
      let meta: Record<string, unknown>;
      try {
        meta = JSON.parse(await fs.readFile(file.fullPath, 'utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }

      const sessionId =
        typeof meta.sessionId === 'string' && meta.sessionId.trim()
          ? meta.sessionId.trim()
          : path.basename(file.fullPath, '.json');
      if (seen.has(sessionId)) continue;

      const updatedMs = Math.max(
        Number(meta.lastActivityAt || 0),
        Number(meta.createdAt || 0),
        file.mtimeMs
      );
      if (updatedMs < sinceMs) continue;

      // 参考 Magpie desktop_titles.go：依次尝试 cliSessionId / unarchivedCliSessionId / preClearCliSessionId / 去 local_ 前缀
      const candidateCliIds = [
        meta.cliSessionId,
        meta.unarchivedCliSessionId,
        meta.preClearCliSessionId,
        sessionId.replace(/^local_/, ''),
      ]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim());

      const cwd =
        (typeof meta.cwd === 'string' && meta.cwd.trim()) ||
        (typeof meta.originCwd === 'string' && meta.originCwd.trim()) ||
        '';
      const rawTitle = typeof meta.title === 'string' ? meta.title.trim() : '';

      let transcriptPath = '';
      for (const cid of candidateCliIds) {
        const hit = claudeJsonlById.get(cid);
        if (hit) {
          transcriptPath = hit;
          break;
        }
      }
      if (!transcriptPath) {
        const siblingDir = file.fullPath.replace(/\.json$/, '');
        for (const candidateName of ['audit.jsonl', 'transcript.jsonl']) {
          const p = path.join(siblingDir, candidateName);
          if (await safeStat(p)) {
            transcriptPath = p;
            break;
          }
        }
      }

      let turns: TranscriptTurn[] = [];
      if (transcriptPath) {
        const raw = await safeReadHeadUtf8(transcriptPath, DISCOVER_READ_BYTES);
        turns = extractClaudeTurns(parseJsonlLines(raw));
      }

      const completedTurns = Number(meta.completedTurns || 0);
      if (turns.length === 0 && !rawTitle && completedTurns === 0) continue;
      seen.add(sessionId);

      sessions.push({
        agentType: 'claude_desktop',
        externalId: sessionId,
        filePath: transcriptPath || file.fullPath,
        projectCwd: cwd,
        title: rawTitle || deriveTitle(turns, `Claude Desktop · ${sessionId.slice(0, 10)}`),
        messageCount: turns.length || completedTurns || 1,
        updatedAt: new Date(updatedMs).toISOString(),
      });
    }

    return sessions;
  },
  async readTurns(filePath) {
    if (!filePath || !filePath.endsWith('.jsonl')) return [];
    const raw = await safeReadUtf8(filePath);
    return extractClaudeTurns(parseJsonlLines(raw));
  },
};

