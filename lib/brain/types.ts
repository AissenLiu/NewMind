export type BrainLayer = 'tasks' | 'notes' | 'kb' | 'sessions' | 'brain';

export type MemorySourceLayer =
  | 'tasks'
  | 'notes'
  | 'kb'
  | 'sessions'
  | 'manual'
  | 'agent'
  | 'imported';

export type MemoryKind =
  | 'profile'
  | 'preference'
  | 'rule'
  | 'reference'
  | 'fact'
  | 'procedure'
  | 'episode';

export type MemoryScope = 'global' | 'project' | 'agent';

export type MemoryOrigin = 'user' | 'agent' | 'distilled' | 'imported';

export type MemoryStatus = 'active' | 'candidate' | 'archived' | 'superseded';

export type BrainSpaceKind = 'global' | 'project' | 'domain';

export type AgentSourceType =
  | 'claude_code'
  | 'codex'
  | 'antigravity'
  | 'workbuddy'
  | 'codebuddy'
  | 'cursor'
  | 'opencode'
  | 'cline'
  | 'web_import';

export type McpServerMode = 'brain' | 'full';

export const GLOBAL_DEFAULT_KINDS: ReadonlySet<MemoryKind> = new Set([
  'profile',
  'preference',
  'rule',
]);

/**
 * 分级治理：直接影响 AI 全局行为的高权类型，后台蒸馏时默认先进入 candidate 待审核收件箱；
 * 其余事实/决策类（fact / episode / reference / procedure）默认自动生效并标注“自动提取”。
 */
export const HIGH_AUTHORITY_KINDS: ReadonlySet<MemoryKind> = new Set([
  'profile',
  'preference',
  'rule',
]);

export const MEMORY_KIND_META: Record<
  MemoryKind,
  { label: string; shortLabel: string; rank: number; description: string }
> = {
  profile: {
    label: '个人画像',
    shortLabel: '画像',
    rank: 1,
    description: '用户的身份、角色、技术背景与长期关注方向',
  },
  rule: {
    label: '硬性规则',
    shortLabel: '规则',
    rank: 2,
    description: '必须遵守或绝对禁止的红线约束与工作准则',
  },
  preference: {
    label: '个人偏好',
    shortLabel: '偏好',
    rank: 3,
    description: '沟通风格、代码风格、工具链与输出格式偏好',
  },
  procedure: {
    label: '技能与流程',
    shortLabel: '技能',
    rank: 4,
    description: '可复用的标准步骤、发布清单、排错方法或任务 Skill',
  },
  fact: {
    label: '客观事实',
    shortLabel: '事实',
    rank: 5,
    description: '关于项目架构、环境配置或业务的稳定事实',
  },
  reference: {
    label: '参考索引',
    shortLabel: '索引',
    rank: 6,
    description: '关键文档、仓库、服务地址或资源入口位置',
  },
  episode: {
    label: '决策与踩坑',
    shortLabel: '决策',
    rank: 7,
    description: '值得以后回看的关键架构决策、方案取舍与踩坑教训',
  },
};

export const AGENT_SOURCE_META: Record<
  AgentSourceType,
  { label: string; description: string; isLocal: boolean; defaultPathsHint: string }
