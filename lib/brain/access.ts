/**
 * NewMind AI 连接访问权限与出站安全守卫：
 * - 全局外部 AI 访问总开关
 * - 写入级别控制（disabled 仅允许读取 / full 允许读取和写入）
 * - 数据源白名单（笔记 / 知识库 / 待办 / AI 对话）
 * - 项目隔离（全部 / 白名单 / 黑名单）
 * - 隐私保护（#private 笔记拦截、屏蔽目录对话拦截）
 * - 出站自动隐藏敏感信息（硬密钥始终隐藏 + 个人信息与自定义敏感词隐藏）
 */

import type {
  BrainLayer,
  McpAccessPolicy,
  McpProjectScopeMode,
  McpWriteMode,
} from '@/lib/brain/types';

export const ALL_BRAIN_LAYERS: BrainLayer[] = ['sessions', 'notes', 'kb', 'tasks', 'ideas'];

export const LAYER_DISPLAY_NAME: Record<BrainLayer, string> = {
  notes: '笔记',
  kb: '知识库',
  tasks: '待办',
  sessions: 'AI 对话',
  ideas: '灵感白板',
};

export const DEFAULT_MCP_ACCESS_POLICY: McpAccessPolicy = {
  mcp_enabled: true,
  write_mode: 'full',
  allowed_layers: {
    notes: true,
    kb: true,
    tasks: true,
    sessions: true,
    ideas: true,
  },
  project_scope_mode: 'all',
  project_keys: [],
  egress_redact_enabled: true,
};

function normalizeWriteMode(raw: unknown): McpWriteMode {
  return raw === 'disabled' ? 'disabled' : 'full';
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
    notes: rawLayers.notes !== false,
    kb: rawLayers.kb !== false,
    tasks: rawLayers.tasks !== false,
    sessions: rawLayers.sessions !== false,
    ideas: rawLayers.ideas !== false,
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
    return { restricted: true, label: '已暂停连接' };
  }
  const disabledLayers = ALL_BRAIN_LAYERS.filter((l) => !policy.allowed_layers[l]).length;
  const hasProjectFilter =
    policy.project_scope_mode !== 'all' && policy.project_keys.length > 0;

  if (policy.write_mode === 'disabled') {
    return { restricted: true, label: '仅允许读取' };
  }
  if (disabledLayers > 0 || hasProjectFilter) {
    return { restricted: true, label: '已限制范围' };
  }
  return { restricted: false, label: '正常开放' };
}
