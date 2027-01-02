import sqlite3 from 'sqlite3';
import { open, type Database } from 'sqlite';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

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
  close(): Promise<void>;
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

/**
 * 单连接 SQLite 事务与写入串行管理器：
 * - 外层并发 `db.transaction()` 通过 FIFO 异步互斥队列串行化，避免并发交错破坏原子性；
 * - 同一异步调用链内的嵌套 `db.transaction()` 通过 AsyncLocalStorage 自动使用 SAVEPOINT，
 *   且回滚后补发 `RELEASE SAVEPOINT` 防止事务栈泄漏；
 * - 事务外的独立 `run()`/`exec()` 在活跃事务期间排队等待，防止被静默吸收进他人的未提交事务。
 */
function createTransactionRunner(
  execRaw: (sql: string) => Promise<void> | void,
  getAdapter: () => NewMindDb
) {
  const txStorage = new AsyncLocalStorage<{ depth: number }>();
  let txQueueTail: Promise<void> = Promise.resolve();

  const acquireWriteLock = async (): Promise<() => void> => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = txQueueTail;
    txQueueTail = prev.then(() => gate);
    await prev;
    return release;
  };

  const transaction = async <T>(fn: (db: NewMindDb) => Promise<T> | T): Promise<T> => {
    const current = txStorage.getStore();
    const adapter = getAdapter();

    if (current) {
      const nextDepth = current.depth + 1;
      const savepoint = `sp_${nextDepth}`;
      await execRaw(`SAVEPOINT ${savepoint}`);
      try {
        const result = await txStorage.run({ depth: nextDepth }, () => fn(adapter));
        await execRaw(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (err) {
        try {
          await execRaw(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          await execRaw(`RELEASE SAVEPOINT ${savepoint}`);
        } catch {}
        throw err;
      }
    }

    const release = await acquireWriteLock();
    try {
      await execRaw('BEGIN IMMEDIATE');
      try {
        const result = await txStorage.run({ depth: 1 }, () => fn(adapter));
        await execRaw('COMMIT');
        return result;
      } catch (err) {
        try {
          await execRaw('ROLLBACK');
        } catch {}
        throw err;
      }
    } finally {
      release();
    }
  };

  const runSerializedWrite = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    if (txStorage.getStore()) {
      return await fn();
    }
    const release = await acquireWriteLock();
    try {
      return await fn();
    } finally {
      release();
    }
  };

  return { transaction, runSerializedWrite };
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
        stmtCache.delete(sql);
        stmtCache.set(sql, stmt);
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

    const { transaction, runSerializedWrite } = createTransactionRunner(
      (sql) => {
        nativeDb.exec(sql);
      },
      () => adapter
    );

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
        return runSerializedWrite(() => {
          const stmt = getStmt(sql);
          const args = normalizeParams(params);
          const res = args.length > 0 ? stmt.run(...args) : stmt.run();
          return {
            changes: Number(res.changes ?? 0),
            lastID:
              typeof res.lastInsertRowid === 'bigint'
                ? Number(res.lastInsertRowid)
                : res.lastInsertRowid,
          };
        });
      },
      async exec(sql: string) {
        await runSerializedWrite(() => {
          nativeDb.exec(sql);
        });
      },
      transaction,
      async close() {
        await runSerializedWrite(() => {
          stmtCache.clear();
          nativeDb.close();
        });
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

  const { transaction, runSerializedWrite } = createTransactionRunner(
    async (sql) => {
      await rawDb.exec(sql);
    },
    () => adapter
  );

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
      return runSerializedWrite(async () => {
        const res =
          params.length === 0
            ? await rawDb.run(sql)
            : await rawDb.run(sql, ...(params as [unknown]));
        return {
          changes: res.changes,
          lastID: res.lastID,
        };
      });
    },
    async exec(sql: string) {
      await runSerializedWrite(async () => {
        await rawDb.exec(sql);
      });
    },
    transaction,
    async close() {
      await runSerializedWrite(async () => {
        await rawDb.close();
      });
    },
  };

  return adapter;
}

