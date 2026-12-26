import { getDb } from '@/lib/db';
import { tokenizeBilingual } from '@/lib/brain/strength';

export type FtsLayer = 'brain' | 'notes' | 'tasks' | 'sessions';

export interface FtsHit {
  entity_id: string;
  score: number;
  bm25: number;
  matched_snippet?: string;
}

/**
 * 从会话/文档正文中精准截取围绕查询关键词的上下文片段，用于召回结果直接展示命中的原话。
 */
export function extractMatchedSnippet(text: string, query: string, maxLen = 280): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;

  const lower = cleaned.toLowerCase();
  const q = query.trim().toLowerCase();
  let matchIdx = q.length >= 2 ? lower.indexOf(q) : -1;

  if (matchIdx === -1) {
    const tokens = Array.from(tokenizeBilingual(query))
      .filter((t) => t.length >= 2)
      .sort((a, b) => b.length - a.length);
    for (const tok of tokens) {
      const idx = lower.indexOf(tok);
      if (idx !== -1) {
        matchIdx = idx;
        break;
      }
    }
  }

  if (matchIdx === -1) {
    return `${cleaned.slice(0, maxLen)}…`;
  }

  const before = Math.floor(maxLen * 0.35);
  const start = Math.max(0, matchIdx - before);
  const end = Math.min(cleaned.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < cleaned.length ? '…' : '';
  return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}

/**
 * 将中英文文本经双语预分词（英文词元 + 中文 2-gram）转换为 FTS5 影子列文本。
 * 零 C++ 外部扩展依赖，在原生 sqlite3 FTS5 unicode61 上实现精准中文子串与英文词元倒排索引。
 */
export function buildBilingualSearchTokens(text: string, maxChars = 16000): string {
  if (!text) return '';
  const sliced = text.length > maxChars ? text.slice(0, maxChars) : text;
  const tokens = tokenizeBilingual(sliced);
  if (tokens.size === 0) return '';
  return Array.from(tokens).join(' ');
}

/**
 * 安全构建 FTS5 MATCH 查询串，彻底防 FTS5 语法注入与特殊字符异常。
 */
function buildFtsMatchQuery(query: string): string | null {
  const tokens = Array.from(tokenizeBilingual(query))
    .map((t) => t.replace(/["*^():\-\\]/g, '').trim())
    .filter((t) => t.length > 0)
    .slice(0, 18);

  if (tokens.length === 0) return null;
  if (tokens.length === 1) return `"${tokens[0]}"`;

  // 同时兼顾强命中与宽松召回：使用 OR 联合，让 bm25 自动把多词同时命中的条目排到最前
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

function normalizeBm25Score(bm25: number): number {
  // SQLite FTS5 bm25() 返回负数（越负越相关）
  const raw = Number.isFinite(bm25) ? bm25 : 0;
  const sig = 1 / (1 + Math.exp((raw + 2.8) / 1.6));
  return Math.max(0.05, Math.min(0.98, sig));
}

export async function upsertFtsMemory(mem: {
  id: string;
  project_key?: string;
  kind: string;
  status: string;
  text: string;
  why?: string;
  tags?: string[];
}): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_brain_memories WHERE entity_id = ?`, [mem.id]);
  if (mem.status !== 'active') return;

  const titleText = mem.text.split('\n')[0].slice(0, 140);
  const bodyText = [mem.text, mem.why || '', (mem.tags || []).join(' ')].filter(Boolean).join('\n');
  const searchTokens = buildBilingualSearchTokens(`${titleText} ${bodyText}`);

  await db.run(
    `INSERT INTO fts_brain_memories (entity_id, project_key, kind, title_text, body_text, search_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [mem.id, mem.project_key || '', mem.kind, titleText, bodyText, searchTokens]
  );
}

export async function deleteFtsMemory(id: string): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_brain_memories WHERE entity_id = ?`, [id]);
}

export async function upsertFtsNote(note: {
  id: string;
  folder_id?: string | null;
  title: string;
  content: string;
  tags?: string[];
}): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_notes WHERE entity_id = ?`, [note.id]);

  const tagsText = (note.tags || []).join(' ');
  const bodyText = (note.content || '').slice(0, 24000);
  const searchTokens = buildBilingualSearchTokens(`${note.title} ${tagsText} ${bodyText}`);

  await db.run(
    `INSERT INTO fts_notes (entity_id, folder_id, title_text, body_text, tags_text, search_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [note.id, note.folder_id || '', note.title || '', bodyText, tagsText, searchTokens]
  );
}

export async function deleteFtsNote(id: string): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_notes WHERE entity_id = ?`, [id]);
}

export async function upsertFtsTask(task: {
  id: string;
  completed: boolean | number;
  date: string;
  text: string;
  tag_text?: string | null;
  notes?: string;
  subtasks?: Array<{ text: string }>;
}): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_tasks WHERE entity_id = ?`, [task.id]);

  const subtasksText = (task.subtasks || []).map((s) => s.text).join(' ');
  const bodyText = [task.text, task.tag_text || '', task.notes || '', subtasksText]
    .filter(Boolean)
    .join('\n');
  const searchTokens = buildBilingualSearchTokens(bodyText);

  await db.run(
    `INSERT INTO fts_tasks (entity_id, completed, date_str, body_text, search_tokens)
     VALUES (?, ?, ?, ?, ?)`,
    [task.id, task.completed ? '1' : '0', task.date || '', bodyText, searchTokens]
  );
}

export async function deleteFtsTask(id: string): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_tasks WHERE entity_id = ?`, [id]);
}

