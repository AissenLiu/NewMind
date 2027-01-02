import fs from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeHomeDir, joinRuntimePath } from '@/lib/runtime-paths';
import { getRunningWslHomes, joinWslPath } from '@/lib/brain/sessions/wsl';
import type { AgentSourceType } from '@/lib/brain/types';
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

// -----------------------------------------------------------------------------
// 3. Antigravity Adapter (参考 Magpie agy.go + antigravity_app.go)
// 读取 conversation_summaries.db（真实标题、项目路径、过滤子 Agent）
// 以及 brain/<id>/.system_generated/logs/transcript_full.jsonl（真实 step 格式）
// -----------------------------------------------------------------------------
interface AgySummaryRow {
  title: string;
  preview: string;
  cwd: string;
  source: string;
  lastModifiedMs: number;
  parentConversationId: string;
}

async function readAntigravitySummaries(baseDir: string): Promise<Map<string, AgySummaryRow>> {
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  const map = new Map<string, AgySummaryRow>();
  const conn = await openExternalSqliteReadOnly(dbPath);
  if (!conn) return map;
  try {

    let rows: Array<Record<string, unknown>> = [];
    const queries = [
      'SELECT conversation_id, title, preview, workspace_uris, source, last_modified_time, parent_conversation_id FROM conversation_summaries',
      "SELECT conversation_id, title, preview, workspace_uris, '' AS source, last_modified_time, parent_conversation_id FROM conversation_summaries",
      "SELECT conversation_id, title, preview, workspace_uris, '' AS source, last_modified_time, '' AS parent_conversation_id FROM conversation_summaries",
      "SELECT conversation_id, title, '' AS preview, workspace_uris, '' AS source, last_modified_time, '' AS parent_conversation_id FROM conversation_summaries",
    ];
    for (const q of queries) {
      try {
        rows = (await conn.all(q)) as Array<Record<string, unknown>>;
        break;
      } catch {
        continue;
      }
    }

    for (const r of rows) {
      const id = String(r.conversation_id || '').trim();
      if (!id) continue;
      let cwd = '';
      if (typeof r.workspace_uris === 'string' && r.workspace_uris.trim()) {
        try {
          const uris = JSON.parse(r.workspace_uris) as unknown[];
          if (Array.isArray(uris)) {
            for (const u of uris) {
              if (typeof u === 'string' && u.trim()) {
                cwd = fileUriToLocalPath(u);
                if (cwd) break;
              }
            }
          }
        } catch {}
      }

      let lastMs = 0;
      const rawTime = r.last_modified_time;
      if (typeof rawTime === 'number') {
        lastMs = rawTime > 1e12 ? rawTime : rawTime * 1000;
      } else if (typeof rawTime === 'string' && rawTime.trim()) {
        const parsed = Date.parse(rawTime);
        if (!Number.isNaN(parsed) && parsed > 0) lastMs = parsed;
      }

      map.set(id, {
        title: String(r.title || '').trim(),
        preview: String(r.preview || '').trim(),
        cwd,
        source: String(r.source || '').trim(),
        lastModifiedMs: lastMs,
        parentConversationId: String(r.parent_conversation_id || '').trim(),
      });
    }
  } catch {
    // ignore if db locked or absent
  } finally {
    if (conn) {
      try {
        await conn.close();
      } catch {}
    }
  }
  return map;
}

