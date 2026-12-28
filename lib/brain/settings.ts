import { getDb } from '@/lib/db';
import { bumpDomainVersion, getOrComputeCached } from '@/lib/cache';
import {
  DEFAULT_PRIVACY_RULES,
  normalizePrivacyRules,
  type PrivacyRulesConfig,
} from '@/lib/brain/privacy';
import {
  DEFAULT_MCP_ACCESS_POLICY,
  normalizeMcpAccessPolicy,
} from '@/lib/brain/access';
import type {
  AgentSourceType,
  BrainSettingsRecord,
  McpAccessPolicy,
} from '@/lib/brain/types';

const DEFAULT_ENABLED_AGENTS: Record<AgentSourceType, boolean> = {
  claude_code: true,
  claude_desktop: true,
  codex: true,
  antigravity: true,
  antigravity_cli: true,
  workbuddy: true,
  workbuddy_ai: true,
  codebuddy: true,
  zcode: true,
  t3_code: true,
  deepseek_harness: true,
  kimi: true,
  qoder: true,
  qoder_cn: true,
  pi: true,
  droid: true,
  cursor: true,
  opencode: true,
  cline: true,
  web_import: true,
};

async function loadBrainSettingsFromDb(): Promise<BrainSettingsRecord> {
  const db = await getDb();
  let row = (await db.get(`SELECT * FROM brain_settings WHERE id = 1`)) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    await db.run(`INSERT OR IGNORE INTO brain_settings (id) VALUES (1)`);
    row = (await db.get(`SELECT * FROM brain_settings WHERE id = 1`)) as Record<string, unknown>;
  }

  let enabledAgents = { ...DEFAULT_ENABLED_AGENTS };
  try {
    const parsed = JSON.parse(String(row?.enabled_agents_json || '{}'));
    enabledAgents = { ...DEFAULT_ENABLED_AGENTS, ...parsed };
  } catch {}

  let privacyRules: PrivacyRulesConfig = { ...DEFAULT_PRIVACY_RULES };
  try {
    const parsed = JSON.parse(String(row?.privacy_rules_json || '{}'));
    privacyRules = normalizePrivacyRules(parsed);
  } catch {}

  let accessPolicy: McpAccessPolicy = {
    ...DEFAULT_MCP_ACCESS_POLICY,
    allowed_layers: { ...DEFAULT_MCP_ACCESS_POLICY.allowed_layers },
    project_keys: [],
  };
  try {
    const parsed = JSON.parse(String(row?.access_policy_json || '{}'));
    accessPolicy = normalizeMcpAccessPolicy(parsed);
  } catch {}

  return {
    enabled_agents: enabledAgents,
    privacy_redact_enabled:
      row?.privacy_redact_enabled !== 0 && row?.privacy_redact_enabled !== false,
    privacy_rules: privacyRules,
    access_policy: accessPolicy,
    updated_at: String(row?.updated_at || new Date().toISOString()),
  };
}

export async function getBrainSettings(): Promise<BrainSettingsRecord> {
  return getOrComputeCached({
    key: 'brain:settings',
    ttlMs: 60_000,
    domains: ['brain_settings'],
    loader: loadBrainSettingsFromDb,
  });
}

export async function updateBrainSettings(
  patch: Partial<{
    enabled_agents: Partial<Record<AgentSourceType, boolean>>;
    privacy_redact_enabled: boolean;
    privacy_rules: Partial<PrivacyRulesConfig>;
    access_policy: Partial<McpAccessPolicy>;
  }>
): Promise<BrainSettingsRecord> {
  const current = await getBrainSettings();
  const db = await getDb();
  const now = new Date().toISOString();

  const nextEnabledAgents = patch.enabled_agents
    ? { ...current.enabled_agents, ...patch.enabled_agents }
    : current.enabled_agents;

  const nextPrivacyRules = patch.privacy_rules
    ? normalizePrivacyRules({ ...current.privacy_rules, ...patch.privacy_rules })
    : current.privacy_rules;

  const nextAccessPolicy = patch.access_policy
    ? normalizeMcpAccessPolicy({
        ...current.access_policy,
        ...patch.access_policy,
        allowed_layers: {
          ...current.access_policy.allowed_layers,
          ...(patch.access_policy.allowed_layers ?? {}),
        },
      })
    : current.access_policy;

  await db.run(
    `UPDATE brain_settings
     SET enabled_agents_json = ?,
         privacy_redact_enabled = ?,
         privacy_rules_json = ?,
         access_policy_json = ?,
         updated_at = ?
     WHERE id = 1`,
    [
      JSON.stringify(nextEnabledAgents),
      (patch.privacy_redact_enabled ?? current.privacy_redact_enabled) ? 1 : 0,
      JSON.stringify(nextPrivacyRules),
      JSON.stringify(nextAccessPolicy),
      now,
    ]
  );

  bumpDomainVersion('brain_settings', 'brain');
  return getBrainSettings();
}
