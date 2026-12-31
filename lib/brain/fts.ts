import { getDb } from '@/lib/db';
import { tokenizeBilingual } from '@/lib/brain/strength';

export type FtsLayer = 'notes' | 'tasks' | 'sessions' | 'ideas';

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
 * 将连字符/斜杠/点号等 unicode61 分隔符替换为空格（而非直接删除），
 * 使 `claude-code`、`gpt-4o` 等查询生成 FTS5 短语 `"claude code"` / `"gpt 4o"` 精准命中。
 */
export function buildFtsMatchQuery(query: string): string | null {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of tokenizeBilingual(query)) {
    const cleaned = raw
      .replace(/["*^():\-\\/.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    terms.push(cleaned);
    if (terms.length >= 18) break;
  }

  if (terms.length === 0) return null;
  if (terms.length === 1) return `"${terms[0]}"`;

  // 同时兼顾强命中与宽松召回：使用 OR 联合，让 bm25 自动把多词同时命中的条目排到最前
  return terms.map((t) => `"${t}"`).join(' OR ');
}

function normalizeBm25Score(bm25: number): number {
  // SQLite FTS5 bm25() 返回负数（越负越相关）
  const raw = Number.isFinite(bm25) ? bm25 : 0;
  const sig = 1 / (1 + Math.exp((raw + 2.8) / 1.6));
  return Math.max(0.05, Math.min(0.98, sig));
}

function tableForLayer(layer: FtsLayer): 'fts_notes' | 'fts_tasks' | 'fts_sessions' | 'fts_ideas' {
  if (layer === 'notes') return 'fts_notes';
  if (layer === 'tasks') return 'fts_tasks';
  if (layer === 'ideas') return 'fts_ideas';
  return 'fts_sessions';
}

async function deleteFtsByEntity(layer: FtsLayer, entityId: string): Promise<void> {
  const db = await getDb();
  const table = tableForLayer(layer);
  const mapped = (await db.get<{ fts_rowid: number }>(
    `SELECT fts_rowid FROM fts_rowids WHERE layer = ? AND entity_id = ?`,
    [layer, entityId]
  )) as { fts_rowid: number } | undefined;

  if (mapped && Number.isFinite(Number(mapped.fts_rowid))) {
    await db.run(`DELETE FROM ${table} WHERE rowid = ?`, [Number(mapped.fts_rowid)]);
    await db.run(`DELETE FROM fts_rowids WHERE layer = ? AND entity_id = ?`, [layer, entityId]);
  } else {
    // 兼容历史库中尚未建立 rowid 映射的记录
    await db.run(`DELETE FROM ${table} WHERE entity_id = ?`, [entityId]);
  }
}

async function recordFtsRowid(
  layer: FtsLayer,
  entityId: string,
  lastID: number | bigint | undefined
): Promise<void> {
  const rowid = typeof lastID === 'bigint' ? Number(lastID) : Number(lastID ?? 0);
  if (!Number.isFinite(rowid) || rowid <= 0) return;
  const db = await getDb();
  await db.run(
    `INSERT OR REPLACE INTO fts_rowids (layer, entity_id, fts_rowid) VALUES (?, ?, ?)`,
    [layer, entityId, rowid]
  );
}

export async function upsertFtsNote(note: {
  id: string;
  folder_id?: string | null;
  title: string;
  content: string;
  tags?: string[];
}): Promise<void> {
  const db = await getDb();
  await deleteFtsByEntity('notes', note.id);

  const tagsText = (note.tags || []).join(' ');
  const bodyText = (note.content || '').slice(0, 24000);
  const searchTokens = buildBilingualSearchTokens(`${note.title} ${tagsText} ${bodyText}`);

  const res = await db.run(
    `INSERT INTO fts_notes (entity_id, folder_id, title_text, body_text, tags_text, search_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [note.id, note.folder_id || '', note.title || '', bodyText, tagsText, searchTokens]
  );
  await recordFtsRowid('notes', note.id, res.lastID);
}

export async function deleteFtsNote(id: string): Promise<void> {
  await deleteFtsByEntity('notes', id);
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
  await deleteFtsByEntity('tasks', task.id);

  const subtasksText = (task.subtasks || []).map((s) => s.text).join(' ');
  const bodyText = [task.text, task.tag_text || '', task.notes || '', subtasksText]
    .filter(Boolean)
    .join('\n');
  const searchTokens = buildBilingualSearchTokens(bodyText);

  const res = await db.run(
    `INSERT INTO fts_tasks (entity_id, completed, date_str, body_text, search_tokens)
     VALUES (?, ?, ?, ?, ?)`,
    [task.id, task.completed ? '1' : '0', task.date || '', bodyText, searchTokens]
  );
  await recordFtsRowid('tasks', task.id, res.lastID);
}

export async function deleteFtsTask(id: string): Promise<void> {
  await deleteFtsByEntity('tasks', id);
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
  await deleteFtsByEntity('sessions', sess.id);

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

  const res = await db.run(
    `INSERT INTO fts_sessions (entity_id, project_key, agent_type, title_text, summary_text, search_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sess.id, sess.project_key || '', sess.agent_type, titleText, fullBodyText, searchTokens]
  );
  await recordFtsRowid('sessions', sess.id, res.lastID);
}

export async function deleteFtsSession(id: string): Promise<void> {
  await deleteFtsByEntity('sessions', id);
}

export async function upsertFtsIdea(board: {
  id: string;
  kind: string;
  title: string;
  summary_text?: string;
}): Promise<void> {
  const db = await getDb();
  await deleteFtsByEntity('ideas', board.id);

  const titleText = board.title || '';
  const bodyText = (board.summary_text || '').slice(0, 12000);
  const modeLabel = board.kind === 'sketch' ? '手绘 白板 草图 画布' : '思维 图表 流程图 架构图 脑图';
  const searchTokens = buildBilingualSearchTokens(`${titleText} ${modeLabel} ${bodyText}`);

  const res = await db.run(
    `INSERT INTO fts_ideas (entity_id, kind, title_text, body_text, search_tokens)
     VALUES (?, ?, ?, ?, ?)`,
    [board.id, board.kind, titleText, bodyText, searchTokens]
  );
  await recordFtsRowid('ideas', board.id, res.lastID);
}

export async function deleteFtsIdea(id: string): Promise<void> {
  await deleteFtsByEntity('ideas', id);
}

const globalForFts = globalThis as unknown as {
  __newmindFtsBackfilled?: boolean;
  __newmindFtsBackfillPromise?: Promise<void> | null;
};

export function resetFtsBackfillFlag(): void {
  globalForFts.__newmindFtsBackfilled = false;
  globalForFts.__newmindFtsBackfillPromise = null;
}

/**
 * 首次检测到某张业务表有数据但对应 FTS5 为空时，自动幂等回填索引（事务批处理 + 进程级零开销跳过）。
 */
export async function ensureFtsBackfilled(): Promise<void> {
  if (globalForFts.__newmindFtsBackfilled) return;
  if (globalForFts.__newmindFtsBackfillPromise) return globalForFts.__newmindFtsBackfillPromise;
  globalForFts.__newmindFtsBackfillPromise = (async () => {
    const db = await getDb();
    const [noteMain, noteFts, taskMain, taskFts, sessMain, sessFts, ideaMain, ideaFts] =
      await Promise.all([
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM notes`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_notes`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM tasks`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_tasks`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM agent_sessions`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_sessions`),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM idea_boards`).catch(() => ({ c: 0 })),
        db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_ideas`).catch(() => ({ c: 0 })),
      ]);

    await db.transaction(async () => {
      if ((noteMain?.c ?? 0) > 0 && (noteFts?.c ?? 0) === 0) {
        await db.run(`DELETE FROM fts_rowids WHERE layer = 'notes'`);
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
          const tagsText = (tagsByNote.get(nid) ?? []).join(' ');
          const title = String(r.title || '');
          const bodyText = String(r.content || '').slice(0, 24000);
          const searchTokens = buildBilingualSearchTokens(`${title} ${tagsText} ${bodyText}`);
          const res = await db.run(
            `INSERT INTO fts_notes (entity_id, folder_id, title_text, body_text, tags_text, search_tokens)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [nid, r.folder_id ? String(r.folder_id) : '', title, bodyText, tagsText, searchTokens]
          );
          await recordFtsRowid('notes', nid, res.lastID);
        }
      }

      if ((taskMain?.c ?? 0) > 0 && (taskFts?.c ?? 0) === 0) {
        await db.run(`DELETE FROM fts_rowids WHERE layer = 'tasks'`);
        const rows = (await db.all(
          `SELECT id, completed, date, text, tag_text, notes, subtasks FROM tasks`
        )) as Array<Record<string, unknown>>;
        for (const r of rows) {
          let subtasks: Array<{ text: string }> = [];
          try {
            subtasks = JSON.parse(String(r.subtasks || '[]'));
          } catch {}
          const tid = String(r.id);
          const subtasksText = subtasks.map((s) => s.text).join(' ');
          const bodyText = [
            String(r.text || ''),
            r.tag_text ? String(r.tag_text) : '',
            String(r.notes || ''),
            subtasksText,
          ]
            .filter(Boolean)
            .join('\n');
          const searchTokens = buildBilingualSearchTokens(bodyText);
          const res = await db.run(
            `INSERT INTO fts_tasks (entity_id, completed, date_str, body_text, search_tokens)
             VALUES (?, ?, ?, ?, ?)`,
            [tid, Boolean(r.completed) ? '1' : '0', String(r.date || ''), bodyText, searchTokens]
          );
          await recordFtsRowid('tasks', tid, res.lastID);
        }
      }

      if ((sessMain?.c ?? 0) > 0 && (sessFts?.c ?? 0) === 0) {
        await db.run(`DELETE FROM fts_rowids WHERE layer = 'sessions'`);
        const rows = (await db.all(
          `SELECT id, project_key, project_name, agent_type, title, summary_text, raw_transcript, project_cwd FROM agent_sessions`
        )) as Array<Record<string, unknown>>;
        for (const r of rows) {
          const sid = String(r.id);
          const titleText = String(r.title || '');
          const agentType = String(r.agent_type || '');
          const projectName = String(r.project_name || '');
          const bodyParts = [
            String(r.raw_transcript || ''),
            String(r.summary_text || ''),
            projectName,
            String(r.project_cwd || ''),
          ].filter(Boolean);
          const fullBodyText = bodyParts.join('\n').slice(0, 18000);
          const searchTokens = buildBilingualSearchTokens(
            `${titleText} ${projectName} ${agentType} ${fullBodyText}`,
            20000
          );
          const res = await db.run(
            `INSERT INTO fts_sessions (entity_id, project_key, agent_type, title_text, summary_text, search_tokens)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [sid, String(r.project_key || ''), agentType, titleText, fullBodyText, searchTokens]
          );
          await recordFtsRowid('sessions', sid, res.lastID);
        }
      }

      if ((ideaMain?.c ?? 0) > 0 && (ideaFts?.c ?? 0) === 0) {
        await db.run(`DELETE FROM fts_rowids WHERE layer = 'ideas'`);
        const rows = (await db.all(
          `SELECT id, kind, title, summary_text FROM idea_boards`
        )) as Array<{ id: string; kind: string; title: string; summary_text: string }>;
        for (const r of rows) {
          const bid = String(r.id);
          const kind = String(r.kind || 'sketch');
          const titleText = String(r.title || '');
          const bodyText = String(r.summary_text || '').slice(0, 12000);
          const modeLabel =
            kind === 'sketch' ? '手绘 白板 草图 画布' : '思维 图表 流程图 架构图 脑图';
          const searchTokens = buildBilingualSearchTokens(`${titleText} ${modeLabel} ${bodyText}`);
          const res = await db.run(
            `INSERT INTO fts_ideas (entity_id, kind, title_text, body_text, search_tokens)
             VALUES (?, ?, ?, ?, ?)`,
            [bid, kind, titleText, bodyText, searchTokens]
          );
          await recordFtsRowid('ideas', bid, res.lastID);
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
  const table = tableForLayer(layer);

  const qLower = query.trim().toLowerCase();
  const checkExact = qLower.length >= 2;

  try {
    const extraCols = layer === 'sessions' ? ', summary_text' : '';
    let exactExpr = '0';
    const params: unknown[] = [];
    if (checkExact) {
      if (layer === 'notes') {
        exactExpr = `(instr(lower(title_text), ?) > 0 OR instr(lower(body_text), ?) > 0 OR instr(lower(tags_text), ?) > 0)`;
        params.push(qLower, qLower, qLower);
      } else if (layer === 'ideas') {
        exactExpr = `(instr(lower(title_text), ?) > 0 OR instr(lower(body_text), ?) > 0)`;
        params.push(qLower, qLower);
      } else if (layer === 'tasks') {
        exactExpr = `(instr(lower(body_text), ?) > 0)`;
        params.push(qLower);
      } else {
        exactExpr = `(instr(lower(title_text), ?) > 0 OR instr(lower(summary_text), ?) > 0)`;
        params.push(qLower, qLower);
      }
    }
    params.push(matchExpr);

    let sql = `SELECT entity_id, bm25(${table}) AS rank, ${exactExpr} AS has_exact${extraCols}
               FROM ${table}
               WHERE ${table} MATCH ?`;

    if (options?.projectKey && layer === 'sessions') {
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
