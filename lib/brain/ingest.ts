import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { callLlmJson, loadLlmSettings } from '@/lib/llm';
import { listNotes } from '@/lib/services/notes';
import { listTasks } from '@/lib/services/tasks';
import { listEnrichedKnowledgeBases, readDocumentWindow } from '@/lib/weknora/service';
import { getBrainSettings } from '@/lib/brain/settings';
import { isNotePrivate, redactForExternalLlm } from '@/lib/brain/privacy';
import { listBrainProjects, saveBrainMemory } from '@/lib/brain/memory-service';
import { distillPendingSessions } from '@/lib/brain/distiller';
import type { MemoryKind } from '@/lib/brain/types';

export type IngestSourceKey = 'tasks' | 'notes' | 'kb' | 'sessions';

export interface IngestSourceSummary {
  source: IngestSourceKey;
  label: string;
  description: string;
  totalItems: number;
  ingestedItems: number;
  pendingItems: number;
  memoriesProduced: number;
  lastIngestedAt: string | null;
}

export interface IngestRunResult {
  source: IngestSourceKey;
  itemsScanned: number;
  itemsIngested: number;
  memoriesCreated: number;
  candidatesCreated: number;
  summary: string;
  durationMs: number;
}

type LlmExtractPayload = {
  items?: Array<{
    kind?: MemoryKind;
    scope?: 'global' | 'project';
    text?: string;
    why?: string;
    tags?: string[];
  }>;
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24);
}

function sqliteUtcToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.includes('T')) return raw.endsWith('Z') ? raw : `${raw}Z`;
  return `${raw.replace(' ', 'T')}Z`;
}

async function loadLlmAvailability(): Promise<{ configured: boolean; isLocal: boolean }> {
  try {
    const cfg = await loadLlmSettings('brain_distill');
    const isLocal =
      cfg.isLocal ||
      cfg.apiBase.toLowerCase().includes('127.0.0.1') ||
      cfg.apiBase.toLowerCase().includes('localhost');
    return {
      configured: Boolean(cfg.apiKey && cfg.apiKey.trim()) || isLocal,
      isLocal,
    };
  } catch {
    return { configured: false, isLocal: false };
  }
}

async function recordIngestLog(entry: {
  source: IngestSourceKey;
  itemsScanned: number;
  itemsIngested: number;
  memoriesCreated: number;
  candidatesCreated: number;
  ok: boolean;
  summary: string;
  durationMs: number;
}) {
  const db = await getDb();
  await db.run(
    `INSERT INTO brain_ingest_logs
     (id, source_layer, items_scanned, items_ingested, memories_created, candidates_created, ok, summary, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      entry.source,
      entry.itemsScanned,
      entry.itemsIngested,
      entry.memoriesCreated,
      entry.candidatesCreated,
      entry.ok ? 1 : 0,
      entry.summary,
      entry.durationMs,
    ]
  );
}

async function upsertIngestItem(input: {
  sourceLayer: IngestSourceKey;
  sourceRefId: string;
  title: string;
  projectKey: string;
  contentHash: string;
  status: 'synced' | 'error';
  memoriesCreated: number;
  lastError?: string | null;
}) {
  const db = await getDb();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO brain_ingest_items
     (id, source_layer, source_ref_id, title, project_key, content_hash, status, memories_created, last_error, last_ingested_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_layer, source_ref_id) DO UPDATE SET
       title = excluded.title,
       project_key = excluded.project_key,
       content_hash = excluded.content_hash,
       status = excluded.status,
       memories_created = brain_ingest_items.memories_created + excluded.memories_created,
       last_error = excluded.last_error,
       last_ingested_at = excluded.last_ingested_at,
       updated_at = excluded.updated_at`,
    [
      randomUUID(),
      input.sourceLayer,
      input.sourceRefId,
      input.title.slice(0, 160),
      input.projectKey,
      input.contentHash,
      input.status,
      input.memoriesCreated,
      input.lastError ?? null,
      now,
      now,
      now,
    ]
  );
}

