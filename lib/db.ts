import { randomUUID } from 'node:crypto';
import sqlite3 from 'sqlite3';
import { open, Database } from 'sqlite';
import path from 'path';
import {
  countNoteWords,
  extractNoteTags,
  extractWikilinks,
  normalizeFolderName,
  normalizeNoteTitle,
} from '@/lib/notes';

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

async function ensureSchema(currentDb: Database<sqlite3.Database, sqlite3.Statement>) {
  await currentDb.exec(`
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
      id INTEGER PRIMARY KEY,
      api_base TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
      api_key TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT 'gpt-4o',
      app_icon TEXT NOT NULL DEFAULT 'graphite',
      license_key TEXT NOT NULL DEFAULT '',
      license_activated_at TEXT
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
      id INTEGER PRIMARY KEY,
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

    CREATE TABLE IF NOT EXISTS memos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '未命名备忘录',
      content TEXT NOT NULL DEFAULT '',
      category TEXT,
      is_pinned BOOLEAN NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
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

    CREATE TABLE IF NOT EXISTS widget_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_migrations (
      key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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
      notes_kb_id TEXT NOT NULL DEFAULT '',
      notes_auto_sync BOOLEAN NOT NULL DEFAULT 0,
      weknora_embedding_model_id TEXT NOT NULL DEFAULT '',
      weknora_chat_model_id TEXT NOT NULL DEFAULT '',
      weknora_rerank_model_id TEXT NOT NULL DEFAULT '',
      weknora_vlm_model_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kb_permissions (
      kb_id TEXT PRIMARY KEY,
      mcp_access TEXT NOT NULL DEFAULT 'readonly',
      is_notes_kb BOOLEAN NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kb_document_meta (
      knowledge_id TEXT PRIMARY KEY,
      kb_id TEXT NOT NULL,
      source_origin TEXT NOT NULL DEFAULT 'ui',
      note_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kb_note_sync (
      note_id TEXT PRIMARY KEY,
      kb_id TEXT NOT NULL,
      weknora_knowledge_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      note_title TEXT NOT NULL DEFAULT '',
      synced_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- L5 中枢大脑：全局自我 + 项目/领域空间
    CREATE TABLE IF NOT EXISTS brain_spaces (
      id TEXT PRIMARY KEY,
      space_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'project',
      root_paths_json TEXT NOT NULL DEFAULT '[]',
      linked_kb_ids_json TEXT NOT NULL DEFAULT '[]',
      linked_folder_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- L5 中枢大脑：结构化原子记忆（支持分级治理、30 天半衰期强化与跨层晋升）
    CREATE TABLE IF NOT EXISTS brain_memories (
      id TEXT PRIMARY KEY,
      space_key TEXT NOT NULL DEFAULT 'global',
      kind TEXT NOT NULL DEFAULT 'fact',
      scope TEXT NOT NULL DEFAULT 'project',
      agent_id TEXT,
      text TEXT NOT NULL,
      why TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      origin TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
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

    -- L5 拒绝黑名单（被用户丢弃的蒸馏建议，防止重复提议）
    CREATE TABLE IF NOT EXISTS brain_dismissed (
      id TEXT PRIMARY KEY,
      space_key TEXT NOT NULL DEFAULT 'global',
      text TEXT NOT NULL,
      norm_text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- L4 Agent 会话注册与增量游标表
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      agent_type TEXT NOT NULL,
      external_id TEXT NOT NULL,
      file_path TEXT NOT NULL DEFAULT '',
      project_cwd TEXT NOT NULL DEFAULT '',
      space_key TEXT NOT NULL DEFAULT 'global',
      title TEXT NOT NULL DEFAULT '',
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

    -- L5 中枢大脑配置（单例 id = 1）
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
      mcp_mode TEXT NOT NULL DEFAULT 'brain',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- L5 夜间整理（Dreaming）审计与一键撤销日志
    CREATE TABLE IF NOT EXISTS brain_dream_logs (
      id TEXT PRIMARY KEY,
      summary TEXT NOT NULL DEFAULT '',
      changes_json TEXT NOT NULL DEFAULT '[]',
      undone BOOLEAN NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Context Lake 四源统一入库状态表（待办 / 笔记 / 知识库 / AI 会话）
    CREATE TABLE IF NOT EXISTS brain_ingest_items (
      id TEXT PRIMARY KEY,
      source_layer TEXT NOT NULL,
      source_ref_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      space_key TEXT NOT NULL DEFAULT 'global',
      content_hash TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'synced',
      memories_created INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      last_ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(source_layer, source_ref_id)
    );

    -- Context Lake 四源统一入库运行流水日志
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
  `);

  await currentDb.run(`INSERT OR IGNORE INTO kb_settings (id) VALUES (1)`);
  await currentDb.run(`INSERT OR IGNORE INTO brain_settings (id) VALUES (1)`);
  await currentDb.run(
    `INSERT OR IGNORE INTO brain_spaces (id, space_key, name, description, kind)
     VALUES ('space-global', 'global', '全局自我', '跨项目通用的个人画像、硬性规则、沟通偏好与方法论', 'global')`
  );

  try {
    await currentDb.run(`ALTER TABLE kb_permissions ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
  } catch {}
  try {
    await currentDb.run(`ALTER TABLE mcp_audit_logs ADD COLUMN result_summary_json TEXT`);
  } catch {}
  try {
    await currentDb.run(`ALTER TABLE brain_memories ADD COLUMN source_layer TEXT NOT NULL DEFAULT 'manual'`);
  } catch {}
  try {
    await currentDb.run(`ALTER TABLE brain_memories ADD COLUMN source_ref_id TEXT`);
  } catch {}
  try {
    await currentDb.run(`ALTER TABLE brain_memories ADD COLUMN source_title TEXT NOT NULL DEFAULT ''`);
  } catch {}

  await currentDb.run(`
    INSERT OR IGNORE INTO pomodoro_settings (
      id,
      work_minutes,
      short_break_minutes,
      long_break_minutes,
      long_break_interval
    )
    VALUES (1, 25, 5, 15, 4)
  `);

  // Migrate existing tasks table: add created_at if column not exists
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN created_at TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN reminder_time TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN reminder_type TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN bot_id TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN is_reminded BOOLEAN NOT NULL DEFAULT 0`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN bot_mentions TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN bot_mention_all BOOLEAN NOT NULL DEFAULT 0`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN bot_custom_message TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN is_pinned BOOLEAN NOT NULL DEFAULT 0`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN tag_text TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN tag_color TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN completed_at TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'none'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN notes TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE tasks ADD COLUMN subtasks TEXT NOT NULL DEFAULT '[]'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE reports ADD COLUMN report_type TEXT NOT NULL DEFAULT 'daily'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE reports ADD COLUMN report_date TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN description TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN display_unit TEXT NOT NULL DEFAULT 'day'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN mode TEXT NOT NULL DEFAULT 'absolute'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN target_at TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN cycle_type TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN cycle_value TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN time_of_day TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT 1`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE countdowns ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_settings ADD COLUMN work_minutes INTEGER NOT NULL DEFAULT 25`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_settings ADD COLUMN short_break_minutes INTEGER NOT NULL DEFAULT 5`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_settings ADD COLUMN long_break_minutes INTEGER NOT NULL DEFAULT 15`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_settings ADD COLUMN long_break_interval INTEGER NOT NULL DEFAULT 4`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_settings ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_sessions ADD COLUMN planned_minutes INTEGER NOT NULL DEFAULT 25`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_sessions ADD COLUMN ended_at TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE pomodoro_sessions ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE clipboard_history ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE clipboard_history ADD COLUMN source TEXT NOT NULL DEFAULT 'system'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE clipboard_history ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE memos ADD COLUMN title TEXT NOT NULL DEFAULT '未命名备忘录'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE memos ADD COLUMN content TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE memos ADD COLUMN category TEXT`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE memos ADD COLUMN is_pinned BOOLEAN NOT NULL DEFAULT 0`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE memos ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE memos ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE settings ADD COLUMN app_icon TEXT NOT NULL DEFAULT 'graphite'`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE settings ADD COLUMN license_key TEXT NOT NULL DEFAULT ''`);
  } catch (err) {}
  try {
    await currentDb.run(`ALTER TABLE settings ADD COLUMN license_activated_at TEXT`);
  } catch (err) {}

  await currentDb.exec(`
    CREATE INDEX IF NOT EXISTS idx_countdowns_active ON countdowns(is_active, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_started_at ON pomodoro_sessions(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clipboard_history_created_at ON clipboard_history(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clipboard_history_hash ON clipboard_history(content_hash);
    CREATE INDEX IF NOT EXISTS idx_memos_updated_at ON memos(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memos_pinned_updated ON memos(is_pinned DESC, updated_at DESC);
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
    CREATE INDEX IF NOT EXISTS idx_brain_spaces_key ON brain_spaces(space_key);
    CREATE INDEX IF NOT EXISTS idx_brain_memories_space_status ON brain_memories(space_key, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_memories_status_kind ON brain_memories(status, kind);
    CREATE INDEX IF NOT EXISTS idx_brain_dismissed_space ON brain_dismissed(space_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent_updated ON agent_sessions(agent_type, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_space ON agent_sessions(space_key, session_updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_brain_dream_logs_created ON brain_dream_logs(created_at DESC);
  `);

  // One-time lossless migration: memos -> notes (preserving categories as folders)
  const migrated = await currentDb.get(
    `SELECT key FROM app_migrations WHERE key = 'migrate_memos_to_notes_v1'`
  );
  if (!migrated) {
    const existingNotesRow = await currentDb.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM notes`
    );
    const legacyMemos = (await currentDb.all(
      `SELECT id, title, content, category, is_pinned, created_at, updated_at FROM memos`
    )) as Array<{
      id: string;
      title: string;
      content: string;
      category: string | null;
      is_pinned: number | boolean;
      created_at: string;
      updated_at: string;
    }>;

    if ((existingNotesRow?.count ?? 0) === 0 && legacyMemos.length > 0) {
      const now = new Date().toISOString();
      const folderByName = new Map<string, string>();

      for (const memo of legacyMemos) {
        let folderId: string | null = null;
        if (memo.category && memo.category.trim()) {
          const folderName = normalizeFolderName(memo.category);
          const key = folderName.toLowerCase();
          if (folderByName.has(key)) {
            folderId = folderByName.get(key)!;
          } else {
            folderId = randomUUID();
            folderByName.set(key, folderId);
            await currentDb.run(
              `INSERT INTO note_folders (id, name, parent_id, sort_order, is_expanded, created_at, updated_at)
               VALUES (?, ?, NULL, ?, 1, ?, ?)`,
              [folderId, folderName, folderByName.size - 1, now, now]
            );
          }
        }

        const content = String(memo.content ?? '');
        const title = normalizeNoteTitle(memo.title, content);
        const wordCount = countNoteWords(content);
        const createdAt = memo.created_at || now;
        const updatedAt = memo.updated_at || createdAt;

        await currentDb.run(
          `INSERT OR IGNORE INTO notes
           (id, title, content, folder_id, is_pinned, is_daily, daily_date, word_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)`,
          [memo.id, title, content, folderId, memo.is_pinned ? 1 : 0, wordCount, createdAt, updatedAt]
        );
      }

      // Build initial tags & wikilinks index for migrated notes
      const allMigrated = (await currentDb.all(
        `SELECT id, title, content FROM notes`
      )) as Array<{ id: string; title: string; content: string }>;
      const titleToId = new Map<string, string>();
      for (const row of allMigrated) {
        titleToId.set(row.title.toLowerCase(), row.id);
      }

      for (const row of allMigrated) {
        const tags = extractNoteTags(row.content);
        for (const tag of tags) {
          await currentDb.run(
            `INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)`,
            [row.id, tag]
          );
        }
        const links = extractWikilinks(row.content);
        for (const link of links) {
          const targetId = titleToId.get(link.targetTitle.toLowerCase()) ?? null;
          if (targetId === row.id) continue;
          await currentDb.run(
            `INSERT INTO note_links (source_id, target_id, target_title, context_snippet)
             VALUES (?, ?, ?, ?)`,
            [row.id, targetId, link.targetTitle, link.contextSnippet]
          );
        }
      }
    }

    await currentDb.run(
      `INSERT OR IGNORE INTO app_migrations (key) VALUES ('migrate_memos_to_notes_v1')`
    );
  }
}

export async function getDb() {
  if (!db) {
    const dbPath = getDbPath();

    db = await open({
      filename: dbPath,
      driver: sqlite3.Database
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