export async function upsertFtsSession(sess: {
  id: string;
  project_key?: string;
  agent_type: string;
  title: string;
  summary_text?: string;
  transcript_text?: string;
  project_cwd?: string;
  project_name?: string;
}): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_sessions WHERE entity_id = ?`, [sess.id]);

  const titleText = sess.title || '';
  const bodyParts = [
    sess.transcript_text || '',
    sess.summary_text || '',
    sess.project_name || '',
    sess.project_cwd || '',
  ].filter(Boolean);
  // 将清洗脱敏后的完整对话正文（最多 18000 字）直接存入 FTS5，零 LLM 费用即可精准全文检索
  const fullBodyText = bodyParts.join('\n').slice(0, 18000);
  const searchTokens = buildBilingualSearchTokens(
    `${titleText} ${sess.project_name || ''} ${sess.agent_type} ${fullBodyText}`,
    20000
  );

  await db.run(
    `INSERT INTO fts_sessions (entity_id, project_key, agent_type, title_text, summary_text, search_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sess.id, sess.project_key || '', sess.agent_type, titleText, fullBodyText, searchTokens]
  );
}

export async function deleteFtsSession(id: string): Promise<void> {
  const db = await getDb();
  await db.run(`DELETE FROM fts_sessions WHERE entity_id = ?`, [id]);
}

const globalForFts = globalThis as unknown as {
  __newmindFtsBackfilled?: boolean;
  __newmindFtsBackfillPromise?: Promise<void> | null;
};

/**
 * 首次检测到某张业务表有数据但对应 FTS5 为空时，自动幂等回填索引（事务批处理 + 进程级零开销跳过）。
 */