async function resolveProjectByText(
  text: string
): Promise<{ projectKey: string; projectName: string }> {
  const projects = await listBrainProjects();
  const lower = text.toLowerCase();
  for (const p of projects) {
    if (p.name.length >= 2 && lower.includes(p.name.toLowerCase())) {
      return { projectKey: p.project_key, projectName: p.name };
    }
  }
  return { projectKey: '', projectName: '' };
}

function heuristicExtractFromMarkdown(
  title: string,
  body: string
): Array<{ kind: MemoryKind; text: string; why: string }> {
  const clean = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean && !title.trim()) return [];

  const lower = `${title} ${clean}`.toLowerCase();
  let kind: MemoryKind = 'fact';
  if (/规范|禁止|必须|原则|规则|rule|must|never/.test(lower)) kind = 'rule';
  else if (/流程|步骤|checklist|指南|方法|部署|sop|教程/.test(lower)) kind = 'procedure';
  else if (/复盘|踩坑|教训|决策|选择|对比/.test(lower)) kind = 'episode';
  else if (/偏好|习惯|风格/.test(lower)) kind = 'preference';

  const summary = clean ? `${title}：${clean.slice(0, 220)}` : title;
  return [
    {
      kind,
      text: summary.slice(0, 320),
      why: `自动归纳自「${title}」`,
    },
  ];
}

/** ===================== 1. L2 双链笔记直入 L5 湖区 ===================== */
export async function ingestFromNotes(maxItems = 8): Promise<IngestRunResult> {
  const started = Date.now();
  const [db, settings, llm] = await Promise.all([
    getDb(),
    getBrainSettings(),
    loadLlmAvailability(),
  ]);
  const notes = await listNotes({ limit: 300 });
  const existingRows = (await db.all(
    `SELECT source_ref_id, content_hash FROM brain_ingest_items WHERE source_layer = 'notes'`
  )) as Array<{ source_ref_id: string; content_hash: string }>;
  const hashMap = new Map(existingRows.map((r) => [r.source_ref_id, r.content_hash]));

  const pending = notes.filter((n) => {
    if (isNotePrivate({ tags: n.tags, content: n.content }, settings.privacy_rules)) {
      return false;
    }
    const h = sha256(`${n.title}\n${n.content}\n${n.tags.join(',')}`);
    return hashMap.get(n.id) !== h;
  });

  let itemsIngested = 0;
  let memoriesCreated = 0;
  let candidatesCreated = 0;

  for (const note of pending.slice(0, maxItems)) {
    const contentHash = sha256(`${note.title}\n${note.content}\n${note.tags.join(',')}`);
    const matched = await resolveProjectByText(`${note.title} ${note.tags.join(' ')}`);
    let extracted: Array<{
      kind?: MemoryKind;
      scope?: 'global' | 'project';
      text?: string;
      why?: string;
      tags?: string[];
    }> = [];

    if (llm.configured && (note.content || '').trim().length >= 30) {
      try {
        const safeContent = redactForExternalLlm((note.content || '').slice(0, 6000), {
          enabled: settings.privacy_redact_enabled,
          rules: settings.privacy_rules,
          isLocalModel: llm.isLocal,
        }).text;

        const payload = await callLlmJson<LlmExtractPayload>({
          scene: 'brain_distill',
          ledgerCategory: 'ingest_notes',
          isManual: false,
          modelOverride: settings.distill_model_override || undefined,
          systemPrompt: [
            '你是个人 Context Lake 知识入库编译引擎。',
            '从用户的个人笔记中提炼 1~3 条最值得跨 Agent 长期复用的原子记忆。',
            'kind 可选：rule（规范/约束）、preference（习惯偏好）、procedure（常用流程）、fact（稳定项目事实）、episode（架构决策/踩坑复盘）、reference（索引入口）。',
            '仅输出 JSON：{ "items": [{ "kind": "...", "scope": "global|project", "text": "...", "why": "...", "tags": ["..."] }] }。严禁输出隐私密钥。',
          ].join('\n'),
          userPrompt: `笔记标题：${note.title}\n标签：${note.tags.join(', ') || '无'}\n正文：\n${safeContent}`,
        });
        extracted = Array.isArray(payload?.items) ? payload.items : [];
      } catch {
        extracted = heuristicExtractFromMarkdown(note.title, note.content || '');
      }
    } else {
      extracted = heuristicExtractFromMarkdown(note.title, note.content || '');
    }

    let createdHere = 0;
    for (const item of extracted.slice(0, 3)) {
      const text = (item.text || '').trim();
      if (text.length < 4) continue;
      const scope = item.scope ?? (matched.projectKey ? 'project' : 'global');
      const res = await saveBrainMemory({
        text,
        kind: item.kind ?? 'fact',
        scope,
        projectKey: scope === 'global' ? '' : matched.projectKey,
        projectName: scope === 'global' ? '' : matched.projectName,
        why: item.why || `来源笔记：${note.title}`,
        tags: [...note.tags, ...(item.tags ?? [])].slice(0, 8),
        origin: 'distilled',
        sourceLayer: 'notes',
        sourceRefId: note.id,
        sourceTitle: note.title,
        sourceExcerpt: (note.content || '').slice(0, 260),
      });
      if (res.action === 'created') {
        createdHere += 1;
        if (res.memory.status === 'candidate') candidatesCreated += 1;
        else memoriesCreated += 1;
      }
    }

    await upsertIngestItem({
      sourceLayer: 'notes',
      sourceRefId: note.id,
      title: note.title,
      projectKey: matched.projectKey,
      contentHash,
      status: 'synced',
      memoriesCreated: createdHere,
    });
    itemsIngested += 1;
  }

  const durationMs = Date.now() - started;
  const summary =
    itemsIngested > 0
      ? `笔记入库 ${itemsIngested} 篇，新增 ${memoriesCreated} 条生效记忆、${candidatesCreated} 条待确认`
      : '所有笔记均已同步入湖';

  await recordIngestLog({
    source: 'notes',
    itemsScanned: notes.length,
    itemsIngested,
    memoriesCreated,
    candidatesCreated,
    ok: true,
    summary,
    durationMs,
  });

  return {
    source: 'notes',
    itemsScanned: notes.length,
    itemsIngested,
    memoriesCreated,
    candidatesCreated,
    summary,
    durationMs,
  };
}