async function discoverAntigravityRoots(
  agentType: 'antigravity' | 'antigravity_cli',
  roots: Array<{ dir: string; prefix: string; cliOnly?: boolean; skipCliSource?: boolean }>,
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const candidates: Array<{
    externalId: string;
    transcriptPath: string;
    mtimeMs: number;
    summary?: AgySummaryRow;
  }> = [];

  for (const root of roots) {
    const summaries = await readAntigravitySummaries(root.dir);
    const brainDir = path.join(root.dir, 'brain');
    const convDir = path.join(root.dir, 'conversations');

    const seenConvIds = new Set<string>();
    const matchesSource = (summary?: AgySummaryRow) => {
      const isCliSrc = summary?.source === 'CORTEX_TRAJECTORY_SOURCE_CLI';
      if (root.cliOnly && !isCliSrc) return false;
      if (root.skipCliSource && isCliSrc) return false;
      return true;
    };

    // 1. Scan brain/<convId> folders for plain-text transcripts (strictly skip subagent conversations)
    try {
      const dirs = await fs.readdir(brainDir, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const convId = d.name;
        const summary = summaries.get(convId);
        if (summary?.parentConversationId) continue;
        if (!matchesSource(summary)) continue;

        const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
        const fullPath = path.join(logsDir, 'transcript_full.jsonl');
        const compactPath = path.join(logsDir, 'transcript.jsonl');
        const fullStat = await safeStat(fullPath);
        const compactStat = !fullStat ? await safeStat(compactPath) : null;
        const chosenPath = fullStat ? fullPath : compactStat ? compactPath : '';
        const chosenStat = fullStat || compactStat;

        if (!chosenStat || !chosenStat.isFile()) continue;
        const mtimeMs = Math.max(chosenStat.mtimeMs, summary?.lastModifiedMs || 0);
        if (mtimeMs < options.sinceMs) continue;

        seenConvIds.add(convId);
        candidates.push({
          externalId: `${root.prefix}${convId}`,
          transcriptPath: chosenPath,
          mtimeMs,
          summary,
        });
      }
    } catch {}

    // 2. Also include non-subagent conversations with summary title/preview
    try {
      const entries = await fs.readdir(convDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.db')) continue;
        const convId = e.name.slice(0, -3);
        if (seenConvIds.has(convId)) continue;
        const summary = summaries.get(convId);
        if (!summary || summary.parentConversationId) continue;
        if (!matchesSource(summary)) continue;
        if (!summary.title && !summary.preview) continue;
        const st = await safeStat(path.join(convDir, e.name));
        const mtimeMs = Math.max(st?.mtimeMs || 0, summary.lastModifiedMs || 0);
        if (mtimeMs < options.sinceMs) continue;

        candidates.push({
          externalId: `${root.prefix}${convId}`,
          transcriptPath: '',
          mtimeMs,
          summary,
        });
      }
    } catch {}
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const labelPrefix = agentType === 'antigravity_cli' ? 'Antigravity CLI' : 'Antigravity';
  const parsed = await mapWithConcurrency(
    candidates.slice(0, options.maxSessions),
    12,
    async (c): Promise<DiscoveredSession | null> => {
      if (c.transcriptPath) {
        const cacheKey = `${agentType}:${c.transcriptPath}:${c.summary?.title || ''}`;
        const cached = getCachedDiscoveredFile(cacheKey, c.mtimeMs);
        if (cached.hit) return cached.session;

        const raw = await safeReadHeadUtf8(c.transcriptPath, DISCOVER_READ_BYTES);
        const rows = parseJsonlLines(raw);
        const turns = extractAntigravityTurns(rows);
        let fallbackCwd = '';

        if (!c.summary?.cwd) {
          for (const r of rows.slice(0, 6)) {
            const contentStr = typeof r.content === 'string' ? r.content : '';
            const wsMatch = contentStr.match(
              /Active Workspaces:[\s\S]{0,160}?-\s*((?:\/|[A-Za-z]:[\\/])[^\r\n]+)/
            );
            if (wsMatch?.[1]) {
              fallbackCwd = wsMatch[1].trim();
              break;
            }
          }
        }

        const title =
          c.summary?.title ||
          c.summary?.preview ||
          deriveTitle(turns, `${labelPrefix} · ${c.externalId.slice(0, 8)}`);

        const session: DiscoveredSession | null =
          turns.length === 0 && !c.summary?.title && !c.summary?.preview
            ? null
            : {
                agentType,
                externalId: c.externalId,
                filePath: c.transcriptPath,
                projectCwd: c.summary?.cwd || fallbackCwd,
                title: title.length > 76 ? `${title.slice(0, 76)}…` : title,
                messageCount: turns.length || (c.summary?.preview ? 1 : 0),
                updatedAt: new Date(c.mtimeMs).toISOString(),
              };
        setCachedDiscoveredFile(cacheKey, c.mtimeMs, session);
        return session;
      }

      const title = c.summary?.title || c.summary?.preview || '';
      if (!title) return null;
      return {
        agentType,
        externalId: c.externalId,
        filePath: '',
        projectCwd: c.summary?.cwd || '',
        title: title.length > 76 ? `${title.slice(0, 76)}…` : title,
        messageCount: c.summary?.preview ? 1 : 0,
        updatedAt: new Date(c.mtimeMs).toISOString(),
      };
    }
  );

  return parsed.filter((s): s is DiscoveredSession => Boolean(s));
}

export const antigravityAdapter: LocalSessionAdapter = {
  agentType: 'antigravity',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const roots: Array<{ dir: string; prefix: string; cliOnly?: boolean; skipCliSource?: boolean }> = [
      { dir: joinRuntimePath(home, '.gemini', 'antigravity'), prefix: '', skipCliSource: true },
      {
        dir: joinRuntimePath(home, '.gemini', 'antigravity-insiders'),
        prefix: 'insiders-',
        skipCliSource: true,
      },
    ];
    const wslHomes = await getRunningWslHomes();
    for (const w of wslHomes) {
      roots.push(
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity'),
          prefix: `wsl-${w.distro}-`,
          skipCliSource: true,
        },
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity-insiders'),
          prefix: `wsl-${w.distro}-insiders-`,
          skipCliSource: true,
        }
      );
    }
    return discoverAntigravityRoots('antigravity', roots, options);
  },
  async readTurns(filePath) {
    if (!filePath) return [];
    const raw = await safeReadUtf8(filePath);
    return extractAntigravityTurns(parseJsonlLines(raw));
  },
};

