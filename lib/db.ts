import sqlite3 from 'sqlite3';
import { open, Database } from 'sqlite';
import path from 'path';

let db: Database<sqlite3.Database, sqlite3.Statement> | null = null;
let schemaReadyPromise: Promise<void> | null = null;

export function getDbPath(): string {
  return process.env.DATABASE_PATH
    ? path.resolve(process.env.DATABASE_PATH)
    : path.join(process.cwd(), 'database.sqlite');
}

export function getNoteAssetsDir(): string {
  return path.join(path.dirname(getDbPath()), 'note-assets');
}

export function getWeKnoraDataDir(): string {
  return path.join(path.dirname(getDbPath()), 'weknora-data');
}

async function ensureColumn(
  currentDb: Database<sqlite3.Database, sqlite3.Statement>,
  table: string,
  column: string,
  definition: string
) {
  try {
    await currentDb.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  } catch {
    // Column already exists
  }
}

async function ensureSchema(currentDb: Database<sqlite3.Database, sqlite3.Statement>) {
  // 连接级并发与性能加固
  await currentDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
  `);

  await currentDb.exec(`
    -- ==================== L1 日常效率工作台（免费） ====================

    CREATE TABLE IF NOT EXISTS commands (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      tasks TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT 0,
      date TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '',
      reminder_time TEXT,
      reminder_type TEXT,
      bot_id TEXT,
      is_reminded BOOLEAN NOT NULL DEFAULT 0,
      bot_mentions TEXT,
      bot_mention_all BOOLEAN NOT NULL DEFAULT 0,
      bot_custom_message TEXT,
      is_pinned BOOLEAN NOT NULL DEFAULT 0,
      tag_text TEXT,
      tag_color TEXT,
      completed_at TEXT,
      priority TEXT NOT NULL DEFAULT 'none',
      notes TEXT NOT NULL DEFAULT '',
      subtasks TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      api_base TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
      api_key TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT 'gpt-4o',
      app_icon TEXT NOT NULL DEFAULT 'graphite',
      license_key TEXT NOT NULL DEFAULT '',
      license_activated_at TEXT,
      trial_started_at TEXT,
      trial_last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      report_type TEXT NOT NULL DEFAULT 'daily',
      report_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      webhook TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS countdowns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      display_unit TEXT NOT NULL DEFAULT 'day',
      mode TEXT NOT NULL DEFAULT 'absolute',
      target_at TEXT,
      cycle_type TEXT,
      cycle_value TEXT,
      time_of_day TEXT,
      is_active BOOLEAN NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pomodoro_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      work_minutes INTEGER NOT NULL DEFAULT 25,
      short_break_minutes INTEGER NOT NULL DEFAULT 5,
      long_break_minutes INTEGER NOT NULL DEFAULT 15,
      long_break_interval INTEGER NOT NULL DEFAULT 4,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pomodoro_sessions (
      id TEXT PRIMARY KEY,
      session_type TEXT NOT NULL,
      planned_minutes INTEGER NOT NULL DEFAULT 25,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      status TEXT NOT NULL DEFAULT 'completed'
    );

    CREATE TABLE IF NOT EXISTS clipboard_history (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS widget_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_migrations (
      key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ==================== 统一模型池与场景绑定 ====================

    CREATE TABLE IF NOT EXISTS ai_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'openai_compat',
      api_base TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      models_json TEXT NOT NULL DEFAULT '[]',
      is_local BOOLEAN NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_scene_bindings (
      scene TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL DEFAULT '',
      model_name TEXT NOT NULL DEFAULT '',
      extra_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ==================== L2 双链笔记（Pro） ====================

    CREATE TABLE IF NOT EXISTS note_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_expanded BOOLEAN NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '未命名笔记',
      content TEXT NOT NULL DEFAULT '',
      folder_id TEXT,
      is_pinned BOOLEAN NOT NULL DEFAULT 0,
      is_daily BOOLEAN NOT NULL DEFAULT 0,
      daily_date TEXT,
      word_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS note_links (
      source_id TEXT NOT NULL,
      target_id TEXT,
      target_title TEXT NOT NULL,
      context_snippet TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS note_tags (
      note_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (note_id, tag)
    );

    -- ==================== L3 外部资料知识库 & WeKnora 底座（Pro） ====================

    CREATE TABLE IF NOT EXISTS kb_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      engine_mode TEXT NOT NULL DEFAULT 'embedded',
      external_base_url TEXT NOT NULL DEFAULT '',
      external_api_key TEXT NOT NULL DEFAULT '',
      embedding_source TEXT NOT NULL DEFAULT 'remote',
      embedding_api_base TEXT NOT NULL DEFAULT '',
      embedding_api_key TEXT NOT NULL DEFAULT '',
      embedding_model TEXT NOT NULL DEFAULT '',
      embedding_dimensions INTEGER NOT NULL DEFAULT 1536,
      rerank_enabled BOOLEAN NOT NULL DEFAULT 0,
      rerank_source TEXT NOT NULL DEFAULT 'remote',
      rerank_api_base TEXT NOT NULL DEFAULT '',
      rerank_api_key TEXT NOT NULL DEFAULT '',
      rerank_model TEXT NOT NULL DEFAULT '',
      vlm_enabled BOOLEAN NOT NULL DEFAULT 0,
      vlm_api_base TEXT NOT NULL DEFAULT '',
      vlm_api_key TEXT NOT NULL DEFAULT '',
      vlm_model TEXT NOT NULL DEFAULT '',
      cloud_parser_provider TEXT NOT NULL DEFAULT 'none',
      cloud_parser_api_key TEXT NOT NULL DEFAULT '',
      ollama_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
      sys_memories_kb_id TEXT NOT NULL DEFAULT '',
      sys_notes_kb_id TEXT NOT NULL DEFAULT '',
      sys_sessions_kb_id TEXT NOT NULL DEFAULT '',
      sys_wiki_kb_id TEXT NOT NULL DEFAULT '',
      weknora_embedding_model_id TEXT NOT NULL DEFAULT '',
      weknora_chat_model_id TEXT NOT NULL DEFAULT '',
      weknora_rerank_model_id TEXT NOT NULL DEFAULT '',
      weknora_vlm_model_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kb_permissions (
      kb_id TEXT PRIMARY KEY,
      mcp_access TEXT NOT NULL DEFAULT 'readonly',
      kb_role TEXT NOT NULL DEFAULT 'user',
      is_hidden_in_ui BOOLEAN NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kb_document_meta (
      knowledge_id TEXT PRIMARY KEY,
      kb_id TEXT NOT NULL,
      source_origin TEXT NOT NULL DEFAULT 'ui',
      title TEXT NOT NULL DEFAULT '',
      file_type TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ==================== L4 & L5 One Brain Context Lake（Pro） ====================

    CREATE TABLE IF NOT EXISTS brain_memories (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL DEFAULT '',
      project_name TEXT NOT NULL DEFAULT '',
      project_root TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'fact',
      scope TEXT NOT NULL DEFAULT 'global',
      agent_id TEXT,
      text TEXT NOT NULL,
      why TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      origin TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      privacy_level TEXT NOT NULL DEFAULT 'normal',
      content_hash TEXT NOT NULL DEFAULT '',
      is_pinned BOOLEAN NOT NULL DEFAULT 0,
      is_user_edited BOOLEAN NOT NULL DEFAULT 0,
      source_layer TEXT NOT NULL DEFAULT 'manual',
      source_ref_id TEXT,
      source_title TEXT NOT NULL DEFAULT '',
      source_session_id TEXT,
      source_excerpt TEXT NOT NULL DEFAULT '',
      superseded_by TEXT,
      promoted_note_id TEXT,
      use_count INTEGER NOT NULL DEFAULT 0,
      last_used_at TEXT,
      reinforced_days_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS brain_dismissed (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      norm_text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      agent_type TEXT NOT NULL,
      external_id TEXT NOT NULL,
      file_path TEXT NOT NULL DEFAULT '',
      project_cwd TEXT NOT NULL DEFAULT '',
      project_key TEXT NOT NULL DEFAULT '',
      project_name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      summary_text TEXT NOT NULL DEFAULT '',
      message_count INTEGER NOT NULL DEFAULT 0,
      cursor_offset INTEGER NOT NULL DEFAULT 0,
      cursor_hash TEXT NOT NULL DEFAULT '',
      last_distilled_at TEXT,
      session_updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      status TEXT NOT NULL DEFAULT 'discovered',
      last_error TEXT,
      raw_transcript TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(agent_type, external_id)
    );

    CREATE TABLE IF NOT EXISTS brain_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled_agents_json TEXT NOT NULL DEFAULT '{"antigravity":true,"claude_code":true,"workbuddy":true,"codebuddy":true,"codex":true,"cursor":true,"opencode":true,"cline":true,"web_import":true}',
      auto_distill_enabled BOOLEAN NOT NULL DEFAULT 0,
      distill_interval_minutes INTEGER NOT NULL DEFAULT 30,
      distill_lookback_days INTEGER NOT NULL DEFAULT -1,
      distill_model_override TEXT NOT NULL DEFAULT '',
      dream_enabled BOOLEAN NOT NULL DEFAULT 0,
      dream_last_run_at TEXT,
      digest_enabled BOOLEAN NOT NULL DEFAULT 0,
      digest_budget_chars INTEGER NOT NULL DEFAULT 6000,
      digest_include_why BOOLEAN NOT NULL DEFAULT 1,
      digest_targets_json TEXT NOT NULL DEFAULT '[]',
      digest_last_published_at TEXT,
      privacy_redact_enabled BOOLEAN NOT NULL DEFAULT 1,
      privacy_rules_json TEXT NOT NULL DEFAULT '{"redactPii":true,"blockedPaths":[],"blockedTags":["private","机密","no-ai"],"customTerms":[]}',
      wiki_synthesis_mode TEXT NOT NULL DEFAULT 'manual',
      weknora_idle_minutes INTEGER NOT NULL DEFAULT 30,
      daily_llm_token_budget INTEGER NOT NULL DEFAULT 200000,
      daily_embed_char_budget INTEGER NOT NULL DEFAULT 500000,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS brain_dream_logs (
      id TEXT PRIMARY KEY,
      summary TEXT NOT NULL DEFAULT '',
      changes_json TEXT NOT NULL DEFAULT '[]',
      undone BOOLEAN NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS brain_ingest_items (
      id TEXT PRIMARY KEY,
      source_layer TEXT NOT NULL,
      source_ref_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      project_key TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'synced',
      memories_created INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      last_ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(source_layer, source_ref_id)
    );

    CREATE TABLE IF NOT EXISTS brain_ingest_logs (
      id TEXT PRIMARY KEY,
      source_layer TEXT NOT NULL,
      items_scanned INTEGER NOT NULL DEFAULT 0,
      items_ingested INTEGER NOT NULL DEFAULT 0,
      memories_created INTEGER NOT NULL DEFAULT 0,
      candidates_created INTEGER NOT NULL DEFAULT 0,
      ok BOOLEAN NOT NULL DEFAULT 1,
      summary TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Outbox 同步队列、WeKnora 索引绑定、服务端调度态与 Token 预算账本
    CREATE TABLE IF NOT EXISTS brain_index_bindings (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      kb_role TEXT NOT NULL,
      weknora_kb_id TEXT NOT NULL,
      weknora_knowledge_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'synced',
      soft_deleted_at TEXT,
      synced_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (entity_type, entity_id)
    );

    CREATE TABLE IF NOT EXISTS brain_sync_queue (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      op TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 2,
      payload_hash TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      debounce_until TEXT NOT NULL DEFAULT (datetime('now')),
      next_retry_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(entity_type, entity_id)
    );

    CREATE TABLE IF NOT EXISTS brain_scheduler_state (
      job_key TEXT PRIMARY KEY,
      last_run_at TEXT,
      next_run_at TEXT,
      lease_until TEXT,
      last_status TEXT NOT NULL DEFAULT 'idle',
      last_summary TEXT NOT NULL DEFAULT '',
      last_error TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS brain_token_ledger (
      id TEXT PRIMARY KEY,
      day_key TEXT NOT NULL,
      category TEXT NOT NULL,
      model_name TEXT NOT NULL DEFAULT '',
      is_local_model BOOLEAN NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      embed_chars INTEGER NOT NULL DEFAULT 0,
      saved_by_cache INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS mcp_audit_logs (
      id TEXT PRIMARY KEY,
      tool_name TEXT NOT NULL,
      args_json TEXT,
      result_summary_json TEXT,
      ok BOOLEAN NOT NULL DEFAULT 1,
      error TEXT,
      duration_ms INTEGER,
      client_origin TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ==================== 原生双语 FTS5 降级索引虚表 ====================

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_brain_memories USING fts5(
      entity_id UNINDEXED,
      project_key UNINDEXED,
      kind UNINDEXED,
      title_text,
      body_text,
      search_tokens,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_notes USING fts5(
      entity_id UNINDEXED,
      folder_id UNINDEXED,
      title_text,
      body_text,
      tags_text,
      search_tokens,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_tasks USING fts5(
      entity_id UNINDEXED,
      completed UNINDEXED,
      date_str UNINDEXED,
      body_text,
      search_tokens,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_sessions USING fts5(
      entity_id UNINDEXED,
      project_key UNINDEXED,
      agent_type UNINDEXED,
      title_text,
      summary_text,
      search_tokens,
      tokenize = 'unicode61 remove_diacritics 2'
    );
  `);

  // 开发环境已有本地库平滑补列（无损保底，零侵入）
  await ensureColumn(currentDb, 'settings', 'trial_started_at', 'TEXT');
  await ensureColumn(currentDb, 'settings', 'trial_last_seen_at', 'TEXT');
  await ensureColumn(currentDb, 'kb_settings', 'sys_memories_kb_id', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_settings', 'sys_notes_kb_id', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_settings', 'sys_sessions_kb_id', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_settings', 'sys_wiki_kb_id', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_permissions', 'kb_role', "TEXT NOT NULL DEFAULT 'user'");
  await ensureColumn(currentDb, 'kb_permissions', 'is_hidden_in_ui', 'BOOLEAN NOT NULL DEFAULT 0');
  await ensureColumn(currentDb, 'kb_permissions', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn(currentDb, 'kb_document_meta', 'title', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_document_meta', 'file_type', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_document_meta', 'content_hash', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'kb_document_meta', 'updated_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_memories', 'project_key', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_memories', 'project_name', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_memories', 'project_root', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_memories', 'privacy_level', "TEXT NOT NULL DEFAULT 'normal'");
  await ensureColumn(currentDb, 'brain_memories', 'content_hash', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_dismissed', 'project_key', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'agent_sessions', 'project_key', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'agent_sessions', 'project_name', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'agent_sessions', 'summary_text', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_ingest_items', 'project_key', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(currentDb, 'brain_settings', 'privacy_redact_enabled', 'BOOLEAN NOT NULL DEFAULT 1');
  await ensureColumn(
    currentDb,
    'brain_settings',
    'privacy_rules_json',
    `TEXT NOT NULL DEFAULT '{"redactPii":true,"blockedPaths":[],"blockedTags":["private","机密","no-ai"],"customTerms":[]}'`
  );
  await ensureColumn(currentDb, 'brain_settings', 'wiki_synthesis_mode', "TEXT NOT NULL DEFAULT 'manual'");
  await ensureColumn(currentDb, 'brain_settings', 'weknora_idle_minutes', 'INTEGER NOT NULL DEFAULT 30');
  await ensureColumn(currentDb, 'brain_settings', 'daily_llm_token_budget', 'INTEGER NOT NULL DEFAULT 200000');
  await ensureColumn(currentDb, 'brain_settings', 'daily_embed_char_budget', 'INTEGER NOT NULL DEFAULT 500000');

  // 单例默认行
  await currentDb.run(`INSERT OR IGNORE INTO kb_settings (id) VALUES (1)`);
  await currentDb.run(`INSERT OR IGNORE INTO brain_settings (id) VALUES (1)`);
  await currentDb.run(`
    INSERT OR IGNORE INTO pomodoro_settings (
      id, work_minutes, short_break_minutes, long_break_minutes, long_break_interval
    ) VALUES (1, 25, 5, 15, 4)
  `);

  // 核心索引
  await currentDb.exec(`
    CREATE INDEX IF NOT EXISTS idx_countdowns_active ON countdowns(is_active, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_started_at ON pomodoro_sessions(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clipboard_history_created_at ON clipboard_history(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clipboard_history_hash ON clipboard_history(content_hash);
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_created_at ON mcp_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_completed_at ON tasks(completed, completed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_note_folders_parent ON note_folders(parent_id, sort_order ASC);
    CREATE INDEX IF NOT EXISTS idx_notes_folder ON notes(folder_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_title ON notes(title COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_notes_daily_date ON notes(daily_date);
    CREATE INDEX IF NOT EXISTS idx_notes_pinned_updated ON notes(is_pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_note_links_source ON note_links(source_id);
    CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_id);
    CREATE INDEX IF NOT EXISTS idx_note_links_target_title ON note_links(target_title COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag);
    CREATE INDEX IF NOT EXISTS idx_kb_permissions_role ON kb_permissions(kb_role, is_hidden_in_ui);
    CREATE INDEX IF NOT EXISTS idx_kb_document_meta_kb_updated ON kb_document_meta(kb_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_memories_project_status ON brain_memories(project_key, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_memories_status_kind ON brain_memories(status, kind);
    CREATE INDEX IF NOT EXISTS idx_brain_dismissed_project ON brain_dismissed(project_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent_updated ON agent_sessions(agent_type, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project_key, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_dream_logs_created ON brain_dream_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_index_bindings_wk ON brain_index_bindings(weknora_knowledge_id);
    CREATE INDEX IF NOT EXISTS idx_brain_index_bindings_soft_del ON brain_index_bindings(sync_state, soft_deleted_at);
    CREATE INDEX IF NOT EXISTS idx_brain_sync_queue_sched ON brain_sync_queue(status, priority ASC, debounce_until ASC);
    CREATE INDEX IF NOT EXISTS idx_brain_token_ledger_day ON brain_token_ledger(day_key, category);
  `);
}

export async function getDb() {
  if (!db) {
    const dbPath = getDbPath();
    db = await open({
      filename: dbPath,
      driver: sqlite3.Database,
    });
  }

  if (!schemaReadyPromise) {
    schemaReadyPromise = ensureSchema(db).catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }

  await schemaReadyPromise;
  return db;
}