/** ===================== 2. L1 待办实时工作态与重点提炼 ===================== */
export async function ingestFromTasks(): Promise<IngestRunResult> {
  const started = Date.now();
  const [db, settings, llm] = await Promise.all([
    getDb(),
    getBrainSettings(),
    loadLlmAvailability(),
  ]);
  const tasks = await listTasks({ limit: 120 });
  const activeTasks = tasks.filter((t) => !t.completed);
  const pinnedOrTagged = activeTasks.filter(
    (t) => t.is_pinned || t.tag_text || t.subtasks.length > 0
  );

  const existingRows = (await db.all(
    `SELECT source_ref_id, content_hash FROM brain_ingest_items WHERE source_layer = 'tasks'`
  )) as Array<{ source_ref_id: string; content_hash: string }>;
  const hashMap = new Map(existingRows.map((r) => [r.source_ref_id, r.content_hash]));

  const targets = pinnedOrTagged.length > 0 ? pinnedOrTagged : activeTasks.slice(0, 12);
  let itemsIngested = 0;
  let memoriesCreated = 0;
  let candidatesCreated = 0;

  const changedTasks = targets.filter((t) => {
    const h = sha256(`${t.text}|${t.date}|${t.tag_text || ''}|${t.is_pinned}|${t.subtasks.length}`);
    return hashMap.get(t.id) !== h;
  });

  if (changedTasks.length > 0) {
    if (llm.configured && changedTasks.length >= 2) {
      try {
        const rawListText = changedTasks
          .slice(0, 20)
          .map(
            (t) =>
              `- [${t.date}${t.is_pinned ? ' 置顶' : ''}${t.tag_text ? ` #${t.tag_text}` : ''}] ${t.text}`
          )
          .join('\n');
        const safeListText = redactForExternalLlm(rawListText, {
          enabled: settings.privacy_redact_enabled,
          rules: settings.privacy_rules,
          isLocalModel: llm.isLocal,
        }).text;

        const payload = await callLlmJson<LlmExtractPayload>({
          scene: 'brain_distill',
          ledgerCategory: 'ingest_notes',
          isManual: false,
          modelOverride: settings.distill_model_override || undefined,
          systemPrompt: [
            '你是个人 Context Lake 的工作态编译引擎。',
            '分析用户当前的重要待办清单，提炼 1~2 条反映用户近期核心项目目标或关注重点的精炼上下文（kind 用 fact 或 procedure）。',
            '如果待办纯属琐碎杂事，可返回空数组。仅输出 JSON：{ "items": [...] }。',
          ].join('\n'),
          userPrompt: safeListText,
        });
        for (const item of (payload?.items ?? []).slice(0, 2)) {
          const text = (item.text || '').trim();
          if (text.length < 4) continue;
          const matched = await resolveProjectByText(text);
          const res = await saveBrainMemory({
            text,
            kind: item.kind ?? 'fact',
            scope: matched.projectKey ? 'project' : 'global',
            projectKey: matched.projectKey,
            projectName: matched.projectName,
            why: item.why || '从近期重点待办中自动归纳',
            tags: item.tags ?? ['当前焦点'],
            origin: 'distilled',
            sourceLayer: 'tasks',
            sourceRefId: changedTasks[0].id,
            sourceTitle: `近期重点待办（${changedTasks.length} 项）`,
            sourceExcerpt: safeListText.slice(0, 300),
          });
          if (res.action === 'created') {
            if (res.memory.status === 'candidate') candidatesCreated += 1;
            else memoriesCreated += 1;
          }
        }
      } catch {
        // fallback below marks synced without failing
      }
    }

    for (const t of changedTasks.slice(0, 25)) {
      const h = sha256(`${t.text}|${t.date}|${t.tag_text || ''}|${t.is_pinned}|${t.subtasks.length}`);
      const matched = await resolveProjectByText(`${t.text} ${t.tag_text || ''}`);
      await upsertIngestItem({
        sourceLayer: 'tasks',
        sourceRefId: t.id,
        title: t.text,
        projectKey: matched.projectKey,
        contentHash: h,
        status: 'synced',
        memoriesCreated: 0,
      });
      itemsIngested += 1;
    }
  }

  const durationMs = Date.now() - started;
  const summary =
    itemsIngested > 0
      ? `同步 ${itemsIngested} 条待办工作态，提炼 ${memoriesCreated} 条焦点记忆`
      : '当前待办工作态已是最新';

  await recordIngestLog({
    source: 'tasks',
    itemsScanned: activeTasks.length,
    itemsIngested,
    memoriesCreated,
    candidatesCreated,
    ok: true,
    summary,
    durationMs,
  });

  return {
    source: 'tasks',
    itemsScanned: activeTasks.length,
    itemsIngested,
    memoriesCreated,
    candidatesCreated,
    summary,
    durationMs,
  };
}

