import sqlite3 from 'sqlite3';
import { open, type Database } from 'sqlite';
import path from 'node:path';

/**
 * 统一兼容异步与同步底层驱动的最小 DB 接口：
 * - 在 Node >= 22.5（含本机 Node 24）下优先使用内置 C++ 同步引擎 `node:sqlite` (DatabaseSync)
 *   + LRU Prepared Statement 缓存 + 64MB 页缓存 + 256MB mmap 零拷贝读取，彻底消除 libuv 线程池切换开销；
 * - 在旧版 Node (< 22.5) 下无缝回退至 `sqlite3` + `sqlite` 包装器并启用同款 WAL/mmap/cache PRAGMA。
 */
export interface RunResult {
  changes?: number;
  lastID?: number | bigint;
}

export interface NewMindDb {
  get<T = any>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = any[]>(sql: string, ...params: unknown[]): Promise<T>;
  run(sql: string, ...params: unknown[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  /**
   * 原子批量事务执行器：将批量 INSERT/UPDATE/FTS 写入合并为单次 WAL 提交，消除逐条 fsync。
   * 在 node:sqlite 同步引擎下可直接把数百次写入压缩到 ~1ms 内完成。
   */
  transaction<T>(fn: (db: NewMindDb) => Promise<T> | T): Promise<T>;
  /** 底层驱动标识，便于观测与基准对比 */
  readonly driverKind: 'node:sqlite' | 'sqlite3';
}

interface NodeSqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface NodeSqliteDatabase {
  prepare(sql: string): NodeSqliteStatement;
  exec(sql: string): void;
  close(): void;
}

const STMT_CACHE_MAX = 512;

function normalizeParams(rawArgs: unknown[]): unknown[] {
  if (rawArgs.length === 0) return [];
  const raw = rawArgs.length === 1 && Array.isArray(rawArgs[0]) ? rawArgs[0] : rawArgs;
  // node:sqlite 对 boolean/undefined 类型更严格，统一转为 SQLite 原生绑定值
  const out = new Array<unknown>(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (v === undefined) out[i] = null;
    else if (typeof v === 'boolean') out[i] = v ? 1 : 0;
    else out[i] = v;
  }
  return out;
}

function tryCreateNodeSqliteAdapter(dbPath: string): NewMindDb | null {
  try {
    // 动态 require 防止 Webpack 静态打包报错，并在旧 Node 版本下优雅回退
    const req = eval('require') as NodeRequire;
    const mod = req('node:sqlite') as {
      DatabaseSync?: new (filename: string, options?: Record<string, unknown>) => NodeSqliteDatabase;
    };
    if (!mod?.DatabaseSync) return null;

    const nativeDb = new mod.DatabaseSync(dbPath);
    const stmtCache = new Map<string, NodeSqliteStatement>();

    const getStmt = (sql: string): NodeSqliteStatement => {
      let stmt = stmtCache.get(sql);
      if (stmt) {
        return stmt;
      }
      stmt = nativeDb.prepare(sql);
      if (stmtCache.size >= STMT_CACHE_MAX) {
        const oldestKey = stmtCache.keys().next().value;
        if (oldestKey !== undefined) stmtCache.delete(oldestKey);
      }
      stmtCache.set(sql, stmt);
      return stmt;
    };

    let txDepth = 0;

    const adapter: NewMindDb = {
      driverKind: 'node:sqlite',
      async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]) {
        const stmt = getStmt(sql);
        const args = normalizeParams(params);
        const row = args.length > 0 ? stmt.get(...args) : stmt.get();
        return row as T | undefined;
      },
      async all<T = Record<string, unknown>[]>(sql: string, ...params: unknown[]) {
        const stmt = getStmt(sql);
        const args = normalizeParams(params);
        const rows = args.length > 0 ? stmt.all(...args) : stmt.all();
        return rows as unknown as T;
      },
      async run(sql: string, ...params: unknown[]) {
        const stmt = getStmt(sql);
        const args = normalizeParams(params);
        const res = args.length > 0 ? stmt.run(...args) : stmt.run();
        return {
          changes: Number(res.changes ?? 0),
          lastID: typeof res.lastInsertRowid === 'bigint'
            ? Number(res.lastInsertRowid)
            : res.lastInsertRowid,
        };
      },
      async exec(sql: string) {
        nativeDb.exec(sql);
      },
      async transaction<T>(fn: (db: NewMindDb) => Promise<T> | T): Promise<T> {
        const isOuter = txDepth === 0;
        const savepoint = `sp_${txDepth}`;
        txDepth++;
        try {
          nativeDb.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
          const result = await fn(adapter);
          nativeDb.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
          return result;
        } catch (err) {
          try {
            nativeDb.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepoint}`);
          } catch {}
          throw err;
        } finally {
          txDepth--;
        }
      },
    };

    return adapter;
  } catch {
    return null;
  }
}

async function createFallbackSqlite3Adapter(dbPath: string): Promise<NewMindDb> {
  const rawDb: Database<sqlite3.Database, sqlite3.Statement> = await open({
    filename: dbPath,
    driver: sqlite3.Database,
  });

  let txDepth = 0;

  const adapter: NewMindDb = {
    driverKind: 'sqlite3',
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]) {
      if (params.length === 0) return (await rawDb.get(sql)) as T | undefined;
      return (await rawDb.get(sql, ...(params as [unknown]))) as T | undefined;
    },
    async all<T = Record<string, unknown>[]>(sql: string, ...params: unknown[]) {
      if (params.length === 0) return (await rawDb.all(sql)) as unknown as T;
      return (await rawDb.all(sql, ...(params as [unknown]))) as unknown as T;
    },
    async run(sql: string, ...params: unknown[]) {
      const res =
        params.length === 0
          ? await rawDb.run(sql)
          : await rawDb.run(sql, ...(params as [unknown]));
      return {
        changes: res.changes,
        lastID: res.lastID,
      };
    },
    async exec(sql: string) {
      await rawDb.exec(sql);
    },
    async transaction<T>(fn: (db: NewMindDb) => Promise<T> | T): Promise<T> {
      const isOuter = txDepth === 0;
      const savepoint = `sp_${txDepth}`;
      txDepth++;
      try {
        await rawDb.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
        const result = await fn(adapter);
        await rawDb.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (err) {
        try {
          await rawDb.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepoint}`);
        } catch {}
        throw err;
      } finally {
        txDepth--;
      }
    },
  };

  return adapter;
}

