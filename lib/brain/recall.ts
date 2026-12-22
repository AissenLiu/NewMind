import { getDb } from '@/lib/db';
import { getLicenseStatus } from '@/lib/license';
import { getNote, listNotes } from '@/lib/services/notes';
import { getTask, listTasks } from '@/lib/services/tasks';
import { searchClipboard } from '@/lib/services/clipboard';
import {
  listEnrichedKnowledgeBases,
  readDocumentWindow,
  searchKnowledgeBases,
} from '@/lib/weknora/service';
import { wkGetWikiPage, wkHybridSearch, wkSearchWikiPages } from '@/lib/weknora/client';
import { getKbSettings } from '@/lib/weknora/settings';
import { isEngineWarm, resolveWeKnoraRuntimeDir, warmEngineInBackground } from '@/lib/weknora/runtime';
import { resolveModelForScene } from '@/lib/models/registry';
import { mapWeKnoraKnowledgeToEntities } from '@/lib/brain/lake-sync';
import {
  MEMORY_KIND_META,
  type AgentSourceType,
  type BrainLayer,
  type BrainMemoryRecord,
  type MemoryKind,
  type RecallCitation,
  type RecallContextResponse,
  type RecallEngineTier,
  type RecallResultItem,
} from '@/lib/brain/types';
import {
  getBrainMemoriesByIds,
  getBrainMemory,
  listBrainMemories,
  listBrainProjects,
  touchMemoriesOnRecall,
} from '@/lib/brain/memory-service';
import { listAgentSessions, readSessionTranscriptForPreview } from '@/lib/brain/sessions/scanner';
import { searchFtsLayer } from '@/lib/brain/fts';
import { redactHardSecrets } from '@/lib/brain/privacy';
import { getCurrentMcpOrigin } from '@/lib/mcp/client-context';