/** ===================== 3. L3 外部资料知识库直入 L5 湖区 ===================== */
export async function ingestFromKb(maxDocs = 6): Promise<IngestRunResult> {
  const started = Date.now();
  const [db, settings, llm] = await Promise.all([
    getDb(),
    getBrainSettings(),
    loadLlmAvailability(),
  ]);
  const docRows = (await db.all(
    `SELECT knowledge_id, kb_id, title, file_type, updated_at
     FROM kb_document_meta
     WHERE title <> ''
     ORDER BY updated_at DESC
     LIMIT 200`
  )) as Array<{
    knowledge_id: string;
    kb_id: string;
    title: string;
    file_type: string | null;
    updated_at: string;
  }>;

  const existingRows = (await db.all(
    `SELECT source_ref_id, content_hash FROM brain_ingest_items WHERE source_layer = 'kb'`
  )) as Array<{ source_ref_id: string; content_hash: string }>;
  const hashMap = new Map(existingRows.map((r) => [r.source_ref_id, r.content_hash]));

  const kbs = await listEnrichedKnowledgeBases().catch(() => []);
  const kbNameMap = new Map(kbs.map((k) => [k.id, k.name]));

  const pending = docRows.filter((d) => {
    const h = sha256(`${d.title}|${d.updated_at}`);
    return hashMap.get(d.knowledge_id) !== h;
  });

  let itemsIngested = 0;
  let memoriesCreated = 0;
  let candidatesCreated = 0;

  for (const doc of pending.slice(0, maxDocs)) {
    const contentHash = sha256(`${doc.title}|${doc.updated_at}`);
    const kbName = kbNameMap.get(doc.kb_id) || '知识库';
    const matched = await resolveProjectByText(`${doc.title} ${kbName}`);

    let previewText = '';
    try {
      const win = await readDocumentWindow({
        knowledgeId: doc.knowledge_id,
        page: 1,
        pageSize: 4,
      });
      previewText = (win.chunks || [])
        .map((c) => c.content)
        .join('\n')
        .slice(0, 5000);
    } catch {
      previewText = '';
    }

    let extracted: Array<{
      kind?: MemoryKind;
      scope?: 'global' | 'project';
      text?: string;
      why?: string;
      tags?: string[];
    }> = [];

    if (llm.configured && previewText.trim().length >= 50) {
      try {
        const safePreview = redactForExternalLlm(previewText, {
          enabled: settings.privacy_redact_enabled,
          rules: settings.privacy_rules,
          isLocalModel: llm.isLocal,
        }).text;

        const payload = await callLlmJson<LlmExtractPayload>({
          scene: 'brain_distill',
          ledgerCategory: 'ingest_kb',
          isManual: false,
          modelOverride: settings.distill_model_override || undefined,
          systemPrompt: [
            '你是个人 Context Lake 资料库编译引擎。',
            '从外部资料文档的摘要片段中提炼 1~2 条最核心的索引、规范或方法论（kind 优先 reference / rule / procedure / fact），方便外部 Agent 快速定位和复用。',
            '仅输出 JSON：{ "items": [{ "kind": "...", "scope": "global|project", "text": "...", "why": "...", "tags": ["..."] }] }。',
          ].join('\n'),
          userPrompt: `资料库：${kbName}\n文档标题：${doc.title}\n文档前段内容：\n${safePreview}`,
        });
        extracted = Array.isArray(payload?.items) ? payload.items : [];
      } catch {
        extracted = heuristicExtractFromMarkdown(doc.title, previewText);
      }
    } else {
      extracted = [
        {
          kind: 'reference',
          text: `资料库「${kbName}」已收录文档《${doc.title}》${previewText ? `：${previewText.replace(/\s+/g, ' ').slice(0, 180)}` : ''}`,
          why: '外部资料库文档索引',
          tags: [kbName],
        },
      ];
    }

    let createdHere = 0;
    for (const item of extracted.slice(0, 2)) {
      const text = (item.text || '').trim();
      if (text.length < 4) continue;
      const scope = item.scope ?? (matched.projectKey ? 'project' : 'global');
      const res = await saveBrainMemory({
        text,
        kind: item.kind ?? 'reference',
        scope,
        projectKey: scope === 'global' ? '' : matched.projectKey,
        projectName: scope === 'global' ? '' : matched.projectName,
        why: item.why || `来源资料库「${kbName}」文档《${doc.title}》`,
        tags: [kbName, ...(item.tags ?? [])].slice(0, 8),
        origin: 'distilled',
        sourceLayer: 'kb',
        sourceRefId: doc.knowledge_id,
        sourceTitle: doc.title,
        sourceExcerpt: previewText.slice(0, 260),
      });
      if (res.action === 'created') {
        createdHere += 1;
        if (res.memory.status === 'candidate') candidatesCreated += 1;
        else memoriesCreated += 1;
      }
    }

    await upsertIngestItem({
      sourceLayer: 'kb',
      sourceRefId: doc.knowledge_id,
      title: doc.title,
      projectKey: matched.projectKey,
      contentHash,
      status: 'synced',
      memoriesCreated: createdHere,
    });
    itemsIngested += 1;
  }

  const durationMs = Date.now() - started;
  const summary =
    itemsIngested > 0
      ? `知识库入库 ${itemsIngested} 篇文档，新增 ${memoriesCreated} 条索引/规范、${candidatesCreated} 条待确认`
      : '知识库文档均已同步入湖';

  await recordIngestLog({
    source: 'kb',
    itemsScanned: docRows.length,
    itemsIngested,
    memoriesCreated,
    candidatesCreated,
    ok: true,
    summary,
    durationMs,
  });

  return {
    source: 'kb',
    itemsScanned: docRows.length,
    itemsIngested,
    memoriesCreated,
    candidatesCreated,
    summary,
    durationMs,
  };
}

