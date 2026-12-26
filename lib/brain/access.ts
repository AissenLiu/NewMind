/**
 * NewMind Context Lake MCP 权限管控与出站安全守卫：
 * - 全局 MCP 熔断开关
 * - 写入级别管控（disabled 全局只读 / review_only 建议写入进待审 / full 完全读写）
 * - 数据源层白名单（记忆 / 笔记 / 知识库 / 待办 / AI 会话）
 * - 项目隔离（全部 / 白名单 / 黑名单）
 * - 敏感度保护（local_only 记忆拦截、#private 笔记拦截、屏蔽目录会话拦截）
 * - 出站强制脱敏（L0 硬密钥永久拦截 + L1 PII 与自定义敏感词脱敏）
 */

import type {
  BrainLayer,
  McpAccessPolicy,
  McpProjectScopeMode,
  McpWriteMode,
} from '@/lib/brain/types';

export const ALL_BRAIN_LAYERS: BrainLayer[] = ['sessions', 'notes', 'kb', 'tasks'];

export const LAYER_DISPLAY_NAME: Record<BrainLayer, string> = {
  brain: '长期记忆',
  notes: '笔记',
  kb: '知识库',
  tasks: '待办',
  sessions: 'AI 会话',
};

export const DEFAULT_MCP_ACCESS_POLICY: McpAccessPolicy = {
  mcp_enabled: true,
  write_mode: 'full',
  allowed_layers: {
    brain: true,
    notes: true,
    kb: true,
    tasks: true,
    sessions: true,
  },
  project_scope_mode: 'all',
  project_keys: [],
  allow_local_only_memories: false,
  egress_redact_enabled: true,
};

function normalizeWriteMode(raw: unknown): McpWriteMode {
  if (raw === 'disabled' || raw === 'review_only' || raw === 'full') return raw;
  return 'full';
}

function normalizeProjectScopeMode(raw: unknown): McpProjectScopeMode {
  if (raw === 'allowlist' || raw === 'denylist' || raw === 'all') return raw;
  return 'all';
}

export function normalizeMcpAccessPolicy(raw: unknown): McpAccessPolicy {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_MCP_ACCESS_POLICY,
      allowed_layers: { ...DEFAULT_MCP_ACCESS_POLICY.allowed_layers },
      project_keys: [],
    };
  }
  const obj = raw as Record<string, unknown>;
  const rawLayers =
    obj.allowed_layers && typeof obj.allowed_layers === 'object'
      ? (obj.allowed_layers as Record<string, unknown>)
      : {};

  const allowedLayers: Record<BrainLayer, boolean> = {
    brain: rawLayers.brain !== false,
    notes: rawLayers.notes !== false,
    kb: rawLayers.kb !== false,
    tasks: rawLayers.tasks !== false,
    sessions: rawLayers.sessions !== false,
  };

  const projectKeys = Array.isArray(obj.project_keys)
    ? Array.from(
        new Set(
          obj.project_keys
            .map((k) => String(k || '').trim())
            .filter((k) => k && k !== 'global' && k !== 'all')
        )
      )
    : [];

  return {
    mcp_enabled: obj.mcp_enabled !== false,
    write_mode: normalizeWriteMode(obj.write_mode),
    allowed_layers: allowedLayers,
    project_scope_mode: normalizeProjectScopeMode(obj.project_scope_mode),
    project_keys: projectKeys,
    allow_local_only_memories: obj.allow_local_only_memories === true,
    egress_redact_enabled: obj.egress_redact_enabled !== false,
  };
}

export function isLayerAllowed(layer: BrainLayer, policy: McpAccessPolicy): boolean {
  return policy.allowed_layers[layer] !== false;
}

export function getAllowedLayers(
  requested: BrainLayer[],
  policy: McpAccessPolicy
): { allowed: BrainLayer[]; blocked: BrainLayer[] } {
  const allowed: BrainLayer[] = [];
  const blocked: BrainLayer[] = [];
  for (const layer of requested) {
    if (isLayerAllowed(layer, policy)) allowed.push(layer);
    else blocked.push(layer);
  }
  return { allowed, blocked };
}

/**
 * 校验某个 project_key 是否在允许访问范围内：
 * - 通用（空字符串或 global）默认放行；
 * - allowlist：仅放行选中的项目 + 通用；
 * - denylist：拒绝选中的项目，其余放行。
 */
export function isProjectAllowed(
  projectKey: string | null | undefined,
  policy: McpAccessPolicy
): boolean {
  const clean = String(projectKey || '').trim();
  if (!clean || clean === 'global') return true;
  if (policy.project_scope_mode === 'all') return true;

  const set = new Set(policy.project_keys.map((k) => k.toLowerCase()));
  const hit = set.has(clean.toLowerCase());
  if (policy.project_scope_mode === 'allowlist') return hit;
  return !hit;
}

/** 简要描述当前是否启用了严格限制（用于顶栏提示点与状态徽标） */
export function summarizeAccessPolicy(policy: McpAccessPolicy): {
  restricted: boolean;
  label: string;
} {
  if (!policy.mcp_enabled) {
    return { restricted: true, label: 'MCP 已暂停' };
  }
  const disabledLayers = ALL_BRAIN_LAYERS.filter((l) => !policy.allowed_layers[l]).length;
  const hasProjectFilter =
    policy.project_scope_mode !== 'all' && policy.project_keys.length > 0;

  if (policy.write_mode === 'disabled') {
    return { restricted: true, label: '全局只读' };
  }
  if (policy.write_mode === 'review_only') {
    return { restricted: true, label: '建议写入' };
  }
  if (disabledLayers > 0 || hasProjectFilter) {
    return { restricted: true, label: '范围受限' };
  }
  return { restricted: false, label: '标准管控' };
}