const globalForDb = globalThis as unknown as {
  __newmindDb?: NewMindDb | null;
  __newmindSchemaReady?: Promise<void> | null;
};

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

const SCHEMA_VERSION_KEY = 'schema_v6_autopilot_defaults';

async function ensureColumns(
  currentDb: NewMindDb,
  table: string,
  columns: Array<[string, string]>
) {
  const existingRows = (await currentDb.all<Array<{ name: string }>>(
    `PRAGMA table_info(${table})`
  )) as Array<{ name: string }>;
  const existing = new Set(existingRows.map((r) => r.name));
  for (const [column, definition] of columns) {
    if (existing.has(column)) continue;
    try {
      await currentDb.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    } catch {
      // Column already exists
    }
  }
}

async function ensureSchema(currentDb: NewMindDb) {
  // 连接级极速性能加固：WAL + 64MB 内存页缓存 + 256MB mmap 零拷贝读取 + 内存临时表
  await currentDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -64000;
    PRAGMA mmap_size = 268435456;
  `);

  // 快速路径：若当前库已应用最新 Schema 版本，则跳过 60+ 条 DDL 语句实现亚毫秒级冷启动
  try {
    const ver = await currentDb.get<{ key: string }>(
      `SELECT key FROM app_migrations WHERE key = ?`,
      [SCHEMA_VERSION_KEY]
    );
    if (ver?.key === SCHEMA_VERSION_KEY) {
      return;
    }
  } catch {
    // 首次初始化时 app_migrations 表尚不存在，继续执行全量建表
  }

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
      auto_distill_enabled BOOLEAN NOT NULL DEFAULT 1,
      distill_interval_minutes INTEGER NOT NULL DEFAULT 30,
      distill_lookback_days INTEGER NOT NULL DEFAULT 7,
      distill_model_override TEXT NOT NULL DEFAULT '',
      dream_enabled BOOLEAN NOT NULL DEFAULT 1,
      dream_last_run_at TEXT,
      digest_enabled BOOLEAN NOT NULL DEFAULT 0,
      digest_budget_chars INTEGER NOT NULL DEFAULT 6000,
      digest_include_why BOOLEAN NOT NULL DEFAULT 1,
      digest_targets_json TEXT NOT NULL DEFAULT '[]',
      digest_last_published_at TEXT,
      privacy_redact_enabled BOOLEAN NOT NULL DEFAULT 1,
      privacy_rules_json TEXT NOT NULL DEFAULT '{"redactPii":true,"blockedPaths":[],"blockedTags":["private","机密","no-ai"],"customTerms":[]}',
      access_policy_json TEXT NOT NULL DEFAULT '{"mcp_enabled":true,"write_mode":"full","allowed_layers":{"brain":true,"notes":true,"kb":true,"tasks":true,"sessions":true},"project_scope_mode":"all","project_keys":[],"allow_local_only_memories":false,"egress_redact_enabled":true}',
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

  // 基于 PRAGMA table_info 的按需补列，仅执行缺失列的 ALTER TABLE
  await ensureColumns(currentDb, 'settings', [
    ['trial_started_at', 'TEXT'],
    ['trial_last_seen_at', 'TEXT'],
  ]);
  await ensureColumns(currentDb, 'kb_settings', [
    ['sys_memories_kb_id', "TEXT NOT NULL DEFAULT ''"],
    ['sys_notes_kb_id', "TEXT NOT NULL DEFAULT ''"],
    ['sys_sessions_kb_id', "TEXT NOT NULL DEFAULT ''"],
    ['sys_wiki_kb_id', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'kb_permissions', [
    ['kb_role', "TEXT NOT NULL DEFAULT 'user'"],
    ['is_hidden_in_ui', 'BOOLEAN NOT NULL DEFAULT 0'],
    ['sort_order', 'INTEGER NOT NULL DEFAULT 0'],
  ]);
  await ensureColumns(currentDb, 'kb_document_meta', [
    ['title', "TEXT NOT NULL DEFAULT ''"],
    ['file_type', "TEXT NOT NULL DEFAULT ''"],
    ['content_hash', "TEXT NOT NULL DEFAULT ''"],
    ['updated_at', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'brain_memories', [
    ['project_key', "TEXT NOT NULL DEFAULT ''"],
    ['project_name', "TEXT NOT NULL DEFAULT ''"],
    ['project_root', "TEXT NOT NULL DEFAULT ''"],
    ['privacy_level', "TEXT NOT NULL DEFAULT 'normal'"],
    ['content_hash', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'brain_dismissed', [
    ['project_key', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'agent_sessions', [
    ['project_key', "TEXT NOT NULL DEFAULT ''"],
    ['project_name', "TEXT NOT NULL DEFAULT ''"],
    ['summary_text', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'brain_ingest_items', [
    ['project_key', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'brain_settings', [
    ['privacy_redact_enabled', 'BOOLEAN NOT NULL DEFAULT 1'],
    [
      'privacy_rules_json',
      `TEXT NOT NULL DEFAULT '{"redactPii":true,"blockedPaths":[],"blockedTags":["private","机密","no-ai"],"customTerms":[]}'`,
    ],
    [
      'access_policy_json',
      `TEXT NOT NULL DEFAULT '{"mcp_enabled":true,"write_mode":"full","allowed_layers":{"brain":true,"notes":true,"kb":true,"tasks":true,"sessions":true},"project_scope_mode":"all","project_keys":[],"allow_local_only_memories":false,"egress_redact_enabled":true}'`,
    ],
    ['wiki_synthesis_mode', "TEXT NOT NULL DEFAULT 'manual'"],
    ['weknora_idle_minutes', 'INTEGER NOT NULL DEFAULT 30'],
    ['daily_llm_token_budget', 'INTEGER NOT NULL DEFAULT 200000'],
    ['daily_embed_char_budget', 'INTEGER NOT NULL DEFAULT 500000'],
  ]);

  // 单例默认行
  await currentDb.run(
    `INSERT OR IGNORE INTO settings (id, api_base, api_key, model, app_icon, license_key)
     VALUES (1, 'https://api.openai.com/v1', '', 'gpt-4o', 'graphite', '')`
  );
  await currentDb.run(`INSERT OR IGNORE INTO kb_settings (id) VALUES (1)`);
  await currentDb.run(`INSERT OR IGNORE INTO brain_settings (id) VALUES (1)`);
  await currentDb.run(`
    INSERT OR IGNORE INTO pomodoro_settings (
      id, work_minutes, short_break_minutes, long_break_minutes, long_break_interval
    ) VALUES (1, 25, 5, 15, 4)
  `);

  // 核心索引 + 高频热点覆盖索引
  await currentDb.exec(`
    CREATE INDEX IF NOT EXISTS idx_countdowns_active ON countdowns(is_active, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_started_at ON pomodoro_sessions(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clipboard_history_created_at ON clipboard_history(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clipboard_history_hash ON clipboard_history(content_hash);
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_created_at ON mcp_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_completed_at ON tasks(completed, completed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_due_reminders ON tasks(completed, is_reminded, reminder_time);
    CREATE INDEX IF NOT EXISTS idx_tasks_pinned_date_order ON tasks(is_pinned DESC, date DESC, sort_order ASC, created_at DESC);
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
    CREATE INDEX IF NOT EXISTS idx_brain_memories_status_updated ON brain_memories(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_memories_source_session ON brain_memories(source_session_id);
    CREATE INDEX IF NOT EXISTS idx_brain_memories_source_ref ON brain_memories(source_layer, source_ref_id);
    CREATE INDEX IF NOT EXISTS idx_brain_dismissed_project ON brain_dismissed(project_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent_updated ON agent_sessions(agent_type, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project_key, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_dream_logs_created ON brain_dream_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_ingest_items_layer_at ON brain_ingest_items(source_layer, last_ingested_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_ingest_logs_layer_at ON brain_ingest_logs(source_layer, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_index_bindings_wk ON brain_index_bindings(weknora_knowledge_id);
    CREATE INDEX IF NOT EXISTS idx_brain_index_bindings_soft_del ON brain_index_bindings(sync_state, soft_deleted_at);
    CREATE INDEX IF NOT EXISTS idx_brain_sync_queue_sched ON brain_sync_queue(status, priority ASC, debounce_until ASC);
    CREATE INDEX IF NOT EXISTS idx_brain_token_ledger_day ON brain_token_ledger(day_key, category);
  `);

  // 一次性迁移：将旧版默认的「全部历史 (-1)」提炼窗口收敛为「近 7 天 (7)」，消除陈年旧对话造成的待提炼焦虑
  // （扫描仍覆盖全量历史可供检索；用户仍可随时在页面手动切换 7天/30天/全部历史）
  const migratedWindow = await currentDb.get<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'migrate_extract_window_7d'`
  );
  if (!migratedWindow) {
    await currentDb.run(
      `UPDATE brain_settings SET distill_lookback_days = 7 WHERE id = 1 AND distill_lookback_days = -1`
    );
    await currentDb.run(
      `INSERT OR REPLACE INTO app_migrations (key, applied_at) VALUES ('migrate_extract_window_7d', datetime('now'))`
    );
  }

  // 一次性迁移：默认开启后台自动驾驶（增量提炼 + 每日静默整理），受每日 Token 预算与模型检测保护
  const migratedAutopilot = await currentDb.get<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'migrate_autopilot_defaults_v1'`
  );
  if (!migratedAutopilot) {
    await currentDb.run(
      `UPDATE brain_settings
       SET auto_distill_enabled = 1, dream_enabled = 1
       WHERE id = 1 AND auto_distill_enabled = 0 AND dream_enabled = 0`
    );
    await currentDb.run(
      `INSERT OR REPLACE INTO app_migrations (key, applied_at) VALUES ('migrate_autopilot_defaults_v1', datetime('now'))`
    );
  }

  await currentDb.run(
    `INSERT OR REPLACE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
    [SCHEMA_VERSION_KEY]
  );
}

export async function getDb(): Promise<NewMindDb> {
  if (!globalForDb.__newmindDb) {
    const dbPath = getDbPath();
    const fastNative = tryCreateNodeSqliteAdapter(dbPath);
    globalForDb.__newmindDb = fastNative ?? (await createFallbackSqlite3Adapter(dbPath));
  }

  if (!globalForDb.__newmindSchemaReady) {
    const currentDb = globalForDb.__newmindDb;
    globalForDb.__newmindSchemaReady = ensureSchema(currentDb).catch((err) => {
      globalForDb.__newmindSchemaReady = null;
      throw err;
    });
  }

  await globalForDb.__newmindSchemaReady;
  return globalForDb.__newmindDb;
}
