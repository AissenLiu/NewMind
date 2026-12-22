import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentSourceType } from '@/lib/brain/types';

export interface TranscriptTurn {
  index: number;
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

export interface DiscoveredSession {
  agentType: AgentSourceType;
  externalId: string;
  filePath: string;
  projectCwd: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

export interface LocalSessionAdapter {
  agentType: Exclude<AgentSourceType, 'web_import'>;
  discover(options: { sinceMs: number; maxSessions: number }): Promise<DiscoveredSession[]>;
  readTurns(filePath: string, externalId: string): Promise<TranscriptTurn[]>;
}

const MAX_READ_BYTES = 16 * 1024 * 1024; // 16MB cap for full turn reading
const DISCOVER_READ_BYTES = 1024 * 1024; // 1MB cap during discovery so large tool headers don't hide turns

async function safeStat(target: string) {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

async function isSamePath(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([safeStat(a), safeStat(b)]);
  if (!sa || !sb) return false;
  return sa.dev === sb.dev && sa.ino === sb.ino;
}

async function safeReadUtf8(filePath: string, maxBytes = MAX_READ_BYTES): Promise<string> {
  const st = await safeStat(filePath);
  if (!st || !st.isFile()) return '';
  if (st.size <= maxBytes) {
    return fs.readFile(filePath, 'utf8');
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const start = Math.max(0, st.size - maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const firstNewline = text.indexOf('\n');
    return firstNewline !== -1 ? text.slice(firstNewline + 1) : text;
  } finally {
    await fh.close();
  }
}

async function safeReadHeadUtf8(filePath: string, maxBytes = DISCOVER_READ_BYTES): Promise<string> {
  const st = await safeStat(filePath);
  if (!st || !st.isFile()) return '';
  if (st.size <= maxBytes) {
    return fs.readFile(filePath, 'utf8');
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

async function walkFiles(
  rootDir: string,
  predicate: (fullPath: string, name: string) => boolean,
  maxDepth = 5,
  maxFiles = 1200
): Promise<Array<{ fullPath: string; mtimeMs: number }>> {
  const results: Array<{ fullPath: string; mtimeMs: number }> = [];

  async function visit(dir: string, depth: number) {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          entry.name === 'node_modules' ||
          entry.name === '.git' ||
          entry.name === 'subagents'
        ) {
          continue;
        }
        await visit(fullPath, depth + 1);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        const st = await safeStat(fullPath);
        if (st) {
          results.push({ fullPath, mtimeMs: st.mtimeMs });
        }
      }
    }
  }

  await visit(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        if (item.trim()) parts.push(item.trim());
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (
          obj.type === 'tool_use' ||
          obj.type === 'tool_result' ||
          obj.type === 'thinking' ||
          obj.type === 'reasoning'
        ) {
          continue;
        }
        if (typeof obj.text === 'string' && obj.text.trim()) {
          parts.push(obj.text.trim());
        } else if (typeof obj.input_text === 'string' && obj.input_text.trim()) {
          parts.push(obj.input_text.trim());
        } else if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
          parts.push(obj.output_text.trim());
        }
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function cleanUserPromptNoise(text: string): string {
  // If wrapped in <USER_REQUEST> or <user_query>, prefer the user's actual words directly
  const userReq = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (userReq?.[1]?.trim()) {
    return userReq[1].trim();
  }
  const userQuery = text.match(/<user_query>([\s\S]*?)<\/user_query>/i);
  if (userQuery?.[1]?.trim()) {
    return userQuery[1].trim();
  }

  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .replace(/<user_info>[\s\S]*?<\/user_info>/gi, '')
    .replace(/<rules>[\s\S]*?<\/rules>/gi, '')
    .replace(/<\/?USER_REQUEST>/gi, '')
    .replace(/<\/?user_query>/gi, '')
    .trim();
}

function deriveTitle(turns: TranscriptTurn[], fallback: string): string {
  const firstUser = turns.find((t) => t.role === 'user' && t.text.trim().length > 1);
  if (!firstUser) return fallback;
  const firstLine = firstUser.text.split('\n')[0].trim().replace(/\s+/g, ' ');
  return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
}

function parseJsonlLines(raw: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      // tolerate half-written last line
    }
  }
  return out;
}

function fileUriToLocalPath(uri: string): string {
  const raw = uri.trim();
  if (!raw) return '';
  if (!raw.startsWith('file://')) return raw;
  try {
    const u = new URL(raw);
    let p = decodeURIComponent(u.pathname);
    // Windows file:///C:/... -> C:/...
    if (/^\/[A-Za-z]:\//.test(p)) {
      p = p.slice(1);
    }
    return p;
  } catch {
    return raw.replace(/^file:\/\//, '');
  }
}

// -----------------------------------------------------------------------------
// 1. Claude Code Adapter (参考 Magpie claude.go)
// -----------------------------------------------------------------------------
export const claudeCodeAdapter: LocalSessionAdapter = {
  agentType: 'claude_code',
  async discover({ sinceMs, maxSessions }) {
    const roots = [
      path.join(os.homedir(), '.claude', 'projects'),
      path.join(os.homedir(), '.config', 'claude', 'projects'),
    ];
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

function extractClaudeTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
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
// 2. Codex CLI Adapter (参考 Magpie codex.go)
// -----------------------------------------------------------------------------
export const codexAdapter: LocalSessionAdapter = {
  agentType: 'codex',
  async discover({ sinceMs, maxSessions }) {
    const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
    const roots = [
      path.join(codexHome, 'sessions'),
      path.join(codexHome, 'archived_sessions'),
    ];
    const allFiles: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const root of roots) {
      const found = await walkFiles(root, (_fp, name) => name.endsWith('.jsonl'), 5, maxSessions * 2);
      allFiles.push(...found);
    }
    allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();
    for (const file of allFiles) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const externalId = path.basename(file.fullPath, '.jsonl');
      if (seen.has(externalId)) continue;

      const raw = await safeReadHeadUtf8(file.fullPath, DISCOVER_READ_BYTES);
      const rows = parseJsonlLines(raw);
      let cwd = '';
      for (const r of rows) {
        const payload = r.payload as Record<string, unknown> | undefined;
        if (typeof payload?.cwd === 'string' && payload.cwd.trim()) {
          cwd = payload.cwd.trim();
          break;
        }
        if (typeof r.cwd === 'string' && r.cwd.trim()) {
          cwd = r.cwd.trim();
          break;
        }
      }
      const turns = extractCodexTurns(rows);
      if (turns.length === 0) continue;
      seen.add(externalId);

      sessions.push({
        agentType: 'codex',
        externalId,
        filePath: file.fullPath,
        projectCwd: cwd,
        title: deriveTitle(turns, `Codex · ${externalId.slice(0, 10)}`),
        messageCount: turns.length,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    }
    return sessions;
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractCodexTurns(parseJsonlLines(raw));
  },
};

function extractCodexTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const payload = (row.payload as Record<string, unknown> | undefined) ?? row;
    const kind = String(row.type || '');

    if (
      kind === 'event_msg' &&
      payload.type === 'user_message' &&
      typeof payload.message === 'string'
    ) {
      const text = cleanUserPromptNoise(payload.message);
      if (text) {
        turns.push({ index: turns.length, role: 'user', text: text.slice(0, 6000) });
      }
      continue;
    }

    if (kind === 'response_item' || payload.type === 'message') {
      const role =
        payload.role === 'user' ? 'user' : payload.role === 'assistant' ? 'assistant' : null;
      if (!role) continue;
      const rawText = extractTextFromContent(payload.content);
      const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
      if (!text) continue;
      turns.push({
        index: turns.length,
        role,
        text: text.slice(0, 6000),
        timestamp: typeof row.timestamp === 'string' ? row.timestamp : undefined,
      });
    }
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 3. Antigravity Adapter (参考 Magpie agy.go + antigravity_app.go)
// 读取 conversation_summaries.db（真实标题、项目路径、过滤子 Agent）
// 以及 brain/<id>/.system_generated/logs/transcript_full.jsonl（真实 step 格式）
// -----------------------------------------------------------------------------
interface AgySummaryRow {
  title: string;
  preview: string;
  cwd: string;
  lastModifiedMs: number;
  parentConversationId: string;
}

async function readAntigravitySummaries(baseDir: string): Promise<Map<string, AgySummaryRow>> {
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  const map = new Map<string, AgySummaryRow>();
  if (!(await safeStat(dbPath))) return map;

  const sqlite3 = (await import('sqlite3')).default;
  const { open } = await import('sqlite');
  let conn;
  try {
    conn = await open({
      filename: dbPath,
      driver: sqlite3.Database,
      mode: sqlite3.OPEN_READONLY,
    });

    let rows: Array<Record<string, unknown>> = [];
    const queries = [
      'SELECT conversation_id, title, preview, workspace_uris, last_modified_time, parent_conversation_id FROM conversation_summaries',
      "SELECT conversation_id, title, preview, workspace_uris, last_modified_time, '' AS parent_conversation_id FROM conversation_summaries",
      "SELECT conversation_id, title, '' AS preview, workspace_uris, last_modified_time, '' AS parent_conversation_id FROM conversation_summaries",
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
        if (!Number.isNaN(parsed)) lastMs = parsed;
      }

      map.set(id, {
        title: String(r.title || '').trim(),
        preview: String(r.preview || '').trim(),
        cwd,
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

export const antigravityAdapter: LocalSessionAdapter = {
  agentType: 'antigravity',
  async discover({ sinceMs, maxSessions }) {
    const home = os.homedir();
    const roots = [
      { dir: path.join(home, '.gemini', 'antigravity'), prefix: '' },
      { dir: path.join(home, '.gemini', 'antigravity-insiders'), prefix: 'insiders-' },
    ];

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

      // 1. Scan brain/<convId> folders for plain-text transcripts (transcript_full.jsonl preferred)
      try {
        const dirs = await fs.readdir(brainDir, { withFileTypes: true });
        for (const d of dirs) {
          if (!d.isDirectory()) continue;
          const convId = d.name;
          const summary = summaries.get(convId);
          // Skip subagent conversations (Magpie agyFold)
          if (summary?.parentConversationId) continue;

          const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
          const fullPath = path.join(logsDir, 'transcript_full.jsonl');
          const compactPath = path.join(logsDir, 'transcript.jsonl');
          const fullStat = await safeStat(fullPath);
          const compactStat = !fullStat ? await safeStat(compactPath) : null;
          const chosenPath = fullStat ? fullPath : compactStat ? compactPath : '';
          const chosenStat = fullStat || compactStat;

          if (!chosenStat || !chosenStat.isFile()) continue;
          const mtimeMs = Math.max(chosenStat.mtimeMs, summary?.lastModifiedMs || 0);
          if (mtimeMs < sinceMs) continue;

          seenConvIds.add(convId);
          candidates.push({
            externalId: `${root.prefix}${convId}`,
            transcriptPath: chosenPath,
            mtimeMs,
            summary,
          });
        }
      } catch {}

      // 2. Also include conversations present in conversation_summaries.db + conversations/<id>.db
      //    that might have a transcript or summary even if brain folder wasn't found above
      try {
        const entries = await fs.readdir(convDir, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isFile() || !e.name.endsWith('.db')) continue;
          const convId = e.name.slice(0, -3);
          if (seenConvIds.has(convId)) continue;
          const summary = summaries.get(convId);
          if (!summary || summary.parentConversationId) continue;
          if (!summary.title && !summary.preview) continue;
          const st = await safeStat(path.join(convDir, e.name));
          const mtimeMs = Math.max(st?.mtimeMs || 0, summary.lastModifiedMs || 0);
          if (mtimeMs < sinceMs) continue;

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

    const sessions: DiscoveredSession[] = [];
    for (const c of candidates.slice(0, maxSessions)) {
      let turns: TranscriptTurn[] = [];
      let fallbackCwd = '';

      if (c.transcriptPath) {
        const raw = await safeReadHeadUtf8(c.transcriptPath, DISCOVER_READ_BYTES);
        const rows = parseJsonlLines(raw);
        turns = extractAntigravityTurns(rows);

        if (!c.summary?.cwd) {
          for (const r of rows.slice(0, 6)) {
            const contentStr = typeof r.content === 'string' ? r.content : '';
            const wsMatch = contentStr.match(/Active Workspaces:[\s\S]{0,160}?-\s*(\/[^\s\n]+)/);
            if (wsMatch?.[1]) {
              fallbackCwd = wsMatch[1];
              break;
            }
          }
        }
      }

      const title =
        c.summary?.title ||
        c.summary?.preview ||
        deriveTitle(turns, `Antigravity · ${c.externalId.slice(0, 8)}`);

      if (turns.length === 0 && !c.summary?.title && !c.summary?.preview) continue;

      sessions.push({
        agentType: 'antigravity',
        externalId: c.externalId,
        filePath: c.transcriptPath,
        projectCwd: c.summary?.cwd || fallbackCwd,
        title: title.length > 76 ? `${title.slice(0, 76)}…` : title,
        messageCount: turns.length || (c.summary?.preview ? 1 : 0),
        updatedAt: new Date(c.mtimeMs).toISOString(),
      });
    }

    return sessions;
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
  agentType: 'workbuddy' | 'codebuddy',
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

  const sessions: DiscoveredSession[] = [];
  const seen = new Set<string>();

  for (const file of allFiles) {
    if (file.mtimeMs < options.sinceMs) continue;
    if (sessions.length >= options.maxSessions) break;

    const externalId = path.basename(file.fullPath, '.jsonl');
    if (seen.has(externalId)) continue;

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

    // Check sidecar <id>.meta.json for cwd / title (Magpie workbuddy.go)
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
    if (turns.length === 0 && !customTitle && !aiTitle) continue;
    seen.add(externalId);

    const prefix = agentType === 'workbuddy' ? 'WorkBuddy' : 'CodeBuddy';
    sessions.push({
      agentType,
      externalId,
      filePath: file.fullPath,
      projectCwd: cwd,
      title:
        customTitle ||
        aiTitle ||
        deriveTitle(turns, `${prefix} · ${externalId.slice(0, 8)}`),
      messageCount: turns.length,
      updatedAt: new Date(file.mtimeMs).toISOString(),
    });
  }

  return sessions;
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
    const home = os.homedir();
    const mainDir = process.env.WORKBUDDY_CONFIG_DIR?.trim() || path.join(home, '.workbuddy');
    const intlDir = path.join(home, '.workbuddy-ai');
    const dirs = [mainDir];
    if (!(await isSamePath(mainDir, intlDir))) {
      dirs.push(intlDir);
    }
    return discoverBuddySessions('workbuddy', dirs, options);
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    return extractWorkBuddyTurns(parseJsonlLines(raw));
  },
};

export const codebuddyAdapter: LocalSessionAdapter = {
  agentType: 'codebuddy',
  async discover(options) {
    const home = os.homedir();
    const wbDir = process.env.WORKBUDDY_CONFIG_DIR?.trim() || path.join(home, '.workbuddy');
    const cbDir = process.env.CODEBUDDY_CONFIG_DIR?.trim() || path.join(home, '.codebuddy');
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

// -----------------------------------------------------------------------------
// 6. Cursor Adapter (参考 Magpie cursor.go + cursor_editor.go)
// 优先读 ~/.cursor/projects/*/agent-transcripts/**/*.jsonl + globalStorage cursorDiskKV
// -----------------------------------------------------------------------------
function getCursorConfigDir(): string {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Cursor', 'User');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Cursor', 'User');
  }
  return path.join(home, '.config', 'Cursor', 'User');
}

async function readCursorGlobalComposers(globalDbPath: string): Promise<
  Array<{ id: string; name: string; cwd: string; updatedMs: number }>
> {
  if (!(await safeStat(globalDbPath))) return [];
  const sqlite3 = (await import('sqlite3')).default;
  const { open } = await import('sqlite');
  let conn;
  try {
    conn = await open({
      filename: globalDbPath,
      driver: sqlite3.Database,
      mode: sqlite3.OPEN_READONLY,
    });
    // Indexed range scan matching Magpie cursor_editor.go
    const rows = (await conn.all(
      `SELECT value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' LIMIT 300`
    )) as Array<{ value: string }>;

    const out: Array<{ id: string; name: string; cwd: string; updatedMs: number }> = [];
    for (const r of rows) {
      try {
        const m = JSON.parse(r.value) as {
          composerId?: string;
          name?: string;
          lastUpdatedAt?: number;
          createdAt?: number;
          workspaceIdentifier?: { uri?: { fsPath?: string } };
        };
        if (!m.composerId) continue;
        out.push({
          id: m.composerId,
          name: (m.name || '').trim(),
          cwd: (m.workspaceIdentifier?.uri?.fsPath || '').trim(),
          updatedMs: Number(m.lastUpdatedAt || m.createdAt || 0),
        });
      } catch {}
    }
    return out;
  } catch {
    return [];
  } finally {
    if (conn) {
      try {
        await conn.close();
      } catch {}
    }
  }
}

export const cursorAdapter: LocalSessionAdapter = {
  agentType: 'cursor',
  async discover({ sinceMs, maxSessions }) {
    const cursorDataRoot =
      process.env.CURSOR_DATA_DIR?.trim() || path.join(os.homedir(), '.cursor');
    const globalDbPath = path.join(getCursorConfigDir(), 'globalStorage', 'state.vscdb');
    const composers = await readCursorGlobalComposers(globalDbPath);
    const composerMap = new Map(composers.map((c) => [c.id, c]));

    // 1. Scan newer ~/.cursor/projects/*/agent-transcripts/**/*.jsonl
    const transcriptFiles = await walkFiles(
      path.join(cursorDataRoot, 'projects'),
      (fp, name) =>
        name.endsWith('.jsonl') &&
        fp.includes(`${path.sep}agent-transcripts${path.sep}`) &&
        !fp.includes(`${path.sep}subagents${path.sep}`),
      5,
      maxSessions * 2
    );

    const sessions: DiscoveredSession[] = [];
    const seen = new Set<string>();

    for (const f of transcriptFiles) {
      if (f.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const id = path.basename(f.fullPath, '.jsonl');
      if (seen.has(id)) continue;

      const raw = await safeReadHeadUtf8(f.fullPath, DISCOVER_READ_BYTES);
      const turns = extractCursorTranscriptTurns(parseJsonlLines(raw));
      if (turns.length === 0) continue;
      seen.add(id);

      const meta = composerMap.get(id);
      sessions.push({
        agentType: 'cursor',
        externalId: id,
        filePath: f.fullPath,
        projectCwd: meta?.cwd || '',
        title: meta?.name || deriveTitle(turns, `Cursor · ${id.slice(0, 8)}`),
        messageCount: turns.length,
        updatedAt: new Date(Math.max(f.mtimeMs, meta?.updatedMs || 0)).toISOString(),
      });
    }

    return sessions;
  },
  async readTurns(filePath) {
    if (!filePath.endsWith('.jsonl')) return [];
    const raw = await safeReadUtf8(filePath);
    return extractCursorTranscriptTurns(parseJsonlLines(raw));
  },
};

function extractCursorTranscriptTurns(rows: Array<Record<string, unknown>>): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const row of rows) {
    const role = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    const rawText = extractTextFromContent(
      (row.message as Record<string, unknown> | undefined)?.content ?? row.content ?? row.text
    );
    const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
    if (!text) continue;
    turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
  }
  return turns;
}

// -----------------------------------------------------------------------------
// 7. OpenCode Adapter
// -----------------------------------------------------------------------------
export const opencodeAdapter: LocalSessionAdapter = {
  agentType: 'opencode',
  async discover({ sinceMs, maxSessions }) {
    const baseDir = path.join(os.homedir(), '.local', 'share', 'opencode', 'storage', 'session');
    const files = await walkFiles(baseDir, (_fp, name) => name.endsWith('.json'), 4, maxSessions * 2);

    const sessions: DiscoveredSession[] = [];
    for (const file of files) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const raw = await safeReadHeadUtf8(file.fullPath, 256 * 1024);
      try {
        const meta = JSON.parse(raw) as Record<string, unknown>;
        const id = String(meta.id || path.basename(file.fullPath, '.json'));
        const cwd = typeof meta.directory === 'string' ? meta.directory : '';
        const title =
          typeof meta.title === 'string' && meta.title.trim()
            ? meta.title.trim()
            : `OpenCode · ${id.slice(0, 8)}`;
        sessions.push({
          agentType: 'opencode',
          externalId: id,
          filePath: file.fullPath,
          projectCwd: cwd,
          title,
          messageCount: 1,
          updatedAt: new Date(file.mtimeMs).toISOString(),
        });
      } catch {
        continue;
      }
    }
    return sessions;
  },
  async readTurns(filePath, externalId) {
    const storageRoot = path.join(os.homedir(), '.local', 'share', 'opencode', 'storage');
    const msgDir = path.join(storageRoot, 'message', externalId);
    const msgFiles = await walkFiles(msgDir, (_fp, name) => name.endsWith('.json'), 2, 200);
    msgFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const turns: TranscriptTurn[] = [];
    for (const mf of msgFiles) {
      const raw = await safeReadUtf8(mf.fullPath, 64 * 1024);
      try {
        const obj = JSON.parse(raw) as Record<string, unknown>;
        const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
        if (!role) continue;
        const text = extractTextFromContent(obj.content ?? obj.text ?? obj.summary);
        if (!text) continue;
        turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
      } catch {}
    }
    if (turns.length === 0) {
      const raw = await safeReadUtf8(filePath, 512 * 1024);
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (Array.isArray(parsed.messages)) {
          for (const m of parsed.messages) {
            if (!m || typeof m !== 'object') continue;
            const obj = m as Record<string, unknown>;
            const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
            if (!role) continue;
            const text = extractTextFromContent(obj.content ?? obj.text);
            if (text) turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
          }
        }
      } catch {}
    }
    return turns;
  },
};

// -----------------------------------------------------------------------------
// 8. Cline / RooCode Adapter
// -----------------------------------------------------------------------------
function getVsCodeGlobalStorageDirs(): string[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage'),
      path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage'),
    ];
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [
      path.join(appData, 'Code', 'User', 'globalStorage'),
      path.join(appData, 'Cursor', 'User', 'globalStorage'),
    ];
  }
  return [
    path.join(home, '.config', 'Code', 'User', 'globalStorage'),
    path.join(home, '.config', 'Cursor', 'User', 'globalStorage'),
  ];
}

export const clineAdapter: LocalSessionAdapter = {
  agentType: 'cline',
  async discover({ sinceMs, maxSessions }) {
    const extIds = ['saoudrizwan.claude-dev', 'rooveterinaryinc.roo-cline'];
    const files: Array<{ fullPath: string; mtimeMs: number }> = [];
    for (const root of getVsCodeGlobalStorageDirs()) {
      for (const extId of extIds) {
        const tasksDir = path.join(root, extId, 'tasks');
        const found = await walkFiles(
          tasksDir,
          (_fp, name) => name === 'api_conversation_history.json',
          3,
          maxSessions
        );
        files.push(...found);
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const sessions: DiscoveredSession[] = [];
    for (const file of files) {
      if (file.mtimeMs < sinceMs) continue;
      if (sessions.length >= maxSessions) break;
      const turns = await this.readTurns(file.fullPath, '');
      if (turns.length === 0) continue;
      const taskId = path.basename(path.dirname(file.fullPath));
      sessions.push({
        agentType: 'cline',
        externalId: taskId,
        filePath: file.fullPath,
        projectCwd: '',
        title: deriveTitle(turns, `Cline · ${taskId}`),
        messageCount: turns.length,
        updatedAt: new Date(file.mtimeMs).toISOString(),
      });
    }
    return sessions;
  },
  async readTurns(filePath) {
    const raw = await safeReadUtf8(filePath);
    const turns: TranscriptTurn[] = [];
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const role = obj.role === 'user' ? 'user' : obj.role === 'assistant' ? 'assistant' : null;
          if (!role) continue;
          const rawText = extractTextFromContent(obj.content);
          const text = role === 'user' ? cleanUserPromptNoise(rawText) : rawText;
          if (!text) continue;
          turns.push({ index: turns.length, role, text: text.slice(0, 6000) });
        }
      }
    } catch {}
    return turns;
  },
};

export const LOCAL_SESSION_ADAPTERS: Record<
  Exclude<AgentSourceType, 'web_import'>,
  LocalSessionAdapter
> = {
  antigravity: antigravityAdapter,
  claude_code: claudeCodeAdapter,
  workbuddy: workbuddyAdapter,
  codebuddy: codebuddyAdapter,
  codex: codexAdapter,
  cursor: cursorAdapter,
  opencode: opencodeAdapter,
  cline: clineAdapter,
};