const globalForDb = globalThis as unknown as {
  __newmindDb?: NewMindDb | null;
  __newmindDbPromise?: Promise<NewMindDb> | null;
  __newmindSchemaReady?: Promise<void> | null;
  __newmindSeeded?: boolean;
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

export function getAutoBackupDefaultDir(): string {
  return path.join(path.dirname(getDbPath()), 'backups');
}

/**
 * 为离线快照文件（如 VACUUM INTO 产出的临时库）创建独立的一次性只读/读写 SQLite 连接，
 * 与主连接完全隔离，调用方负责在使用完毕后 `close()`。
 */
export async function openStandaloneSqlite(filePath: string): Promise<NewMindDb> {
  const fastNative = tryCreateNodeSqliteAdapter(filePath);
  if (fastNative) return fastNative;
  return await createFallbackSqlite3Adapter(filePath);
}

const SCHEMA_VERSION_KEY = 'schema_v13_auto_backup';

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
    -- 清理已移除的遗留表
    DROP TABLE IF EXISTS commands;
    DROP TABLE IF EXISTS reports;
    DROP TABLE IF EXISTS bots;
    DROP TABLE IF EXISTS clipboard_history;
    DROP TABLE IF EXISTS note_links;
    DROP TABLE IF EXISTS brain_memories;
    DROP TABLE IF EXISTS brain_dismissed;
    DROP TABLE IF EXISTS brain_dream_logs;
    DROP TABLE IF EXISTS brain_ingest_items;
    DROP TABLE IF EXISTS brain_ingest_logs;
    DROP TABLE IF EXISTS brain_token_ledger;
    DROP TABLE IF EXISTS fts_brain_memories;

    -- ==================== 今日待办与日常工具 ====================

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY NOT NULL,
      text TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT 0,
      date TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '',
      reminder_time TEXT,
      reminder_type TEXT,
      is_reminded BOOLEAN NOT NULL DEFAULT 0,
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
      license_key TEXT NOT NULL DEFAULT '',
      license_activated_at TEXT,
      trial_started_at TEXT,
      trial_last_seen_at TEXT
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

    -- ==================== 笔记 ====================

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
      word_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS note_tags (
      note_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (note_id, tag)
    );

    -- ==================== 知识库与内嵌检索底座 ====================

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
      ollama_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
      sys_notes_kb_id TEXT NOT NULL DEFAULT '',
      sys_sessions_kb_id TEXT NOT NULL DEFAULT '',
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

    -- ==================== AI 连接、多端对话与访问审计 ====================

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
      enabled_agents_json TEXT NOT NULL DEFAULT '{"claude_code":true,"claude_desktop":true,"codex":true,"antigravity":true,"antigravity_cli":true,"workbuddy":true,"workbuddy_ai":true,"codebuddy":true,"zcode":true,"t3_code":true,"deepseek_harness":true,"kimi":true,"qoder":true,"qoder_cn":true,"pi":true,"droid":true,"cursor":true,"opencode":true,"cline":true,"web_import":true}',
      privacy_redact_enabled BOOLEAN NOT NULL DEFAULT 1,
      privacy_rules_json TEXT NOT NULL DEFAULT '{"redactPii":true,"blockedPaths":[],"blockedTags":["private","机密","no-ai"],"customTerms":[]}',
      access_policy_json TEXT NOT NULL DEFAULT '{"mcp_enabled":true,"write_mode":"full","allowed_layers":{"notes":true,"kb":true,"tasks":true,"sessions":true,"ideas":true},"project_scope_mode":"all","project_keys":[],"egress_redact_enabled":true}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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

    -- ==================== 灵感白板（手绘 Excalidraw + 思维 draw.io） ====================

    CREATE TABLE IF NOT EXISTS idea_folders (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('sketch', 'diagram')),
      name TEXT NOT NULL,
      parent_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_expanded BOOLEAN NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS idea_boards (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('sketch', 'diagram')),
      title TEXT NOT NULL DEFAULT '未命名灵感',
      content TEXT NOT NULL DEFAULT '',
      summary_text TEXT NOT NULL DEFAULT '',
      folder_id TEXT,
      is_pinned BOOLEAN NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      sync_rev INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS idea_board_versions (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES idea_boards(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      note TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ==================== 原生双语 FTS5 全文检索虚表 ====================

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_ideas USING fts5(
      entity_id UNINDEXED,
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

    CREATE TABLE IF NOT EXISTS fts_rowids (
      layer TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      fts_rowid INTEGER NOT NULL,
      PRIMARY KEY (layer, entity_id)
    );
  `);

  // 基于 PRAGMA table_info 的按需补列
  await ensureColumns(currentDb, 'settings', [
    ['trial_started_at', 'TEXT'],
    ['trial_last_seen_at', 'TEXT'],
    ['auto_backup_enabled', 'BOOLEAN NOT NULL DEFAULT 0'],
    ['auto_backup_dir', "TEXT NOT NULL DEFAULT ''"],
    ['auto_backup_keep', 'INTEGER NOT NULL DEFAULT 7'],
    ['auto_backup_include_kb', 'BOOLEAN NOT NULL DEFAULT 0'],
    ['auto_backup_last_at', 'TEXT'],
    ['auto_backup_last_path', 'TEXT'],
    ['auto_backup_last_hash', 'TEXT'],
    ['auto_backup_last_error', 'TEXT'],
  ]);
  await ensureColumns(currentDb, 'kb_settings', [
    ['sys_notes_kb_id', "TEXT NOT NULL DEFAULT ''"],
    ['sys_sessions_kb_id', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'idea_boards', [
    ['sync_rev', 'INTEGER NOT NULL DEFAULT 1'],
    ['folder_id', 'TEXT'],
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
  await ensureColumns(currentDb, 'agent_sessions', [
    ['project_key', "TEXT NOT NULL DEFAULT ''"],
    ['project_name', "TEXT NOT NULL DEFAULT ''"],
    ['summary_text', "TEXT NOT NULL DEFAULT ''"],
  ]);
  await ensureColumns(currentDb, 'brain_settings', [
    ['privacy_redact_enabled', 'BOOLEAN NOT NULL DEFAULT 1'],
    [
      'privacy_rules_json',
      `TEXT NOT NULL DEFAULT '{"redactPii":true,"blockedPaths":[],"blockedTags":["private","机密","no-ai"],"customTerms":[]}'`,
    ],
    [
      'access_policy_json',
      `TEXT NOT NULL DEFAULT '{"mcp_enabled":true,"write_mode":"full","allowed_layers":{"notes":true,"kb":true,"tasks":true,"sessions":true,"ideas":true},"project_scope_mode":"all","project_keys":[],"egress_redact_enabled":true}'`,
    ],
  ]);

  // 单例默认行
  await currentDb.run(
    `INSERT OR IGNORE INTO settings (id, license_key) VALUES (1, '')`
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
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_created_at ON mcp_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks(date);
    CREATE INDEX IF NOT EXISTS idx_tasks_completed_at ON tasks(completed, completed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_due_reminders ON tasks(completed, is_reminded, reminder_time);
    CREATE INDEX IF NOT EXISTS idx_tasks_pinned_date_order ON tasks(is_pinned DESC, date DESC, sort_order ASC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_note_folders_parent ON note_folders(parent_id, sort_order ASC);
    CREATE INDEX IF NOT EXISTS idx_notes_folder ON notes(folder_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_title ON notes(title COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_notes_pinned_updated ON notes(is_pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag);
    CREATE INDEX IF NOT EXISTS idx_kb_permissions_role ON kb_permissions(kb_role, is_hidden_in_ui);
    CREATE INDEX IF NOT EXISTS idx_kb_document_meta_kb_updated ON kb_document_meta(kb_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_kb_doc_meta_updated ON kb_document_meta(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent_updated ON agent_sessions(agent_type, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project_key, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_status_updated ON agent_sessions(status, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_index_bindings_wk ON brain_index_bindings(weknora_knowledge_id);
    CREATE INDEX IF NOT EXISTS idx_brain_index_bindings_soft_del ON brain_index_bindings(sync_state, soft_deleted_at);
    CREATE INDEX IF NOT EXISTS idx_brain_sync_queue_sched ON brain_sync_queue(status, priority ASC, debounce_until ASC);
    CREATE INDEX IF NOT EXISTS idx_idea_folders_kind_parent ON idea_folders(kind, parent_id, sort_order ASC);
    CREATE INDEX IF NOT EXISTS idx_idea_boards_folder ON idea_boards(folder_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_idea_boards_kind_pinned_updated ON idea_boards(kind, is_pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_idea_board_versions_board ON idea_board_versions(board_id, created_at DESC);
  `);

  // 清理历史版本因缺少 id 产生的幽灵任务与对应 FTS 脏行
  await currentDb.run(`DELETE FROM tasks WHERE id IS NULL OR TRIM(id) = ''`);
  await currentDb.run(`DELETE FROM fts_tasks WHERE entity_id IS NULL OR TRIM(entity_id) = ''`);

  await currentDb.run(
    `INSERT OR REPLACE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
    [SCHEMA_VERSION_KEY]
  );
}

export async function closeDbConnection(): Promise<void> {
  const existing = globalForDb.__newmindDb;
  globalForDb.__newmindDb = null;
  globalForDb.__newmindDbPromise = null;
  globalForDb.__newmindSchemaReady = null;
  globalForDb.__newmindSeeded = false;
  try {
    const { resetVaultKeyCache } = await import('@/lib/crypto-vault');
    resetVaultKeyCache();
  } catch {
    // ignore
  }
  if (existing) {
    try {
      await existing.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function getDb(): Promise<NewMindDb> {
  if (!globalForDb.__newmindDb) {
    if (!globalForDb.__newmindDbPromise) {
      const dbPath = getDbPath();
      const fastNative = tryCreateNodeSqliteAdapter(dbPath);
      globalForDb.__newmindDbPromise = (
        fastNative ? Promise.resolve(fastNative) : createFallbackSqlite3Adapter(dbPath)
      ).catch((err) => {
        globalForDb.__newmindDbPromise = null;
        throw err;
      });
    }
    globalForDb.__newmindDb = await globalForDb.__newmindDbPromise;
  }

  if (!globalForDb.__newmindSchemaReady) {
    const currentDb = globalForDb.__newmindDb;
    globalForDb.__newmindSchemaReady = ensureSchema(currentDb).catch((err) => {
      globalForDb.__newmindSchemaReady = null;
      throw err;
    });
  }

  await globalForDb.__newmindSchemaReady;

  if (!globalForDb.__newmindSeeded) {
    const { ensureStarterWorkspaceSeeded } = await import('@/lib/starter-seed');
    await ensureStarterWorkspaceSeeded(globalForDb.__newmindDb);
    globalForDb.__newmindSeeded = true;
  }

  return globalForDb.__newmindDb;
}