export const antigravityCliAdapter: LocalSessionAdapter = {
  agentType: 'antigravity_cli',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const roots: Array<{ dir: string; prefix: string; cliOnly?: boolean; skipCliSource?: boolean }> = [
      { dir: joinRuntimePath(home, '.gemini', 'antigravity-cli'), prefix: '' },
      { dir: joinRuntimePath(home, '.gemini', 'antigravity'), prefix: 'appcli-', cliOnly: true },
    ];
    const wslHomes = await getRunningWslHomes();
    for (const w of wslHomes) {
      roots.push(
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity-cli'),
          prefix: `wsl-${w.distro}-`,
        },
        {
          dir: joinWslPath(w.windowsHome, '.gemini', 'antigravity'),
          prefix: `wsl-${w.distro}-appcli-`,
          cliOnly: true,
        }
      );
    }
    return discoverAntigravityRoots('antigravity_cli', roots, options);
  },
  async readTurns(filePath) {
    if (!filePath) return [];
    const raw = await safeReadUtf8(filePath);
    return extractAntigravityTurns(parseJsonlLines(raw));
  },
};

function extractAntigravityTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  // Deduplicate by step_index (latest entry wins, matching Magpie agyStepsIn)
  const stepOrder: number[] = [];
  const byStep = new Map<number, Record<string, unknown>>();
  let fallbackIdx = -1;

  for (const row of rows) {
    const idx =
      typeof row.step_index === 'number'
        ? row.step_index
        : fallbackIdx--;
    if (!byStep.has(idx)) {
      stepOrder.push(idx);
    }
    byStep.set(idx, row);
  }

  const turns: TranscriptTurn[] = [];
  for (const idx of stepOrder) {
    const row = byStep.get(idx);
    if (!row) continue;

    const source = String(row.source || '').toUpperCase();
    const type = String(row.type || '').toUpperCase();
    const rawRole = String(row.role || '').toLowerCase();

    let role: 'user' | 'assistant' | null = null;
    if (source === 'USER_EXPLICIT' || type === 'USER_INPUT' || rawRole === 'user' || rawRole === 'human') {
      role = 'user';
    } else if (
      (source === 'MODEL' && (type === 'PLANNER_RESPONSE' || type === 'RESPONSE')) ||
      rawRole === 'assistant' ||
      rawRole === 'model'
    ) {
      role = 'assistant';
    }

    if (!role) continue;

    const rawText = extractTextFromContent(row.content ?? row.text ?? row.message ?? row.parts);
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text || text.length < 2) continue;

    turns.push({
      index: turns.length,
      role,
      text: text.slice(0, 6000),
      timestamp: typeof row.created_at === 'string' ? row.created_at : undefined,
    });
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 4 & 5. WorkBuddy & CodeBuddy Adapters (参考 Magpie workbuddy.go + transcript_workbuddy.go)
// -----------------------------------------------------------------------------
async function discoverBuddySessions(
  agentType: 'workbuddy' | 'workbuddy_ai' | 'codebuddy',
  baseDirs: string[],
  options: { sinceMs: number; maxSessions: number }
): Promise<DiscoveredSession[]> {
  const allFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
  for (const dir of baseDirs) {
    const found = await walkFiles(
      path.join(dir, 'projects'),
      (fp, name) =>
        name.endsWith('.jsonl') && !fp.includes(`${path.sep}subagents${path.sep}`),
      5,
      options.maxSessions * 2
    );
    allFiles.push(...found);
  }
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const seen = new Set<string>();
  const candidateFiles: Array<{ fullPath: string; mtimeMs: number; externalId: string }> = [];
  for (const file of allFiles) {
    if (file.mtimeMs < options.sinceMs) continue;
    if (candidateFiles.length >= options.maxSessions) break;
    const externalId = path.basename(file.fullPath, '.jsonl');
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    candidateFiles.push({ ...file, externalId });
  }

  const prefix =
    agentType === 'workbuddy_ai'
      ? 'WorkBuddy AI'
      : agentType === 'workbuddy'
      ? 'WorkBuddy'
      : 'CodeBuddy';

  const parsed = await mapWithConcurrency(candidateFiles, 12, async (file) => {
    const cacheKey = `${agentType}:${file.fullPath}`;
    const cached = getCachedDiscoveredFile(cacheKey, file.mtimeMs);
    if (cached.hit) return cached.session;

    const raw = await safeReadHeadUtf8(file.fullPath, DISCOVER_READ_BYTES);
    const rows = parseJsonlLines(raw);

    let cwd = '';
    let customTitle = '';
    let aiTitle = '';

    for (const r of rows) {
      if (!cwd && typeof r.cwd === 'string' && r.cwd.trim()) cwd = r.cwd.trim();
      if (r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) {
        customTitle = r.customTitle.trim();
      }
      if (r.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) {
        aiTitle = r.aiTitle.trim();
      }
      if (r.type === 'custom-title' && typeof r.title === 'string' && r.title.trim()) {
        customTitle = r.title.trim();
      }
      if (r.type === 'ai-title' && typeof r.title === 'string' && r.title.trim()) {
        aiTitle = r.title.trim();
      }
    }

    if (!cwd || (!customTitle && !aiTitle)) {
      const metaPath = file.fullPath.replace(/\.jsonl$/, '.meta.json');
      try {
        const metaRaw = await fs.readFile(metaPath, 'utf8');
        const meta = JSON.parse(metaRaw) as Record<string, unknown>;
        if (!cwd && typeof meta.cwd === 'string') cwd = meta.cwd.trim();
        if (!aiTitle && typeof meta.title === 'string') aiTitle = meta.title.trim();
      } catch {}
    }

    const turns = extractWorkBuddyTurns(rows);
    const session: DiscoveredSession | null =
      turns.length === 0 && !customTitle && !aiTitle
        ? null
        : {
            agentType,
            externalId: file.externalId,
            filePath: file.fullPath,
            projectCwd: cwd,
            title:
              customTitle ||
              aiTitle ||
              deriveTitle(turns, `${prefix} · ${file.externalId.slice(0, 8)}`),
            messageCount: turns.length,
            updatedAt: new Date(file.mtimeMs).toISOString(),
          };
    setCachedDiscoveredFile(cacheKey, file.mtimeMs, session);
    return session;
  });

  return parsed.filter((s): s is DiscoveredSession => Boolean(s));
}

function extractWorkBuddyTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const type = String(row.type || '');
    if (type !== 'message') continue;
    const role = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;

    const rawText = extractTextFromContent(row.content);
    if (!rawText) continue;
    if (role === 'user' && /^@scene:/i.test(rawText.trim())) continue;

    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) continue;

    let ts: string | undefined;
    if (typeof row.timestamp === 'number') {
      ts = new Date(row.timestamp).toISOString();
    } else if (typeof row.timestamp === 'string') {
      ts = row.timestamp;
    }

    turns.push({
      index: turns.length,
      role,
      text: text.slice(0, 6000),
      timestamp: ts,
    });
  }
  return turns;
}

export const workbuddyAdapter: LocalSessionAdapter = {
  agentType: 'workbuddy',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const mainDir = process.env.WORKBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.WORKBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.workbuddy');
    return discoverBuddySessions('workbuddy', [mainDir], options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

export const workbuddyAiAdapter: LocalSessionAdapter = {
  agentType: 'workbuddy_ai',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const mainDir = process.env.WORKBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.WORKBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.workbuddy');
    const intlDir = joinRuntimePath(home, '.workbuddy-ai');
    if (await isSamePath(mainDir, intlDir)) {
      return [];
    }
    return discoverBuddySessions('workbuddy_ai', [intlDir], options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

export const codebuddyAdapter: LocalSessionAdapter = {
  agentType: 'codebuddy',
  async discover(options) {
    const home = getRuntimeHomeDir();
    const wbDir = process.env.WORKBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.WORKBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.workbuddy');
    const cbDir = process.env.CODEBUDDY_CONFIG_DIR?.trim()
      ? expandHome(process.env.CODEBUDDY_CONFIG_DIR)
      : joinRuntimePath(home, '.codebuddy');
    if (await isSamePath(wbDir, cbDir)) {
      return [];
    }
    return discoverBuddySessions('codebuddy', [cbDir], options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

