import type { PrivacyRulesConfig } from '@/lib/brain/privacy';

export type BrainLayer = 'tasks' | 'notes' | 'kb' | 'sessions' | 'ideas';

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
  | 'kimi'
  | 'qoder'
  | 'qoder_cn'
  | 'pi'
  | 'droid'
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
    description: '自动收集本机及 WSL 中 Claude Code 的历史对话',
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
    description: '自动收集本机多账号及 WSL 中 Codex 的历史对话（含 .zst 压缩历史）',
    isLocal: true,
    defaultPathsHint: '~/.codex*/state_*.sqlite & sessions/**/*.jsonl(.zst)',
  },
  antigravity: {
    label: 'Antigravity',
    description: '自动收集本机及 WSL 中 Antigravity 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.gemini/antigravity/brain & conversation_summaries.db',
  },
  antigravity_cli: {
    label: 'Antigravity CLI',
    description: '自动收集本机及 WSL 中 Antigravity 命令行对话',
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
    defaultPathsHint: '$T3CODE_HOME / ~/.t3/{userdata,dev}/statev2.sqlite',
  },
  deepseek_harness: {
    label: 'DeepSeek Harness',
    description: '自动收集本机 DeepSeek Harness 的历史对话',
    isLocal: true,
    defaultPathsHint: '$DSH_HOME / ~/.dsh/sessions/**/session*.jsonl(.zstd)',
  },
  kimi: {
    label: 'Kimi Code',
    description: '自动收集本机及 WSL 中 Kimi Code 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.kimi-code/sessions/**/agents/main/wire.jsonl',
  },
  qoder: {
    label: 'Qoder',
    description: '自动收集本机 Qoder CLI 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.qoder/projects/**/*.jsonl',
  },
  qoder_cn: {
    label: 'Qoder CN',
    description: '自动收集本机 Qoder 国区版 CLI 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.qoder-cn/projects/**/*.jsonl',
  },
  pi: {
    label: 'Pi / PI-Desktop',
    description: '自动收集本机及 WSL 中 Pi 与 PI-Desktop 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.pi/agent/sessions/*/*.jsonl',
  },
  droid: {
    label: 'Factory Droid',
    description: '自动收集本机 Factory Droid 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.factory/sessions/**/*.jsonl',
  },
  cursor: {
    label: 'Cursor',
    description: '自动收集本机 Cursor CLI 与编辑器的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.cursor/chats/**/store.db, agent-transcripts & state.vscdb',
  },
  opencode: {
    label: 'OpenCode',
    description: '自动收集本机及 WSL 中 OpenCode 的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.local/share/opencode/opencode.db & storage',
  },
  cline: {
    label: 'Cline / RooCode',
    description: '自动收集本机 Cline CLI 及 VS Code / Cursor 插件的历史对话',
    isLocal: true,
    defaultPathsHint: '~/.cline/data/sessions & VS Code globalStorage/saoudrizwan.claude-dev',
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