/** ===================== 4. L4 AI 会话直入 L5 湖区 ===================== */
export async function ingestFromSessions(maxSessions = 5): Promise<IngestRunResult> {
  const started = Date.now();
  const res = await distillPendingSessions({ maxSessions, scanFirst: true });
  const memoriesCreated = res.processed.reduce((s, r) => s + r.createdActive, 0);
  const candidatesCreated = res.processed.reduce((s, r) => s + r.createdCandidate, 0);
  const durationMs = Date.now() - started;
  const summary =
    res.processed.length > 0
      ? `提炼 ${res.processed.length} 段 AI 会话，新增 ${memoriesCreated} 条生效记忆、${candidatesCreated} 条待确认`
      : `扫描 ${res.scanned?.discovered ?? 0} 段会话，当前无待提炼增量`;

  await recordIngestLog({
    source: 'sessions',
    itemsScanned: res.scanned?.discovered ?? res.processed.length,
    itemsIngested: res.processed.length,
    memoriesCreated,
    candidatesCreated,
    ok: true,
    summary,
    durationMs,
  });

  return {
    source: 'sessions',
    itemsScanned: res.scanned?.discovered ?? res.processed.length,
    itemsIngested: res.processed.length,
    memoriesCreated,
    candidatesCreated,
    summary,
    durationMs,
  };
}

