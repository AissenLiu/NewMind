import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getDb } from '@/lib/db';
import type {
  AgentSourceType,
  BrainSettingsRecord,
  DigestTargetConfig,
  McpServerMode,
} from '@/lib/brain/types';

export const DIGEST_START_MARKER = '<!-- NEWMIND:BRAIN:START -->';
export const DIGEST_END_MARKER = '<!-- NEWMIND:BRAIN:END -->';

const DEFAULT_ENABLED_AGENTS: Record<AgentSourceType, boolean> = {
  claude_code: true,
  codex: true,
  antigravity: true,
  workbuddy: true,
  codebuddy: true,
  cursor: true,
  opencode: true,
  cline: true,
  web_import: true,
};

export function buildDefaultDigestTargets(): DigestTargetConfig[] {
  const home = os.homedir();
  return [
    {
      id: 'claude-code',
      label: 'Claude Code 全局指令',
      filePath: path.join(home, '.claude', 'CLAUDE.md'),
      enabled: false,
    },
    {
      id: 'codex-cli',
      label: 'Codex CLI 全局指令',
      filePath: path.join(home, '.codex', 'AGENTS.md'),
      enabled: false,
    },
    {
      id: 'gemini-cli',
      label: 'Gemini / Antigravity 全局指令',
      filePath: path.join(home, '.gemini', 'GEMINI.md'),
      enabled: false,
    },
  ];
}

async function inspectDigestTarget(target: DigestTargetConfig): Promise<DigestTargetConfig> {
  try {
    const content = await fs.readFile(target.filePath, 'utf8');
    return {
      ...target,
      exists: true,
      synced:
        content.includes(DIGEST_START_MARKER) && content.includes(DIGEST_END_MARKER),
    };
  } catch {
    return {
      ...target,
      exists: false,
      synced: false,
    };
  }
}

export async function getBrainSettings(): Promise<BrainSettingsRecord> {
  const db = await getDb();
  await db.run(`INSERT OR IGNORE INTO brain_settings (id) VALUES (1)`);
  const row = (await db.get(`SELECT * FROM brain_settings WHERE id = 1`)) as Record<
    string,
    unknown
  >;

  let enabledAgents = { ...DEFAULT_ENABLED_AGENTS };
  try {
    const parsed = JSON.parse(String(row?.enabled_agents_json || '{}'));
    enabledAgents = { ...DEFAULT_ENABLED_AGENTS, ...parsed };
  } catch {}

  let storedTargets: DigestTargetConfig[] = [];
  try {
    const parsed = JSON.parse(String(row?.digest_targets_json || '[]'));
    if (Array.isArray(parsed) && parsed.length > 0) {
      storedTargets = parsed;
    }
  } catch {}

  const defaults = buildDefaultDigestTargets();
  const mergedTargets: DigestTargetConfig[] =
    storedTargets.length > 0
      ? storedTargets
      : defaults;

  const inspectedTargets = await Promise.all(mergedTargets.map(inspectDigestTarget));

  const mcpMode: McpServerMode = row?.mcp_mode === 'full' ? 'full' : 'brain';

  return {
    enabled_agents: enabledAgents,
    auto_distill_enabled: Boolean(row?.auto_distill_enabled),
    distill_interval_minutes: Math.max(5, Number(row?.distill_interval_minutes || 30)),
    distill_lookback_days:
      row?.distill_lookback_days == null || Number(row.distill_lookback_days) <= 0
        ? -1
        : Number(row.distill_lookback_days),
    distill_model_override: String(row?.distill_model_override || ''),
    dream_enabled: Boolean(row?.dream_enabled),
    dream_last_run_at: (row?.dream_last_run_at as string | null) ?? null,
    digest_enabled: Boolean(row?.digest_enabled),
    digest_budget_chars: Math.min(12000, Math.max(1500, Number(row?.digest_budget_chars || 6000))),
    digest_include_why: row?.digest_include_why !== 0 && row?.digest_include_why !== false,
    digest_targets: inspectedTargets,
    digest_last_published_at: (row?.digest_last_published_at as string | null) ?? null,
    mcp_mode: mcpMode,
    updated_at: String(row?.updated_at || new Date().toISOString()),
  };
}

export async function updateBrainSettings(
  patch: Partial<{
    enabled_agents: Partial<Record<AgentSourceType, boolean>>;
    auto_distill_enabled: boolean;
    distill_interval_minutes: number;
    distill_lookback_days: number;
    distill_model_override: string;
    dream_enabled: boolean;
    digest_enabled: boolean;
    digest_budget_chars: number;
    digest_include_why: boolean;
    digest_targets: DigestTargetConfig[];
    mcp_mode: McpServerMode;
  }>
): Promise<BrainSettingsRecord> {
  const current = await getBrainSettings();
  const db = await getDb();
  const now = new Date().toISOString();

  const nextEnabledAgents = patch.enabled_agents
    ? { ...current.enabled_agents, ...patch.enabled_agents }
    : current.enabled_agents;

  const nextTargets = patch.digest_targets
    ? patch.digest_targets.map((t) => ({
        id: t.id,
        label: t.label,
        filePath: t.filePath,
        enabled: Boolean(t.enabled),
      }))
    : current.digest_targets.map((t) => ({
        id: t.id,
        label: t.label,
        filePath: t.filePath,
        enabled: Boolean(t.enabled),
      }));

  await db.run(
    `UPDATE brain_settings
     SET enabled_agents_json = ?,
         auto_distill_enabled = ?,
         distill_interval_minutes = ?,
         distill_lookback_days = ?,
         distill_model_override = ?,
         dream_enabled = ?,
         digest_enabled = ?,
         digest_budget_chars = ?,
         digest_include_why = ?,
         digest_targets_json = ?,
         mcp_mode = ?,
         updated_at = ?
     WHERE id = 1`,
    [
      JSON.stringify(nextEnabledAgents),
      (patch.auto_distill_enabled ?? current.auto_distill_enabled) ? 1 : 0,
      Math.max(5, Math.min(1440, patch.distill_interval_minutes ?? current.distill_interval_minutes)),
      (patch.distill_lookback_days ?? current.distill_lookback_days) === -1
        ? -1
        : Math.max(1, Math.min(3650, patch.distill_lookback_days ?? current.distill_lookback_days)),
      (patch.distill_model_override ?? current.distill_model_override).trim(),
      (patch.dream_enabled ?? current.dream_enabled) ? 1 : 0,
      (patch.digest_enabled ?? current.digest_enabled) ? 1 : 0,
      Math.min(12000, Math.max(1500, patch.digest_budget_chars ?? current.digest_budget_chars)),
      (patch.digest_include_why ?? current.digest_include_why) ? 1 : 0,
      JSON.stringify(nextTargets),
      patch.mcp_mode === 'full' ? 'full' : patch.mcp_mode === 'brain' ? 'brain' : current.mcp_mode,
      now,
    ]
  );

  return getBrainSettings();
}