function buildOpenUrl(pathWithQuery: string, origin?: string): string {
  const base = (origin || getCurrentMcpOrigin()).replace(/\/+$/, '');
  return `${base}${pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`}`;
}

function normalizeDatePrefix(raw?: string | null): string {
  if (!raw) return '';
  const m = String(raw).trim().match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : '';
}

function inDateRange(
  dateOrIso: string | null | undefined,
  dateFrom?: string,
  dateTo?: string
): boolean {
  if (!dateFrom && !dateTo) return true;
  const d = normalizeDatePrefix(dateOrIso);
  if (!d) return false;
  if (dateFrom && d < dateFrom) return false;
  if (dateTo && d > dateTo) return false;
  return true;
}

const LAYER_LABELS: Record<BrainLayer, string> = {
  tasks: '待办',
  notes: '笔记',
  kb: '知识库',
  sessions: 'AI 会话',
  brain: '长期记忆',
};

const ALL_LAYERS: BrainLayer[] = ['brain', 'notes', 'kb', 'tasks', 'sessions'];

type IntentHint =
  | 'working_state'
  | 'procedural'
  | 'external_doc'
  | 'personal_note'
  | 'session_trace'
  | 'balanced';

function detectIntentHint(query: string): IntentHint {
  const q = query.toLowerCase();
  if (/今天|待办|任务|计划|截止|剪切板|todo|clipboard/.test(q)) return 'working_state';
  if (/怎么|步骤|流程|部署|打包|排错|checklist|sop|命令|脚本/.test(q)) return 'procedural';
  if (/文档|pdf|规范|手册|api|参考|论文|合同|制度/.test(q)) return 'external_doc';
  if (/笔记|复盘|日记|以前写过|双链/.test(q)) return 'personal_note';
  if (/上次聊|对话|会话|claude|cursor|codex|antigravity/.test(q)) return 'session_trace';
  return 'balanced';
}

async function resolveMatchedProject(
  projectHint?: string,
  query?: string
): Promise<{ project_key: string; name: string } | null> {
  const projects = await listBrainProjects();
  if (projects.length === 0) return null;

  if (projectHint && projectHint.trim()) {
    const hint = projectHint.trim().toLowerCase().replace(/^project:/i, '');
    const matched = projects.find(
      (p) =>
        p.project_key.toLowerCase() === hint ||
        p.name.toLowerCase() === hint ||
        p.project_key.toLowerCase().includes(hint) ||
        p.root_paths.some(
          (rp) =>
            rp.toLowerCase() === hint ||
            hint.startsWith(`${rp.toLowerCase()}/`) ||
            rp.toLowerCase().endsWith(`/${hint}`)
        )
    );
    if (matched) return { project_key: matched.project_key, name: matched.name };
  }

  if (query && query.trim()) {
    const qLower = query.toLowerCase();
    const matched = projects.find(
      (p) => p.name.length >= 2 && qLower.includes(p.name.toLowerCase())
    );
    if (matched) return { project_key: matched.project_key, name: matched.name };
  }

  return null;
}

function recencyFactor(iso?: string | null, halfLifeDays = 90): number {
  if (!iso) return 0.5;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 0.5;
  const days = Math.max(0, (Date.now() - ts) / (24 * 60 * 60 * 1000));
  return Math.exp(-days / halfLifeDays);
}

async function raceTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<{ timedOut: boolean; value?: T }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
  });
  try {
    const res = await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      timeoutPromise,
    ]);
    return res;
  } catch {
    return { timedOut: false, value: undefined };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * L5 One Brain 统一召回与融合精排引擎：
 * - 彻底消除 LIMIT 200/300 内存全扫截断，L1/L2/L4/L5 全量走原生双语 SQLite FTS5
 * - L3 资料库走 WeKnora 混合检索 + Rerank
 * - 项目软加权防多项目串台（当前项目 ×1.28、通用 ×1.08、其他项目 ×0.65）
 */
export async function recallContext(params: {
  query?: string;
  project?: string;
  layers?: BrainLayer[];
  kinds?: MemoryKind[];
  dateFrom?: string;
  dateTo?: string;
  agentType?: AgentSourceType;
  includeWiki?: boolean;
  mode?: 'compact' | 'deep';
  limit?: number;
  origin?: string;
}): Promise<RecallContextResponse> {
  const query = (params.query || '').trim();
  const dateFrom = normalizeDatePrefix(params.dateFrom) || undefined;
  const dateTo = normalizeDatePrefix(params.dateTo) || undefined;
  const agentType = params.agentType || undefined;
  const origin = params.origin;
  const mode = params.mode === 'deep' ? 'deep' : 'compact';
  const limit = Math.min(30, Math.max(1, params.limit ?? (mode === 'deep' ? 16 : 10)));
  const maxSnippetLen = mode === 'deep' ? 900 : 280;

  const license = await getLicenseStatus();
  const proActive = license.active;

  const explicitLayers =
    Array.isArray(params.layers) && params.layers.length > 0
      ? Array.from(new Set(params.layers))
      : null;
  const routedMode: 'auto' | 'explicit' = explicitLayers ? 'explicit' : 'auto';
  const intentHint: IntentHint = query ? detectIntentHint(query) : 'balanced';
  // 若显式指定了 agentType 但未指定 layers，自动聚焦 sessions + brain
  const requestedLayers: BrainLayer[] =
    explicitLayers ?? (agentType ? ['sessions', 'brain'] : ALL_LAYERS);

  const allowedLayers = proActive
    ? requestedLayers
    : requestedLayers.filter((l) => l === 'tasks');

  const upgradeHint =
    !proActive && requestedLayers.some((l) => l !== 'tasks')
      ? '笔记、本地资料库、AI 会话与长期记忆属于 NewMind Pro 权益，当前仅返回待办结果。开启 14 天试用或激活 Pro 后即可解锁完整跨源检索。'
      : undefined;

  const matchedProject = proActive ? await resolveMatchedProject(params.project, query) : null;
  const kindFilterSet =
    Array.isArray(params.kinds) && params.kinds.length > 0 ? new Set(params.kinds) : null;

  // 检测语义引擎可用性与 Stale-While-Waking 冷启竞速配置
  const needsSemantic =
    proActive && Boolean(query) && allowedLayers.some((l) => l !== 'tasks');
  let semanticEnabled = false;
  let semanticTimeoutMs = mode === 'deep' ? 8000 : 1200;
  let sysMemoriesKbId = '';
  let sysNotesKbId = '';
  let sysSessionsKbId = '';
  let sysWikiKbId = '';
  let degradedReason: string | undefined;

  if (needsSemantic) {
    const [kbSettings, embedSpec] = await Promise.all([
      getKbSettings().catch(() => null),
      resolveModelForScene('embedding').catch(() => null),
    ]);
    const hasEngine =
      kbSettings &&
      (kbSettings.engineMode === 'external'
        ? Boolean(kbSettings.externalBaseUrl)
        : Boolean(resolveWeKnoraRuntimeDir()));

    if (kbSettings && hasEngine && embedSpec) {
      sysMemoriesKbId = kbSettings.sysMemoriesKbId || '';
      sysNotesKbId = kbSettings.sysNotesKbId || '';
      sysSessionsKbId = kbSettings.sysSessionsKbId || '';
      sysWikiKbId = kbSettings.sysWikiKbId || '';
      if (!isEngineWarm()) {
        // 非阻塞预热，不阻塞主链路；compact 模式下最多竞速等待 1200ms
        warmEngineInBackground();
      } else {
        semanticTimeoutMs = mode === 'deep' ? 8000 : 3500;
      }
      semanticEnabled = true;
    }
  }

  const items: RecallResultItem[] = [];
  const touchedMemoryIds: string[] = [];
  let usedWeKnora = false;
  let usedFts5 = false;

  await Promise.all(
    allowedLayers.map(async (layer) => {
      try {
        if (layer === 'brain') {
          let candidates: Array<{
            mem: BrainMemoryRecord;
            relScore: number;
            engine: 'sqlite_fts5' | 'weknora_hybrid';
          }> = [];

          if (query) {
            const ftsPromise = searchFtsLayer('brain', query, { limit: Math.max(25, limit * 2) });
            const wkPromise =
              semanticEnabled && sysMemoriesKbId
                ? raceTimeout(
                    wkHybridSearch(sysMemoriesKbId, {
                      queryText: query,
                      matchCount: Math.max(20, limit * 2),
                    }),
                    semanticTimeoutMs
                  )
                : Promise.resolve({ timedOut: false, value: undefined });

            const [ftsHits, wkRace] = await Promise.all([ftsPromise, wkPromise]);
            if (wkRace.timedOut && !degradedReason) {
              degradedReason = 'semantic_engine_warming';
            }

            const ftsScoreMap = new Map<string, number>();
            if (ftsHits.length > 0) {
              usedFts5 = true;
              for (const h of ftsHits) ftsScoreMap.set(h.entity_id, h.score);
            }

            const wkScoreMap = new Map<string, number>();
            const wkResults = Array.isArray(wkRace.value) ? wkRace.value : [];
            if (wkResults.length > 0) {
              usedWeKnora = true;
              const knToMem = await mapWeKnoraKnowledgeToEntities(
                'memory',
                wkResults.map((r) => r.knowledge_id)
              );
              for (const r of wkResults) {
                const memId = knToMem.get(r.knowledge_id);
                if (!memId) continue;
                const sc = Math.min(1, Math.max(0.1, Number(r.score ?? 0.55)));
                wkScoreMap.set(memId, Math.max(wkScoreMap.get(memId) ?? 0, sc));
              }
            }

            const allIds = Array.from(new Set([...ftsScoreMap.keys(), ...wkScoreMap.keys()]));
            if (allIds.length > 0) {
              const memMap = await getBrainMemoriesByIds(allIds);
              for (const id of allIds) {
                const mem = memMap.get(id);
                if (!mem || mem.status !== 'active' || mem.superseded_by) continue;
                if (kindFilterSet && !kindFilterSet.has(mem.kind)) continue;
                if (!inDateRange(mem.updated_at || mem.created_at, dateFrom, dateTo)) continue;
                const sFts = ftsScoreMap.get(id);
                const sWk = wkScoreMap.get(id);
                // Tier 2 双路融合：0.72 * S_wk + 0.28 * S_fts；新写未向量化走 FTS5 兜底保 Read-Your-Writes
                const relScore =
                  sWk !== undefined && sFts !== undefined
                    ? 0.72 * sWk + 0.28 * sFts
                    : sWk !== undefined
                    ? sWk
                    : sFts ?? 0.4;
                candidates.push({
                  mem,
                  relScore,
                  engine: sWk !== undefined ? 'weknora_hybrid' : 'sqlite_fts5',
                });
              }
            }
          } else {
            const recent = await listBrainMemories({ status: 'active', limit: 60 });
            candidates = recent
              .filter(
                (m) =>
                  (!kindFilterSet || kindFilterSet.has(m.kind)) &&
                  inDateRange(m.updated_at || m.created_at, dateFrom, dateTo)
              )
              .slice(0, 30)
              .map((mem) => ({ mem, relScore: 0.55, engine: 'sqlite_fts5' as const }));
          }

          const scored = candidates.map(({ mem, relScore, engine }) => {
            const wPin = mem.is_pinned ? 1.3 : 1.0;
            const wFixed = mem.is_user_edited || mem.origin === 'user' ? 1.08 : 1.0;
            const wStrength =
              0.85 + 0.35 * Math.min(1, Math.log(1 + Math.max(0, mem.strength)) / Math.log(6));

            // One Brain 软加权防串台
            let wProj = 1.0;
            if (matchedProject) {
              if (mem.project_key === matchedProject.project_key) wProj = 1.28;
              else if (mem.project_key === '') wProj = 1.08;
              else wProj = 0.65;
            } else if (mem.project_key === '') {
              wProj = 1.06;
            }

            const wIntent =
              intentHint === 'procedural' && mem.kind === 'procedure' ? 1.18 : 1.0;

            const authority =
              mem.is_pinned
                ? 1.0
                : mem.kind === 'rule' || mem.kind === 'profile'
                ? 0.98
                : mem.kind === 'procedure'
                ? 0.93
                : mem.kind === 'preference'
                ? 0.9
                : mem.kind === 'fact' || mem.kind === 'episode'
                ? 0.84
                : 0.8;

            const govScore = Math.min(1.3, relScore * wPin * wFixed * wStrength * wProj * wIntent);
            const finalScore =
              0.7 * govScore + 0.22 * authority + 0.08 * recencyFactor(mem.updated_at, 90);
            return { mem, finalScore, authority, engine };
          });

          scored.sort((a, b) => b.finalScore - a.finalScore);

          for (const { mem, finalScore, authority, engine } of scored.slice(0, limit)) {
            touchedMemoryIds.push(mem.id);
            const citation: RecallCitation = {
              cite_key: `[L5-${items.length + 1}]`,
              source_layer: 'brain',
              origin_layer: mem.source_layer,
              origin_ref_id: mem.source_ref_id,
              origin_title: mem.source_title || undefined,
              engine,
            };
            items.push({
              layer: 'brain',
              layer_label: LAYER_LABELS.brain,
              id: mem.id,
              title: `[${MEMORY_KIND_META[mem.kind].shortLabel}] ${mem.text.split('\n')[0].slice(0, 60)}`,
              snippet: `${mem.text}${mem.why ? `\n原因：${mem.why}` : ''}`.slice(0, maxSnippetLen),
              score: Math.round(finalScore * 1000) / 1000,
              authority,
              project_key: mem.project_key,
              project_name: mem.project_name || '通用',
              kind: mem.kind,
              open_url: buildOpenUrl(`/context/memory?memoryId=${encodeURIComponent(mem.id)}`, origin),
              citation,
              meta: {
                origin: mem.origin,
                pinned: mem.is_pinned,
                tags: mem.tags,
                use_count: mem.use_count,
                promoted_note_id: mem.promoted_note_id,
              },
              updated_at: mem.updated_at,
            });
          }
        } else if (layer === 'notes') {
          if (query) {
            const ftsPromise = searchFtsLayer('notes', query, { limit: Math.max(15, limit) });
            const wkPromise =
              semanticEnabled && sysNotesKbId
                ? raceTimeout(
                    wkHybridSearch(sysNotesKbId, {
                      queryText: query,
                      matchCount: Math.max(12, limit),
                    }),
                    semanticTimeoutMs
                  )
                : Promise.resolve({ timedOut: false, value: undefined });

            const [ftsHits, wkRace] = await Promise.all([ftsPromise, wkPromise]);
            if (wkRace.timedOut && !degradedReason) {
              degradedReason = 'semantic_engine_warming';
            }

            const ftsMap = new Map<string, number>();
            if (ftsHits.length > 0) {
              usedFts5 = true;
              for (const h of ftsHits) ftsMap.set(h.entity_id, h.score);
            }

            const wkMap = new Map<string, { score: number; excerpt: string }>();
            const wkResults = Array.isArray(wkRace.value) ? wkRace.value : [];
            if (wkResults.length > 0) {
              usedWeKnora = true;
              const knToNote = await mapWeKnoraKnowledgeToEntities(
                'note',
                wkResults.map((r) => r.knowledge_id)
              );
              for (const r of wkResults) {
                const noteId = knToNote.get(r.knowledge_id);
                if (!noteId) continue;
                const sc = Math.min(1, Math.max(0.1, Number(r.score ?? 0.55)));
                const prev = wkMap.get(noteId);
                if (!prev || sc > prev.score) {
                  wkMap.set(noteId, { score: sc, excerpt: String(r.content || '') });
                }
              }
            }

            const allIds = Array.from(new Set([...ftsMap.keys(), ...wkMap.keys()]));
            if (allIds.length > 0) {
              const db = await getDb();
              const placeholders = allIds.map(() => '?').join(', ');
              const rows = (await db.all(
                `SELECT id, title, content, is_pinned, is_daily, daily_date, word_count, updated_at
                 FROM notes WHERE id IN (${placeholders})`,
                allIds
              )) as Array<Record<string, unknown>>;
              const rowMap = new Map(rows.map((r) => [String(r.id), r]));

              const noteScored = allIds
                .map((id) => {
                  const n = rowMap.get(id);
                  if (!n) return null;
                  const noteDate = String(n.daily_date || n.updated_at || '');
                  if (!inDateRange(noteDate, dateFrom, dateTo)) return null;
                  const sFts = ftsMap.get(id);
                  const wkInfo = wkMap.get(id);
                  const relScore =
                    wkInfo && sFts !== undefined
                      ? 0.72 * wkInfo.score + 0.28 * sFts
                      : wkInfo
                      ? wkInfo.score
                      : sFts ?? 0.4;
                  const isPinned = Boolean(n.is_pinned);
                  const authority = isPinned ? 0.92 : 0.86;
                  const wIntent = intentHint === 'personal_note' ? 1.15 : 1.0;
                  const finalScore =
                    0.7 * Math.min(1.25, relScore * (isPinned ? 1.15 : 1.0) * wIntent) +
                    0.22 * authority +
                    0.08 * recencyFactor(String(n.updated_at || ''), 90);
                  return { n, finalScore, authority, wkInfo };
                })
                .filter((x): x is NonNullable<typeof x> => Boolean(x))
                .sort((a, b) => b.finalScore - a.finalScore);

              for (const { n, finalScore, authority, wkInfo } of noteScored.slice(0, limit)) {
                items.push({
                  layer: 'notes',
                  layer_label: LAYER_LABELS.notes,
                  id: String(n.id),
                  title: String(n.title || '未命名笔记'),
                  snippet: (wkInfo?.excerpt || String(n.content || '')).slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  open_url: buildOpenUrl(`/notes?noteId=${encodeURIComponent(String(n.id))}`, origin),
                  citation: {
                    cite_key: `[L2-${items.length + 1}]`,
                    source_layer: 'notes',
                    origin_title: String(n.title || ''),
                    engine: wkInfo ? 'weknora_hybrid' : 'sqlite_fts5',
                  },
                  meta: {
                    is_daily: Boolean(n.is_daily),
                    daily_date: n.daily_date ?? null,
                    word_count: Number(n.word_count || 0),
                  },
                  updated_at: String(n.updated_at || ''),
                });
              }
            }
          } else {
            const recentNotes = await listNotes({ limit: dateFrom || dateTo ? 80 : Math.min(limit, 8) });
            for (const n of recentNotes) {
              if (!inDateRange(n.daily_date || n.updated_at, dateFrom, dateTo)) continue;
              items.push({
                layer: 'notes',
                layer_label: LAYER_LABELS.notes,
                id: n.id,
                title: n.title,
                snippet: (n.content || '').slice(0, maxSnippetLen),
                score: 0.48,
                authority: n.is_pinned ? 0.92 : 0.86,
                open_url: buildOpenUrl(`/notes?noteId=${encodeURIComponent(n.id)}`, origin),
                citation: {
                  cite_key: `[L2-${items.length + 1}]`,
                  source_layer: 'notes',
                  origin_title: n.title,
                  engine: 'hot_sqlite',
                },
                meta: { tags: n.tags, is_daily: n.is_daily, word_count: n.word_count },
                updated_at: n.updated_at,
              });
              if (items.filter((i) => i.layer === 'notes').length >= limit) break;
            }
          }
        } else if (layer === 'kb') {
          let kbAdded = 0;
          if (query && semanticEnabled) {
            const kbRace = await raceTimeout(
              (async () => {
                const allKbs = await listEnrichedKnowledgeBases().catch(() => []);
                const visibleIds = allKbs
                  .filter((kb) => kb.mcp_access !== 'private')
                  .map((kb) => kb.id);

                const [docHits, wikiPages] = await Promise.all([
                  visibleIds.length > 0
                    ? searchKnowledgeBases({
                        query,
                        kbIds: visibleIds,
                        matchCount: Math.min(limit, 8),
                      }).catch(() => [])
                    : Promise.resolve([]),
                  params.includeWiki !== false && sysWikiKbId
                    ? wkSearchWikiPages(sysWikiKbId, query, 4).catch(() => [])
                    : Promise.resolve([]),
                ]);
                return { docHits, wikiPages };
              })(),
              semanticTimeoutMs
            );

            if (kbRace.timedOut) {
              if (!degradedReason) degradedReason = 'semantic_engine_warming';
            } else {
              const hits = kbRace.value?.docHits ?? [];
              const wikiPages = kbRace.value?.wikiPages ?? [];

              if (hits.length > 0 || wikiPages.length > 0) usedWeKnora = true;
              const perDocCount = new Map<string, number>();

              for (const h of hits) {
                const prevCount = perDocCount.get(h.knowledge_id) ?? 0;
                if (prevCount >= 2) continue;
                perDocCount.set(h.knowledge_id, prevCount + 1);

                const baseRel = Math.min(1, Math.max(0.2, h.score ?? 0.55));
                const wIntent = intentHint === 'external_doc' ? 1.15 : 1.0;
                const authority = 0.92;
                const finalScore =
                  0.7 * Math.min(1.25, baseRel * wIntent) + 0.22 * authority + 0.08 * 0.6;

                items.push({
                  layer: 'kb',
                  layer_label: LAYER_LABELS.kb,
                  id: `${h.knowledge_id}:${h.chunk_index ?? 0}`,
                  title: `${h.knowledge_title || '知识库文档'}${h.knowledge_base_name ? ` · ${h.knowledge_base_name}` : ''}`,
                  snippet: String(h.content || '').slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  open_url: buildOpenUrl(
                    `/knowledge?kbId=${encodeURIComponent(h.knowledge_base_id || '')}&docId=${encodeURIComponent(h.knowledge_id)}`,
                    origin
                  ),
                  citation: {
                    cite_key: `[L3-${items.length + 1}]`,
                    source_layer: 'kb',
                    origin_title: h.knowledge_title || undefined,
                    kb_id: h.knowledge_base_id,
                    kb_name: h.knowledge_base_name,
                    chunk_index: h.chunk_index ?? 0,
                    engine: 'weknora_hybrid',
                  },
                  meta: {
                    knowledge_id: h.knowledge_id,
                    kb_id: h.knowledge_base_id,
                    kb_name: h.knowledge_base_name,
                    chunk_index: h.chunk_index,
                  },
                });
                kbAdded++;
              }

              for (const wp of wikiPages) {
                const authority = 0.9;
                const finalScore = 0.7 * 0.76 + 0.22 * authority + 0.08 * 0.7;
                items.push({
                  layer: 'kb',
                  layer_label: '个人百科',
                  id: `wiki:${sysWikiKbId}:${wp.slug}`,
                  title: `【个人百科】${wp.title}`,
                  snippet: String(wp.summary || wp.content || '').slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  open_url: buildOpenUrl(
                    `/context/memory?view=wiki&slug=${encodeURIComponent(wp.slug)}`,
                    origin
                  ),
                  citation: {
                    cite_key: `[WIKI-${items.length + 1}]`,
                    source_layer: 'kb',
                    origin_title: wp.title,
                    kb_id: sysWikiKbId,
                    kb_name: '个人百科',
                    wiki_slug: wp.slug,
                    engine: 'weknora_hybrid',
                  },
                  meta: { wiki_slug: wp.slug, version: wp.version },
                });
                kbAdded++;
              }
            }
          }

          // 无向量模型或引擎未返回时，兜底查本地 SQLite kb_document_meta（按文档标题/文件名定位文档与直达链接）
          if (kbAdded === 0) {
            const db = await getDb();
            const qTokens = query
              .split(/\s+/)
              .map((t) => t.trim())
              .filter((t) => t.length >= 1)
              .slice(0, 4);
            const whereParts: string[] = [
              `COALESCE(p.mcp_access, 'read') <> 'private'`,
              `COALESCE(p.is_hidden_in_ui, 0) = 0`,
              `m.title <> ''`,
            ];
            const sqlParams: unknown[] = [];
            if (qTokens.length > 0) {
              const orParts = qTokens.map(() => `(m.title LIKE ? OR m.file_type LIKE ?)`);
              whereParts.push(`(${orParts.join(' OR ')})`);
              for (const tok of qTokens) {
                sqlParams.push(`%${tok}%`, `%${tok}%`);
              }
            }
            if (dateFrom) {
              whereParts.push(`substr(m.updated_at, 1, 10) >= ?`);
              sqlParams.push(dateFrom);
            }
            if (dateTo) {
              whereParts.push(`substr(m.updated_at, 1, 10) <= ?`);
              sqlParams.push(dateTo);
            }
            const metaRows = (await db.all(
              `SELECT m.knowledge_id, m.kb_id, m.title, m.file_type, m.updated_at
               FROM kb_document_meta m
               LEFT JOIN kb_permissions p ON p.kb_id = m.kb_id
               WHERE ${whereParts.join(' AND ')}
               ORDER BY m.updated_at DESC
               LIMIT ?`,
              [...sqlParams, Math.min(limit, 8)]
            )) as Array<{
              knowledge_id: string;
              kb_id: string;
              title: string;
              file_type: string;
              updated_at: string;
            }>;

            for (const doc of metaRows) {
              usedFts5 = true;
              items.push({
                layer: 'kb',
                layer_label: LAYER_LABELS.kb,
                id: `${doc.knowledge_id}:0`,
                title: doc.title,
                snippet: `知识库文档${doc.file_type ? ` (${doc.file_type})` : ''} · 更新于 ${normalizeDatePrefix(doc.updated_at)}（调用 read_item 可读取文档正文）`,
                score: query ? 0.68 : 0.45,
                authority: 0.88,
                open_url: buildOpenUrl(
                  `/knowledge?kbId=${encodeURIComponent(doc.kb_id)}&docId=${encodeURIComponent(doc.knowledge_id)}`,
                  origin
                ),
                citation: {
                  cite_key: `[L3-${items.length + 1}]`,
                  source_layer: 'kb',
                  origin_title: doc.title,
                  kb_id: doc.kb_id,
                  chunk_index: 0,
                  engine: 'hot_sqlite',
                },
                meta: {
                  knowledge_id: doc.knowledge_id,
                  kb_id: doc.kb_id,
                  file_type: doc.file_type,
                },
                updated_at: doc.updated_at,
              });
            }
          }
        } else if (layer === 'tasks') {
          if (dateFrom || dateTo) {
            // 精准按日期范围查询全部历史待办（含已完成 + 未完成）
            const db = await getDb();
            const where: string[] = [];
            const sqlParams: unknown[] = [];
            if (dateFrom) {
              where.push('date >= ?');
              sqlParams.push(dateFrom);
            }
            if (dateTo) {
              where.push('date <= ?');
              sqlParams.push(dateTo);
            }
            const rows = (await db.all(
              `SELECT id FROM tasks WHERE ${where.join(' AND ')} ORDER BY date DESC, is_pinned DESC, completed ASC LIMIT 60`,
              sqlParams
            )) as Array<{ id: string }>;

            const qLower = query.toLowerCase();
            let added = 0;
            for (const r of rows) {
              const t = await getTask(r.id);
              if (!t) continue;
              const subtasksText =
                t.subtasks.length > 0
                  ? `子任务：${t.subtasks.map((s) => `${s.completed ? '[x]' : '[ ]'} ${s.text}`).join('；')}`
                  : '';
              const hay = `${t.text} ${t.tag_text || ''} ${subtasksText}`.toLowerCase();
              if (qLower && !hay.includes(qLower)) continue;
              usedFts5 = true;
              items.push({
                layer: 'tasks',
                layer_label: LAYER_LABELS.tasks,
                id: t.id,
                title: `${t.completed ? '[已完成] ' : ''}${t.text}`,
                snippet: [
                  `日期：${t.date}`,
                  t.tag_text ? `标签：#${t.tag_text}` : '',
                  subtasksText,
                ]
                  .filter(Boolean)
                  .join(' · ')
                  .slice(0, maxSnippetLen),
                score: t.completed ? 0.78 : 0.88,
                authority: t.is_pinned ? 0.85 : 0.76,
                open_url: buildOpenUrl(`/?date=${encodeURIComponent(t.date)}`, origin),
                citation: {
                  cite_key: `[L1-${items.length + 1}]`,
                  source_layer: 'tasks',
                  engine: 'hot_sqlite',
                },
                meta: {
                  date: t.date,
                  completed: t.completed,
                  is_pinned: t.is_pinned,
                  tag: t.tag_text,
                },
                updated_at: t.created_at,
              });
              added++;
              if (added >= limit) break;
            }
          } else if (query) {
            const ftsHits = await searchFtsLayer('tasks', query, { limit: Math.max(15, limit) });
            if (ftsHits.length > 0) {
              usedFts5 = true;
              for (const h of ftsHits.slice(0, limit)) {
                const t = await getTask(h.entity_id);
                if (!t) continue;
                const authority = t.completed ? 0.5 : t.is_pinned ? 0.85 : 0.74;
                const wIntent = intentHint === 'working_state' ? 1.2 : 1.0;
                const finalScore =
                  0.7 * Math.min(1.2, h.score * (t.completed ? 0.75 : 1.1) * wIntent) +
                  0.22 * authority +
                  0.08 * recencyFactor(t.created_at, 14);
                const subtasksText =
                  t.subtasks.length > 0
                    ? `子任务：${t.subtasks.map((s) => `${s.completed ? '[x]' : '[ ]'} ${s.text}`).join('；')}`
                    : '';
                items.push({
                  layer: 'tasks',
                  layer_label: LAYER_LABELS.tasks,
                  id: t.id,
                  title: `${t.completed ? '[已完成] ' : ''}${t.text}`,
                  snippet: [
                    `日期：${t.date}`,
                    t.tag_text ? `标签：#${t.tag_text}` : '',
                    subtasksText,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                    .slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  open_url: buildOpenUrl(`/?date=${encodeURIComponent(t.date)}`, origin),
                  citation: {
                    cite_key: `[L1-${items.length + 1}]`,
                    source_layer: 'tasks',
                    engine: 'sqlite_fts5',
                  },
                  meta: {
                    date: t.date,
                    completed: t.completed,
                    is_pinned: t.is_pinned,
                    tag: t.tag_text,
                  },
                  updated_at: t.created_at,
                });
              }
            }
          } else {
            const activeTasks = await listTasks({ completed: false, limit: Math.min(limit, 10) });
            for (const t of activeTasks) {
              items.push({
                layer: 'tasks',
                layer_label: LAYER_LABELS.tasks,
                id: t.id,
                title: t.text,
                snippet: `日期：${t.date}${t.tag_text ? ` · #${t.tag_text}` : ''}`,
                score: t.is_pinned ? 0.72 : 0.55,
                authority: t.is_pinned ? 0.85 : 0.74,
                open_url: buildOpenUrl(`/?date=${encodeURIComponent(t.date)}`, origin),
                citation: {
                  cite_key: `[L1-${items.length + 1}]`,
                  source_layer: 'tasks',
                  engine: 'hot_sqlite',
                },
                meta: { date: t.date, completed: t.completed, is_pinned: t.is_pinned },
                updated_at: t.created_at,
              });
            }
          }
        } else if (layer === 'sessions') {
          if (query) {
            const ftsPromise = searchFtsLayer('sessions', query, {
              limit: Math.min(limit, 12),
            });
            const wkPromise =
              semanticEnabled && sysSessionsKbId
                ? raceTimeout(
                    wkHybridSearch(sysSessionsKbId, {
                      queryText: query,
                      matchCount: Math.min(limit, 10),
                    }),
                    semanticTimeoutMs
                  )
                : Promise.resolve({ timedOut: false, value: undefined });

            const [ftsHits, wkRace] = await Promise.all([ftsPromise, wkPromise]);
            if (wkRace.timedOut && !degradedReason) {
              degradedReason = 'semantic_engine_warming';
            }

            const ftsMap = new Map<string, number>();
            if (ftsHits.length > 0) {
              usedFts5 = true;
              for (const h of ftsHits) ftsMap.set(h.entity_id, h.score);
            }

            const wkMap = new Map<string, number>();
            const wkResults = Array.isArray(wkRace.value) ? wkRace.value : [];
            if (wkResults.length > 0) {
              usedWeKnora = true;
              const knToSess = await mapWeKnoraKnowledgeToEntities(
                'session_summary',
                wkResults.map((r) => r.knowledge_id)
              );
              for (const r of wkResults) {
                const sid = knToSess.get(r.knowledge_id);
                if (!sid) continue;
                const sc = Math.min(1, Math.max(0.1, Number(r.score ?? 0.55)));
                wkMap.set(sid, Math.max(wkMap.get(sid) ?? 0, sc));
              }
            }

            const db = await getDb();
            const likeFallbackIds: string[] = [];
            if (ftsMap.size + wkMap.size < 4) {
              const likeRows = (await db.all(
                `SELECT id FROM agent_sessions
                 WHERE (title LIKE ? OR summary_text LIKE ? OR project_name LIKE ? OR agent_type LIKE ?)
                 ORDER BY session_updated_at DESC LIMIT 12`,
                [`%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`]
              )) as Array<{ id: string }>;
              for (const r of likeRows) likeFallbackIds.push(r.id);
            }

            const allIds = Array.from(new Set([...ftsMap.keys(), ...wkMap.keys(), ...likeFallbackIds]));
            if (allIds.length > 0) {
              const placeholders = allIds.map(() => '?').join(', ');
              const rows = (await db.all(
                `SELECT id, agent_type, project_key, project_name, project_cwd, title, summary_text,
                        message_count, status, session_updated_at
                 FROM agent_sessions WHERE id IN (${placeholders})`,
                allIds
              )) as Array<Record<string, unknown>>;
              const rowMap = new Map(rows.map((r) => [String(r.id), r]));

              let sessAdded = 0;
              for (const id of allIds) {
                const s = rowMap.get(id);
                if (!s) continue;
                if (agentType && String(s.agent_type) !== agentType) continue;
                if (!inDateRange(String(s.session_updated_at || ''), dateFrom, dateTo)) continue;

                const sFts = ftsMap.get(id);
                const sWk = wkMap.get(id);
                const relScore =
                  sWk !== undefined && sFts !== undefined
                    ? 0.72 * sWk + 0.28 * sFts
                    : sWk !== undefined
                    ? sWk
                    : sFts ?? 0.45;
                const pKey = String(s.project_key || '');
                const wProj =
                  matchedProject && pKey === matchedProject.project_key
                    ? 1.25
                    : matchedProject && pKey !== ''
                    ? 0.7
                    : 1.0;
                const wIntent = intentHint === 'session_trace' ? 1.25 : 1.0;
                const authority = 0.62;
                const finalScore =
                  0.7 * Math.min(1.15, relScore * wProj * wIntent) +
                  0.22 * authority +
                  0.08 * recencyFactor(String(s.session_updated_at || ''), 45);
                const summary = String(s.summary_text || '');
                items.push({
                  layer: 'sessions',
                  layer_label: LAYER_LABELS.sessions,
                  id: String(s.id),
                  title: `[${String(s.agent_type)}] ${String(s.title || '')}`,
                  snippet: (
                    summary ||
                    `时间：${normalizeDatePrefix(String(s.session_updated_at || ''))} · 项目：${String(s.project_name || '通用')} · 共 ${Number(s.message_count || 0)} 轮对话`
                  ).slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  project_key: pKey,
                  project_name: String(s.project_name || '通用'),
                  open_url: buildOpenUrl(
                    `/context/sources?source=sessions&sessionId=${encodeURIComponent(String(s.id))}`,
                    origin
                  ),
                  citation: {
                    cite_key: `[L4-${items.length + 1}]`,
                    source_layer: 'sessions',
                    origin_title: String(s.title || ''),
                    engine: sWk !== undefined ? 'weknora_hybrid' : 'sqlite_fts5',
                  },
                  meta: {
                    agent_type: String(s.agent_type || ''),
                    message_count: Number(s.message_count || 0),
                    session_updated_at: String(s.session_updated_at || ''),
                  },
                  updated_at: String(s.session_updated_at || ''),
                });
                sessAdded++;
                if (sessAdded >= Math.min(limit, 8)) break;
              }
            }
          } else {
            const sessions = await listAgentSessions({
              agentType,
              limit: dateFrom || dateTo ? 80 : Math.min(limit, 8),
            });
            let sessAdded = 0;
            for (const s of sessions) {
              if (!inDateRange(s.session_updated_at, dateFrom, dateTo)) continue;
              items.push({
                layer: 'sessions',
                layer_label: LAYER_LABELS.sessions,
                id: s.id,
                title: `[${s.agent_type}] ${s.title}`,
                snippet: (
                  s.summary_text ||
                  `时间：${normalizeDatePrefix(s.session_updated_at)} · 项目：${s.project_name || '通用'} · 共 ${s.message_count} 轮对话`
                ).slice(0, maxSnippetLen),
                score: dateFrom || dateTo || agentType ? 0.72 : 0.42,
                authority: 0.62,
                project_key: s.project_key,
                project_name: s.project_name || '通用',
                open_url: buildOpenUrl(
                  `/context/sources?source=sessions&sessionId=${encodeURIComponent(s.id)}`,
                  origin
                ),
                citation: {
                  cite_key: `[L4-${items.length + 1}]`,
                  source_layer: 'sessions',
                  origin_title: s.title,
                  engine: 'hot_sqlite',
                },
                meta: {
                  agent_type: s.agent_type,
                  message_count: s.message_count,
                  session_updated_at: s.session_updated_at,
                },
                updated_at: s.session_updated_at,
              });
              sessAdded++;
              if (sessAdded >= Math.min(limit, 10)) break;
            }
          }
        }
      } catch (err) {
        console.warn(`[brain/recall] 层级 ${layer} 召回异常:`, err);
      }
    })
  );

  // 异步记录命中强化
  if (touchedMemoryIds.length > 0) {
    void touchMemoriesOnRecall(touchedMemoryIds.slice(0, 12));
  }

  // 同源冗余折叠：若 L5 记忆来源于某篇同样命中的 L2 笔记，保留高分方并把另一方挂入 related_items
  items.sort((a, b) => b.score - a.score);
  const deduped: RecallResultItem[] = [];
  const seenNoteIds = new Map<string, RecallResultItem>();

  for (const item of items) {
    if (item.layer === 'notes') {
      const existing = seenNoteIds.get(item.id);
      if (existing) {
        existing.citation = {
          ...(existing.citation ?? {
            cite_key: `[${existing.layer.toUpperCase()}]`,
            source_layer: existing.layer,
            engine: 'sqlite_fts5',
          }),
          related_items: [
            ...(existing.citation?.related_items ?? []),
            { layer: 'notes', id: item.id, title: item.title },
          ],
        };
        continue;
      }
      seenNoteIds.set(item.id, item);
      deduped.push(item);
      continue;
    }

    if (
      item.layer === 'brain' &&
      item.citation?.origin_layer === 'notes' &&
      item.citation?.origin_ref_id
    ) {
      const refId = item.citation.origin_ref_id;
      const existing = seenNoteIds.get(refId);
      if (existing) {
        existing.citation = {
          ...(existing.citation ?? {
            cite_key: `[L2]`,
            source_layer: 'notes',
            engine: 'sqlite_fts5',
          }),
          related_items: [
            ...(existing.citation?.related_items ?? []),
            { layer: 'brain', id: item.id, title: item.title },
          ],
        };
        continue;
      }
      seenNoteIds.set(refId, item);
    }

    deduped.push(item);
  }

  const finalItems = deduped.slice(0, limit);
  const engineTier: RecallEngineTier =
    usedWeKnora && usedFts5 ? 'mixed' : usedWeKnora ? 'weknora_hybrid' : 'sqlite_fts5';

  return {
    query,
    routed_mode: routedMode,
    intent_hint: intentHint,
    engine_tier: engineTier,
    degraded_reason: degradedReason,
    searched_layers: allowedLayers,
    matched_project: matchedProject,
    pro_active: proActive,
    upgrade_hint: upgradeHint,
    total: finalItems.length,
    items: finalItems,
  };
}