export async function ingestAllFourSources(): Promise<IngestRunResult[]> {
  const results: IngestRunResult[] = [];
  for (const fn of [
    () => ingestFromTasks(),
    () => ingestFromNotes(6),
    () => ingestFromKb(5),
    () => ingestFromSessions(4),
  ]) {
    try {
      results.push(await fn());
    } catch (err) {
      results.push({
        source: 'sessions',
        itemsScanned: 0,
        itemsIngested: 0,
        memoriesCreated: 0,
        candidatesCreated: 0,
        summary: err instanceof Error ? err.message : '入库失败',
        durationMs: 0,
      });
    }
  }
  return results;
}

export async function getFourSourceIngestionOverview() {
  const db = await getDb();
  const [
    tasksTotalRow,
    notesTotalRow,
    kbDocsTotalRow,
    sessionsRow,
    ingestBySourceRows,
    memBySourceRows,
    recentLogsRows,
    recentItemsRows,
  ] = await Promise.all([
    db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM tasks WHERE completed = 0`),
    db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM notes`),
    db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM kb_document_meta`),
    db.get<{ total: number; distilled: number; pending: number; last_at: string | null }>(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'distilled' THEN 1 ELSE 0 END) AS distilled,
         SUM(CASE WHEN status IN ('discovered', 'error') THEN 1 ELSE 0 END) AS pending,
         MAX(last_distilled_at) AS last_at
       FROM agent_sessions`
    ),
    db.all<Array<{ source_layer: string; count: number; last_at: string | null }>>(
      `SELECT source_layer, COUNT(*) AS count, MAX(last_ingested_at) AS last_at
       FROM brain_ingest_items
       WHERE status = 'synced'
       GROUP BY source_layer`
    ),
    db.all<Array<{ source_layer: string; count: number }>>(
      `SELECT
         CASE
           WHEN source_layer IS NOT NULL AND source_layer != 'manual' THEN source_layer
           WHEN source_session_id IS NOT NULL THEN 'sessions'
           ELSE 'manual'
         END AS source_layer,
         COUNT(*) AS count
       FROM brain_memories
       WHERE status IN ('active', 'candidate')
       GROUP BY 1`
    ),
    db.all<
      Array<{
        id: string;
        source_layer: string;
        items_scanned: number;
        items_ingested: number;
        memories_created: number;
        candidates_created: number;
        ok: number;
        summary: string;
        duration_ms: number;
        created_at: string;
      }>
    >(`SELECT * FROM brain_ingest_logs ORDER BY created_at DESC LIMIT 30`),
    db.all<
      Array<{
        id: string;
        source_layer: string;
        source_ref_id: string;
        title: string;
        project_key: string;
        status: string;
        memories_created: number;
        last_ingested_at: string;
      }>
    >(
      `SELECT id, source_layer, source_ref_id, title, project_key, status, memories_created, last_ingested_at
       FROM brain_ingest_items
       ORDER BY last_ingested_at DESC
       LIMIT 60`
    ),
  ]);

  const syncedMap = new Map(
    ingestBySourceRows.map((r) => [
      r.source_layer,
      { count: Number(r.count || 0), lastAt: r.last_at },
    ])
  );
  const memMap = new Map(memBySourceRows.map((r) => [r.source_layer, Number(r.count || 0)]));

  const tasksTotal = Number(tasksTotalRow?.count || 0);
  const notesTotal = Number(notesTotalRow?.count || 0);
  const kbTotal = Number(kbDocsTotalRow?.count || 0);
  const sessionsTotal = Number(sessionsRow?.total || 0);

  const tasksSynced = Math.min(tasksTotal, syncedMap.get('tasks')?.count ?? 0);
  const notesSynced = Math.min(notesTotal, syncedMap.get('notes')?.count ?? 0);
  const kbSynced = Math.min(kbTotal, syncedMap.get('kb')?.count ?? 0);
  const sessionsSynced = Number(sessionsRow?.distilled || 0);

  const sources: IngestSourceSummary[] = [
    {
      source: 'tasks',
      label: '待办',
      description: '实时工作态与近期重点目标',
      totalItems: tasksTotal,
      ingestedItems: tasksSynced,
      pendingItems: Math.max(0, tasksTotal - tasksSynced),
      memoriesProduced: memMap.get('tasks') ?? 0,
      lastIngestedAt: sqliteUtcToIso(syncedMap.get('tasks')?.lastAt),
    },
    {
      source: 'notes',
      label: '笔记',
      description: '个人经验、复盘与方法论沉淀',
      totalItems: notesTotal,
      ingestedItems: notesSynced,
      pendingItems: Math.max(0, notesTotal - notesSynced),
      memoriesProduced: memMap.get('notes') ?? 0,
      lastIngestedAt: sqliteUtcToIso(syncedMap.get('notes')?.lastAt),
    },
    {
      source: 'kb',
      label: '知识库',
      description: '外部资料文档与规范参考',
      totalItems: kbTotal,
      ingestedItems: kbSynced,
      pendingItems: Math.max(0, kbTotal - kbSynced),
      memoriesProduced: memMap.get('kb') ?? 0,
      lastIngestedAt: sqliteUtcToIso(syncedMap.get('kb')?.lastAt),
    },
    {
      source: 'sessions',
      label: 'AI 会话',
      description: '本机多 Agent 对话与执行轨迹',
      totalItems: sessionsTotal,
      ingestedItems: sessionsSynced,
      pendingItems: Number(sessionsRow?.pending || 0),
      memoriesProduced: memMap.get('sessions') ?? 0,
      lastIngestedAt: sqliteUtcToIso(sessionsRow?.last_at),
    },
  ];

  return {
    sources,
    recentLogs: recentLogsRows.map((l) => ({
      ...l,
      ok: Boolean(l.ok),
      created_at_iso: sqliteUtcToIso(l.created_at) || new Date().toISOString(),
    })),
    recentItems: recentItemsRows.map((it) => ({
      ...it,
      last_ingested_at_iso: sqliteUtcToIso(it.last_ingested_at) || new Date().toISOString(),
    })),
  };
}
