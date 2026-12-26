import type { PrivacyRulesConfig } from '@/lib/brain/privacy';

export type BrainLayer = 'tasks' | 'notes' | 'kb' | 'sessions';

export type FreshnessStatus = 'fresh' | 'aging' | 'stale';

export interface FreshnessInfo {
  status: FreshnessStatus;
  age_days: number;
  half_life_days: number;
  warning?: string;
}

export type McpWriteMode = 'disabled' | 'full';

export type McpProjectScopeMode = 'all' | 'allowlist' | 'denylist';

export interface McpAccessPolicy {
  mcp_enabled: boolean;
  write_mode: McpWriteMode;
  allowed_layers: Record<BrainLayer, boolean>;
  project_scope_mode: McpProjectScopeMode;
  project_keys: string[];
  egress_redact_enabled: boolean;
}

export type AgentSourceType =
  | 'claude_code'
  | 'claude_desktop'
  | 'codex'
  | 'antigravity'
  | 'antigravity_cli'
  | 'workbuddy'
  | 'workbuddy_ai'
  | 'codebuddy'
  | 'zcode'
  | 't3_code'
  | 'deepseek_harness'
  | 'cursor'
  | 'opencode'
  | 'cline'
  | 'web_import';

export type RecallEngineTier = 'weknora_rerank' | 'weknora_hybrid' | 'sqlite_fts5' | 'mixed';

export const AGENT_SOURCE_META: Record<
  AgentSourceType,
  { label: string; description: string; isLocal: boolean; defaultPathsHint: string }
> = {
  claude_code: {
    label: 'Claude Code',
    description: '自动收集本机 Claude Code 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.claude/projects/**/*.jsonl',
  },
  claude_desktop: {
    label: 'Claude Desktop',
    description: '自动收集本机 Claude Desktop 桌面端对话',
    isLocal: true,
    defaultPathsHint: '~/Library/Application Support/Claude*/claude-code-sessions',
  },
  codex: {
    label: 'Codex',
    description: '自动收集本机 Codex 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.codex/state_*.sqlite & ~/.codex/sessions/**/*.jsonl',
  },
  antigravity: {
    label: 'Antigravity',
    description: '自动收集本机 Antigravity 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.gemini/antigravity/brain & conversation_summaries.db',
  },
  antigravity_cli: {
    label: 'Antigravity CLI',
    description: '自动收集本机 Antigravity 命令行对话',
    isLocal: true,
    defaultPathsHint: '~/.gemini/antigravity-cli/brain & conversation_summaries.db',
  },
  workbuddy: {
    label: 'WorkBuddy',
    description: '自动收集本机 WorkBuddy 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.workbuddy/projects/**/*.jsonl',
  },
  workbuddy_ai: {
    label: 'WorkBuddy AI',
    description: '自动收集本机 WorkBuddy AI 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.workbuddy-ai/projects/**/*.jsonl',
  },
  codebuddy: {
    label: 'CodeBuddy',
    description: '自动收集本机 CodeBuddy 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.codebuddy/projects/**/*.jsonl',
  },
  zcode: {
    label: 'ZCode',
    description: '自动收集本机 ZCode 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.zcode/cli/db/db.sqlite',
  },
  t3_code: {
    label: 'T3 Code',
    description: '自动收集本机 T3 Code 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.t3/userdata/statev2.sqlite',
  },
  deepseek_harness: {
    label: 'DeepSeek Harness',
    description: '自动收集本机 DeepSeek Harness 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.dsh/sessions/**/session*.jsonl(.zstd)',
  },
  cursor: {
    label: 'Cursor',
    description: '自动收集本机 Cursor 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.cursor/projects/*/agent-transcripts & Cursor state.vscdb',
  },
  opencode: {
    label: 'OpenCode',
    description: '自动收集本机 OpenCode 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.local/share/opencode/storage',
  },
  cline: {
    label: 'Cline / RooCode',
    description: '自动收集本机 Cline / RooCode 的历史对话',
    isLocal: true,
    defaultPathsHint: 'VS Code globalStorage/saoudrizwan.claude-dev/tasks',
  },
  web_import: {
    label: '网页 AI 导入',
    description: '导入从 ChatGPT、Claude 等网页端导出的对话',
    isLocal: false,
    defaultPathsHint: '手动上传 JSON / Markdown / 文本',
  },
};

/**
 * 轻量自动聚合的项目筛选视图（由本机 AI 对话中的 project_key 自动派生）
 */
export interface BrainProjectSummary {
  project_key: string;
  name: string;
  root_paths: string[];
  session_count: number;
}

export interface AgentSessionRecord {
  id: string;
  agent_type: AgentSourceType;
  external_id: string;
  file_path: string;
  project_cwd: string;
  project_key: string;
  project_name: string;
  title: string;
  summary_text: string;
  message_count: number;
  session_updated_at: string;
  status: 'discovered' | 'skipped' | 'error';
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface BrainSettingsRecord {
  enabled_agents: Record<AgentSourceType, boolean>;
  privacy_redact_enabled: boolean;
  privacy_rules: PrivacyRulesConfig;
  access_policy: McpAccessPolicy;
  updated_at: string;
}

export interface RecallCitation {
  cite_key: string;
  source_layer: BrainLayer;
  origin_title?: string;
  kb_id?: string;
  kb_name?: string;
  chunk_index?: number;
  engine: 'weknora_rerank' | 'weknora_hybrid' | 'sqlite_fts5' | 'hot_sqlite';
  related_items?: Array<{ layer: BrainLayer; id: string; title: string }>;
}

export interface RecallResultItem {
  layer: BrainLayer;
  layer_label: string;
  id: string;
  title: string;
  snippet: string;
  score: number;
  authority: number;
  project_key?: string;
  project_name?: string;
  kind?: string;
  open_url?: string;
  citation?: RecallCitation;
  meta?: Record<string, unknown>;
  updated_at?: string;
  freshness?: FreshnessInfo;
}

export interface RecallContextResponse {
  query: string;
  routed_mode: 'auto' | 'explicit';
  intent_hint?: string;
  engine_tier: RecallEngineTier;
  degraded_reason?: string;
  searched_layers: BrainLayer[];
  matched_project: { project_key: string; name: string } | null;
  pro_active: boolean;
  upgrade_hint?: string;
  total: number;
  stale_count?: number;
  access_summary?: {
    filtered_by_policy: number;
    redacted_count: number;
    blocked_layers: BrainLayer[];
  };
  items: RecallResultItem[];
}