/** 穿透直达任意一层读取完整原文详情（会话出站强制脱敏 + 完整分页，附带本机直达链接 open_url） */
export async function readContextItem(params: {
  layer: BrainLayer;
  id: string;
  page?: number;
  origin?: string;
}): Promise<Record<string, unknown>> {
  const license = await getLicenseStatus();
  if (!license.active && params.layer !== 'tasks') {
    throw new Error('读取笔记、知识库、会话与长期记忆详情需要激活 NewMind Pro 专业版授权');
  }

  if (params.layer === 'brain') {
    const mem = await getBrainMemory(params.id);
    if (!mem) throw new Error('未找到对应的长期记忆');
    let provenanceOpenUrl: string | undefined;
    if (mem.source_ref_id) {
      if (mem.source_layer === 'notes') {
        provenanceOpenUrl = buildOpenUrl(
          `/notes?noteId=${encodeURIComponent(mem.source_ref_id)}`,
          params.origin
        );
      } else if (mem.source_layer === 'sessions') {
        provenanceOpenUrl = buildOpenUrl(
          `/context/sources?source=sessions&sessionId=${encodeURIComponent(mem.source_ref_id)}`,
          params.origin
        );
      } else if (mem.source_layer === 'kb') {
        provenanceOpenUrl = buildOpenUrl(
          `/knowledge?docId=${encodeURIComponent(mem.source_ref_id)}`,
          params.origin
        );
      }
    }
    return {
      layer: 'brain',
      open_url: buildOpenUrl(`/context/memory?memoryId=${encodeURIComponent(mem.id)}`, params.origin),
      item: mem,
      provenance:
        mem.source_ref_id && mem.source_layer !== 'manual'
          ? {
              source_layer: mem.source_layer,
              source_ref_id: mem.source_ref_id,
              source_title: mem.source_title,
              open_url: provenanceOpenUrl,
              hint: `可调用 read_item(layer="${mem.source_layer}", id="${mem.source_ref_id}") 读取完整原文`,
            }
          : null,
    };
  }

  if (params.layer === 'notes') {
    const note = await getNote(params.id);
    if (!note) throw new Error('未找到对应的笔记');
    return {
      layer: 'notes',
      open_url: buildOpenUrl(`/notes?noteId=${encodeURIComponent(note.id)}`, params.origin),
      item: note,
    };
  }

  if (params.layer === 'kb') {
    if (params.id.startsWith('wiki:')) {
      const rest = params.id.slice('wiki:'.length);
      const sepIdx = rest.indexOf(':');
      if (sepIdx > 0) {
        const kbId = rest.slice(0, sepIdx);
        const slug = rest.slice(sepIdx + 1);
        const wikiPage = await wkGetWikiPage(kbId, slug);
        return {
          layer: 'kb',
          kind: 'wiki',
          open_url: buildOpenUrl(
            `/context/memory?view=wiki&slug=${encodeURIComponent(slug)}`,
            params.origin
          ),
          item: wikiPage,
        };
      }
    }
    const [knowledgeId, chunkStr] = params.id.split(':');
    const chunkIndex = Number(chunkStr || 0);
    const page = params.page && params.page > 0 ? params.page : Math.max(1, Math.floor(chunkIndex / 8) + 1);
    const win = await readDocumentWindow({ knowledgeId, page, pageSize: 8 });
    const kbId = win.document?.knowledge_base_id || '';
    return {
      layer: 'kb',
      open_url: buildOpenUrl(
        `/knowledge?kbId=${encodeURIComponent(kbId)}&docId=${encodeURIComponent(knowledgeId)}`,
        params.origin
      ),
      item: win,
    };
  }

  if (params.layer === 'tasks') {
    const task = await getTask(params.id);
    if (!task) throw new Error('未找到对应的待办任务');
    return {
      layer: 'tasks',
      open_url: buildOpenUrl(`/?date=${encodeURIComponent(task.date)}`, params.origin),
      item: task,
    };
  }

  if (params.layer === 'sessions') {
    const preview = await readSessionTranscriptForPreview(
      params.id,
      params.page && params.page >= 1 ? { page: params.page, pageSize: 30 } : { limit: 40 }
    );
    return {
      layer: 'sessions',
      open_url: buildOpenUrl(
        `/context/sources?source=sessions&sessionId=${encodeURIComponent(params.id)}`,
        params.origin
      ),
      session: {
        id: preview.session.id,
        agent_type: preview.session.agent_type,
        title: preview.session.title,
        project_name: preview.session.project_name || '通用',
        project_cwd: preview.session.project_cwd,
        session_updated_at: preview.session.session_updated_at,
        message_count: preview.session.message_count,
      },
      turns: preview.turns.map((t) => ({
        index: t.index,
        role: t.role,
        text: t.text,
        timestamp: t.timestamp,
      })),
      total_turns: preview.totalTurns,
      page: preview.page,
      total_pages: preview.totalPages,
      has_more: preview.hasMore,
    };
  }

  throw new Error(`不支持的层级：${params.layer}`);
}