> = {
  claude_code: {
    label: 'Claude Code',
    description: '扫描 ~/.claude/projects/ 下的原生 JSONL 会话日志',
    isLocal: true,
    defaultPathsHint: '~/.claude/projects/**/*.jsonl',
  },
  codex: {
    label: 'Codex CLI',
    description: '扫描 ~/.codex/sessions/ 下的原生会话日志',
    isLocal: true,
    defaultPathsHint: '~/.codex/sessions/**/*.jsonl',
  },
  antigravity: {
    label: 'Antigravity',
    description: '读取 ~/.gemini/antigravity 会话摘要库与完整对话日志',
    isLocal: true,
    defaultPathsHint: '~/.gemini/antigravity/brain & conversation_summaries.db',
  },
  workbuddy: {
    label: 'WorkBuddy',
    description: '扫描 ~/.workbuddy/projects/ 下的原生对话日志',
    isLocal: true,
    defaultPathsHint: '~/.workbuddy/projects/**/*.jsonl',
  },
  codebuddy: {
    label: 'CodeBuddy',
    description: '扫描 ~/.codebuddy/projects/ 下的原生对话日志',
    isLocal: true,
    defaultPathsHint: '~/.codebuddy/projects/**/*.jsonl',
  },
  cursor: {
    label: 'Cursor',
    description: '读取 Cursor agent-transcripts 与全局状态数据库中的对话',
    isLocal: true,
    defaultPathsHint: '~/.cursor/projects/*/agent-transcripts & Cursor state.vscdb',
  },
  opencode: {
    label: 'OpenCode',
    description: '扫描 OpenCode 本地存储目录中的会话记录',
    isLocal: true,
    defaultPathsHint: '~/.local/share/opencode/storage',
  },
  cline: {
    label: 'Cline / RooCode',
    description: '扫描 VS Code 全局扩展存储中的 Cline / RooCode 会话记录',
    isLocal: true,
    defaultPathsHint: 'VS Code globalStorage/saoudrizwan.claude-dev/tasks',
  },
  web_import: {
    label: '网页 AI 导入',
    description: '导入 ChatGPT / Claude 导出包或手动粘贴的对话记录',
    isLocal: false,
    defaultPathsHint: '手动上传 JSON / Markdown / 文本',
  },
};

export interface BrainSpaceRecord {
  id: string;
  space_key: string;
  name: string;
  description: string;
  kind: BrainSpaceKind;
  root_paths: string[];
  linked_kb_ids: string[];
  linked_folder_ids: string[];
  created_at: string;
  updated_at: string;
  memory_count?: number;
  candidate_count?: number;
  session_count?: number;
}

export interface BrainMemoryRecord {
  id: string;
  space_key: string;
  kind: MemoryKind;
  scope: MemoryScope;
  agent_id: string | null;
  text: string;
  why: string;
  tags: string[];
  origin: MemoryOrigin;
  status: MemoryStatus;
  is_pinned: boolean;
  is_user_edited: boolean;
  source_layer: MemorySourceLayer;
  source_ref_id: string | null;
  source_title: string;
  source_session_id: string | null;
  source_excerpt: string;
  superseded_by: string | null;
  promoted_note_id: string | null;
  use_count: number;
  last_used_at: string | null;
  reinforced_days: string[];
  strength: number;
  created_at: string;
  updated_at: string;
}

export interface AgentSessionRecord {
  id: string;
  agent_type: AgentSourceType;
  external_id: string;
  file_path: string;
  project_cwd: string;
  space_key: string;
  title: string;
  message_count: number;
  cursor_offset: number;
  cursor_hash: string;
  last_distilled_at: string | null;
  session_updated_at: string;
  status: 'discovered' | 'distilled' | 'skipped' | 'error';
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface DigestTargetConfig {
  id: string;
  label: string;
  filePath: string;
  enabled: boolean;
  exists?: boolean;
  synced?: boolean;
}

export interface BrainSettingsRecord {
  enabled_agents: Record<AgentSourceType, boolean>;
  auto_distill_enabled: boolean;
  distill_interval_minutes: number;
  distill_lookback_days: number;
  distill_model_override: string;
  dream_enabled: boolean;
  dream_last_run_at: string | null;
  digest_enabled: boolean;
  digest_budget_chars: number;
  digest_include_why: boolean;
  digest_targets: DigestTargetConfig[];
  digest_last_published_at: string | null;
  mcp_mode: McpServerMode;
  updated_at: string;
}

export interface BrainPromotionSuggestion {
  id: string;
  type: 'to_global' | 'to_note';
  title: string;
  reason: string;
  memory_ids: string[];
  preview_text: string;
}

export interface RecallResultItem {
  layer: BrainLayer;
  layer_label: string;
  id: string;
  title: string;
  snippet: string;
  score: number;
  authority: number;
  space_key?: string;
  kind?: string;
  meta?: Record<string, unknown>;
  updated_at?: string;
}

export interface RecallContextResponse {
  query: string;
  routed_mode: 'auto' | 'explicit';
  searched_layers: BrainLayer[];
  matched_space: { space_key: string; name: string } | null;
  pro_active: boolean;
  upgrade_hint?: string;
  total: number;
  items: RecallResultItem[];
}