export async function ensureFtsBackfilled(): Promise<void> {
  if (globalForFts.__newmindFtsBackfilled) return;
  if (globalForFts.__newmindFtsBackfillPromise) return globalForFts.__newmindFtsBackfillPromise;
  globalForFts.__newmindFtsBackfillPromise = (async () => {
    const db = await getDb();
    const [memMain, memFts, noteMain, noteFts, taskMain, taskFts, sessMain, sessFts] =
      await Promise.all([
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM brain_memories WHERE status = 'active'`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_brain_memories`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM notes`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_notes`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM tasks`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_tasks`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM agent_sessions`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_sessions`),
      ]);

    await db.transaction(async () => {
      if ((memMain?.c ?? 0) > 0 && (memFts?.c ?? 0) === 0) {
        const rows = (await db.all(
          `SELECT id, project_key, kind, status, text, why, tags_json FROM brain_memories WHERE status = 'active'`
        )) as Array<Record<string, unknown>>;
        for (const r of rows) {
          let tags: string[] = [];
          try {
            tags = JSON.parse(String(r.tags_json || '[]'));
          } catch {}
          await upsertFtsMemory({
            id: String(r.id),
            project_key: String(r.project_key || ''),
            kind: String(r.kind || 'fact'),
            status: 'active',
            text: String(r.text || ''),
            why: String(r.why || ''),
            tags,
          });
        }
      }

      if ((noteMain?.c ?? 0) > 0 && (noteFts?.c ?? 0) === 0) {
        const [rows, allTags] = await Promise.all([
          db.all(`SELECT id, folder_id, title, content FROM notes`) as Promise<
            Array<Record<string, unknown>>
          >,
          db.all(`SELECT note_id, tag FROM note_tags`) as Promise<
            Array<{ note_id: string; tag: string }>
          >,
        ]);
        const tagsByNote = new Map<string, string[]>();
        for (const t of allTags) {
          const arr = tagsByNote.get(t.note_id);
          if (arr) arr.push(t.tag);
          else tagsByNote.set(t.note_id, [t.tag]);
        }
        for (const r of rows) {
          const nid = String(r.id);
          await upsertFtsNote({
            id: nid,
            folder_id: r.folder_id ? String(r.folder_id) : null,
            title: String(r.title || ''),
            content: String(r.content || ''),
            tags: tagsByNote.get(nid) ?? [],
          });
        }
      }

      if ((taskMain?.c ?? 0) > 0 && (taskFts?.c ?? 0) === 0) {
        const rows = (await db.all(
          `SELECT id, completed, date, text, tag_text, notes, subtasks FROM tasks`
        )) as Array<Record<string, unknown>>;
        for (const r of rows) {
          let subtasks: Array<{ text: string }> = [];
          try {
            subtasks = JSON.parse(String(r.subtasks || '[]'));
          } catch {}
          await upsertFtsTask({
            id: String(r.id),
            completed: Boolean(r.completed),
            date: String(r.date || ''),
            text: String(r.text || ''),
            tag_text: r.tag_text ? String(r.tag_text) : null,
            notes: String(r.notes || ''),
            subtasks,
          });
        }
      }

      if ((sessMain?.c ?? 0) > 0 && (sessFts?.c ?? 0) === 0) {
        const rows = (await db.all(
          `SELECT id, project_key, project_name, agent_type, title, summary_text, project_cwd FROM agent_sessions`
        )) as Array<Record<string, unknown>>;
        for (const r of rows) {
          await upsertFtsSession({
            id: String(r.id),
            project_key: String(r.project_key || ''),
            project_name: String(r.project_name || ''),
            agent_type: String(r.agent_type || ''),
            title: String(r.title || ''),
            summary_text: String(r.summary_text || ''),
            project_cwd: String(r.project_cwd || ''),
          });
        }
      }
    });
    globalForFts.__newmindFtsBackfilled = true;
  })().catch(() => {
    globalForFts.__newmindFtsBackfillPromise = null;
  });

  return globalForFts.__newmindFtsBackfillPromise;
}

export async function searchFtsLayer(
  layer: FtsLayer,
  query: string,
  options?: { limit?: number; projectKey?: string }
): Promise<FtsHit[]> {
  const matchExpr = buildFtsMatchQuery(query);
  if (!matchExpr) return [];

  if (!globalForFts.__newmindFtsBackfilled) {
    await ensureFtsBackfilled();
  }
  const db = await getDb();
  const limit = Math.min(60, Math.max(1, options?.limit ?? 20));
  const table =
    layer === 'brain'
      ? 'fts_brain_memories'
      : layer === 'notes'
      ? 'fts_notes'
      : layer === 'tasks'
      ? 'fts_tasks'
      : 'fts_sessions';

  const qLower = query.trim().toLowerCase();
  const checkExact = qLower.length >= 2;

  try {
    const extraCols = layer === 'sessions' ? ', summary_text' : '';
    let sql = checkExact
      ? `SELECT entity_id, bm25(${table}) AS rank, (instr(search_tokens, ?) > 0) AS has_exact${extraCols}
         FROM ${table}
         WHERE ${table} MATCH ?`
      : `SELECT entity_id, bm25(${table}) AS rank, 0 AS has_exact${extraCols}
         FROM ${table}
         WHERE ${table} MATCH ?`;
    const params: unknown[] = checkExact ? [qLower, matchExpr] : [matchExpr];

    if (options?.projectKey && (layer === 'brain' || layer === 'sessions')) {
      sql += ` AND (project_key = '' OR project_key = ?)`;
      params.push(options.projectKey);
    }

    sql += ` ORDER BY rank ASC LIMIT ?`;
    params.push(limit);

    const rows = (await db.all(sql, params)) as Array<{
      entity_id: string;
      rank: number;
      has_exact?: number;
      summary_text?: string;
    }>;

    return rows.map((r) => {
      let score = normalizeBm25Score(Number(r.rank ?? 0));
      if (r.has_exact) {
        score = Math.min(1, score + 0.12);
      }
      return {
        entity_id: String(r.entity_id),
        bm25: Number(r.rank ?? 0),
        score: Math.round(score * 1000) / 1000,
        matched_snippet:
          layer === 'sessions' && r.summary_text
            ? extractMatchedSnippet(r.summary_text, query, 320)
            : undefined,
      };
    });
  } catch {
    return [];
  }
}