/** 一键获取 L1 实时工作态（今日及近期未完成待办 + 最近剪切板 + 可选置顶红线规则） */
export async function getWorkingState(options?: { project?: string }): Promise<{
  today: string;
  active_tasks: Array<{
    id: string;
    text: string;
    date: string;
    is_pinned: boolean;
    tag: string | null;
    subtasks: string[];
  }>;
  recent_clipboard: Array<{ id: string; content: string; created_at: string }>;
  pinned_rules: Array<{ id: string; kind: string; text: string; project_name: string }>;
}> {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const [tasks, clipboard, license] = await Promise.all([
    listTasks({ completed: false, limit: 30 }),
    searchClipboard({ limit: 8 }).catch(() => []),
    getLicenseStatus(),
  ]);

  let pinnedRules: Array<{ id: string; kind: string; text: string; project_name: string }> = [];
  if (license.active) {
    const [matchedProject, allActive] = await Promise.all([
      resolveMatchedProject(options?.project),
      listBrainMemories({ status: 'active', limit: 60 }),
    ]);
    pinnedRules = allActive
      .filter(
        (m) =>
          (m.is_pinned || m.kind === 'rule') &&
          (m.project_key === '' ||
            (matchedProject && m.project_key === matchedProject.project_key))
      )
      .slice(0, 5)
      .map((m) => ({
        id: m.id,
        kind: m.kind,
        text: m.text,
        project_name: m.project_name || '通用',
      }));
  }

  return {
    today,
    active_tasks: tasks.map((t) => ({
      id: t.id,
      text: t.text,
      date: t.date,
      is_pinned: t.is_pinned,
      tag: t.tag_text ?? null,
      subtasks: t.subtasks.filter((s) => !s.completed).map((s) => s.text),
    })),
    recent_clipboard: clipboard.map((c) => ({
      id: c.id,
      content: redactHardSecrets(c.content.slice(0, 300)).text,
      created_at: c.created_at,
    })),
    pinned_rules: pinnedRules,
  };
}
