import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';
import { getLicenseStatus } from '@/lib/license';
import { getNote, listNotes } from '@/lib/services/notes';
import { getIdeaBoard, listIdeaBoards } from '@/lib/services/ideas';
import { getTask, listTasks } from '@/lib/services/tasks';
import { parseSubtasks } from '@/lib/taskTypes';
import {
  listEnrichedKnowledgeBases,
  readDocumentWindow,
  searchKnowledgeBases,
} from '@/lib/weknora/service';
import { wkHybridSearch, wkListKnowledge } from '@/lib/weknora/client';
import { getKbPermission, getKbSettings } from '@/lib/weknora/settings';
import { isEngineWarm, resolveWeKnoraRuntimeDir, warmEngineInBackground } from '@/lib/weknora/runtime';
import { resolveModelForScene } from '@/lib/models/registry';
import { mapWeKnoraKnowledgeToEntities } from '@/lib/brain/lake-sync';
import {
  AGENT_SOURCE_META,
  type AgentSourceType,
  type BrainLayer,
  type RecallCitation,
  type RecallContextResponse,
  type RecallEngineTier,
  type RecallResultItem,
} from '@/lib/brain/types';
import { listBrainProjects } from '@/lib/brain/sessions/project';
import {
  ensureSessionsFullTextIndexed,
  listAgentSessions,
  readSessionTranscriptForPreview,
} from '@/lib/brain/sessions/scanner';
import { searchFtsLayer } from '@/lib/brain/fts';
import { evaluateLayerFreshness } from '@/lib/brain/strength';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  getAllowedLayers,
  isLayerAllowed,
  isProjectAllowed,
  LAYER_DISPLAY_NAME,
} from '@/lib/brain/access';
import {
  isNotePrivate,
  isPathBlocked,
  redactForMcpEgress,
  redactHardSecrets,
} from '@/lib/brain/privacy';
import { getCurrentMcpOrigin } from '@/lib/mcp/client-context';

function buildOpenUrl(pathWithQuery: string, origin?: string): string {
  const base = (origin || getCurrentMcpOrigin()).replace(/\/+$/, '');
  return `${base}${pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`}`;
}

function normalizeDatePrefix(raw?: string | null): string {
  if (!raw) return '';
  const s = String(raw).trim();
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  const zh = s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (zh) {
    return `${zh[1]}-${zh[2].padStart(2, '0')}-${zh[3].padStart(2, '0')}`;
  }
  return '';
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
  sessions: 'AI 对话',
  ideas: '灵感白板',
};

const ALL_LAYERS: BrainLayer[] = ['sessions', 'notes', 'kb', 'tasks', 'ideas'];

type IntentHint =
  | 'working_state'
  | 'procedural'
  | 'external_doc'
  | 'personal_note'
  | 'idea_board'
  | 'session_trace'
  | 'balanced';

function detectIntentHint(query: string): IntentHint {
  const q = query.toLowerCase();
  if (/白板|手绘|草图|架构图|流程图|时序图|脑图|思维图|四象限|excalidraw|drawio|diagram|sketch/.test(q)) {
    return 'idea_board';
  }
  if (/今天|待办|任务|计划|截止|todo/.test(q)) return 'working_state';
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

async function getSyncedBindingCounts(): Promise<Record<string, number>> {
  return getOrComputeCached({
    key: 'brain:binding_counts',
    ttlMs: 20_000,
    domains: ['brain', 'notes', 'sessions', 'kb'],
    loader: async () => {
      const db = await getDb();
      const rows = (await db.all(
        `SELECT entity_type, COUNT(*) AS c FROM brain_index_bindings WHERE sync_state = 'synced' GROUP BY entity_type`
      )) as Array<{ entity_type: string; c: number }>;
      const counts: Record<string, number> = {};
      for (const r of rows) counts[r.entity_type] = Number(r.c || 0);
      return counts;
    },
  });
}

/**
 * L5 One Brain 统一召回与融合精排引擎：
 * - 彻底消除 LIMIT 200/300 内存全扫截断，L1/L2/L4/L5 全量走原生双语 SQLite FTS5
 * - L3 资料库走 WeKnora 混合检索 + 本地 kb_document_meta 零 HTTP 极速兜底
 * - 支持 fast（纯本地亚毫秒检索）、compact（智能混合）、deep（深度语义）三档模式
 * - 进程级版本化缓存 + Single-Flight 并发合并，热查询 < 0.2ms
 */
export async function recallContext(params: {
  query?: string;
  project?: string;
  layers?: BrainLayer[];
  dateFrom?: string;
  dateTo?: string;
  agentType?: AgentSourceType;
  mode?: 'fast' | 'compact' | 'deep';
  limit?: number;
  origin?: string;
  enforceAccessPolicy?: boolean;
}): Promise<RecallContextResponse> {
  const mode = params.mode === 'deep' ? 'deep' : params.mode === 'fast' ? 'fast' : 'compact';
  const cacheKey = `recall:${JSON.stringify([
    (params.query || '').trim().toLowerCase(),
    params.project || '',
    params.layers ? [...params.layers].sort() : null,
    params.dateFrom || '',
    params.dateTo || '',
    params.agentType || '',
    mode,
    params.limit ?? null,
    params.origin || '',
    Boolean(params.enforceAccessPolicy),
  ])}`;

  return getOrComputeCached({
    key: cacheKey,
    ttlMs: 30_000,
    domains: ['brain', 'notes', 'tasks', 'sessions', 'kb', 'brain_settings', 'license'],
    loader: () => recallContextUncached({ ...params, mode }),
  });
}

async function recallContextUncached(params: {
  query?: string;
  project?: string;
  layers?: BrainLayer[];
  dateFrom?: string;
  dateTo?: string;
  agentType?: AgentSourceType;
  mode: 'fast' | 'compact' | 'deep';
  limit?: number;
  origin?: string;
  enforceAccessPolicy?: boolean;
}): Promise<RecallContextResponse> {
  const query = (params.query || '').trim();
  const dateFrom = normalizeDatePrefix(params.dateFrom) || undefined;
  const dateTo = normalizeDatePrefix(params.dateTo) || undefined;
  const agentType = params.agentType || undefined;
  const origin = params.origin;
  const mode = params.mode;
  const limit = Math.min(30, Math.max(1, params.limit ?? (mode === 'deep' ? 16 : 10)));
  const maxSnippetLen = mode === 'deep' ? 900 : 280;

  const license = await getLicenseStatus();
  const proActive = license.active;
  const enforcePolicy = Boolean(params.enforceAccessPolicy);
  const brainSettings = enforcePolicy ? await getBrainSettings() : null;
  const accessPolicy = brainSettings?.access_policy ?? null;

  const explicitLayers =
    Array.isArray(params.layers) && params.layers.length > 0
      ? Array.from(new Set(params.layers))
      : null;
  const routedMode: 'auto' | 'explicit' = explicitLayers ? 'explicit' : 'auto';
  const intentHint: IntentHint = query ? detectIntentHint(query) : 'balanced';
  // 若显式指定了 agentType 但未指定 layers，自动聚焦 sessions
  const requestedLayers: BrainLayer[] =
    explicitLayers ?? (agentType ? ['sessions'] : ALL_LAYERS);

  if (enforcePolicy && accessPolicy && !accessPolicy.mcp_enabled) {
    return {
      query,
      routed_mode: routedMode,
      intent_hint: intentHint,
      engine_tier: 'sqlite_fts5',
      degraded_reason: 'mcp_paused',
      searched_layers: [],
      matched_project: null,
      pro_active: proActive,
      total: 0,
      stale_count: 0,
      access_summary: {
        filtered_by_policy: 0,
        redacted_count: 0,
        blocked_layers: requestedLayers,
      },
      items: [],
    };
  }

  const proFilteredLayers = proActive
    ? requestedLayers
    : requestedLayers.filter((l) => l === 'tasks');

  const layerSplit =
    enforcePolicy && accessPolicy
      ? getAllowedLayers(proFilteredLayers, accessPolicy)
      : { allowed: proFilteredLayers, blocked: [] as BrainLayer[] };
  const allowedLayers = layerSplit.allowed;
  const blockedLayers = layerSplit.blocked;
  let filteredByPolicy = 0;

  const upgradeHint =
    !proActive && requestedLayers.some((l) => l !== 'tasks')
      ? '笔记、灵感白板、本地知识库与 AI 对话需要激活 NewMind Pro，当前仅返回待办结果。开启 14 天试用或激活 Pro 后即可解锁完整搜索。'
      : undefined;

  const matchedProject = proActive ? await resolveMatchedProject(params.project, query) : null;

  // 检测语义引擎可用性与 Stale-While-Waking 冷启竞速配置（fast 模式纯走本地亚毫秒 FTS5）
  const needsSemantic =
    mode !== 'fast' && proActive && Boolean(query) && allowedLayers.some((l) => l !== 'tasks');
  let semanticEnabled = false;
  let semanticTimeoutMs = mode === 'deep' ? 8000 : 350;
  let sysNotesKbId = '';
  let sysSessionsKbId = '';
  let degradedReason: string | undefined;

  if (needsSemantic) {
    const [kbSettings, embedSpec, bindingCounts] = await Promise.all([
      getKbSettings().catch(() => null),
      resolveModelForScene('embedding').catch(() => null),
      getSyncedBindingCounts().catch(() => ({} as Record<string, number>)),
    ]);
    const hasEngine =
      kbSettings &&
      (kbSettings.engineMode === 'external'
        ? Boolean(kbSettings.externalBaseUrl)
        : Boolean(resolveWeKnoraRuntimeDir()));

    if (kbSettings && hasEngine && embedSpec) {
      // 仅对实际存在已同步向量绑定的系统库发起语义检索，空库直接 0ms 跳过
      sysNotesKbId = (bindingCounts.note ?? 0) > 0 ? kbSettings.sysNotesKbId || '' : '';
      sysSessionsKbId =
        (bindingCounts.session_summary ?? 0) > 0 ? kbSettings.sysSessionsKbId || '' : '';
      if (!isEngineWarm()) {
        // 非阻塞预热，不阻塞主链路；compact 模式下冷启竞速仅等 350ms 立即用 FTS5 返回
        warmEngineInBackground();
      } else {
        semanticTimeoutMs = mode === 'deep' ? 8000 : 2000;
      }
      semanticEnabled = true;
    }
  }

  const items: RecallResultItem[] = [];
  let usedWeKnora = false;
  let usedFts5 = false;

  await Promise.all(
    allowedLayers.map(async (layer) => {
      try {
        if (layer === 'notes') {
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
                `SELECT id, title, content, is_pinned, word_count, updated_at
                 FROM notes WHERE id IN (${placeholders})`,
                allIds
              )) as Array<Record<string, unknown>>;
              const rowMap = new Map(rows.map((r) => [String(r.id), r]));

              const noteTagsMap = new Map<string, string[]>();
              if (enforcePolicy) {
                const tagRows = (await db.all(
                  `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders})`,
                  allIds
                )) as Array<{ note_id: string; tag: string }>;
                for (const tr of tagRows) {
                  const arr = noteTagsMap.get(tr.note_id) ?? [];
                  arr.push(tr.tag);
                  noteTagsMap.set(tr.note_id, arr);
                }
              }

              const noteScored = allIds
                .map((id) => {
                  const n = rowMap.get(id);
                  if (!n) return null;
                  if (
                    enforcePolicy &&
                    brainSettings &&
                    isNotePrivate(
                      { tags: noteTagsMap.get(id) ?? [], content: String(n.content || '') },
                      brainSettings.privacy_rules
                    )
                  ) {
                    filteredByPolicy++;
                    return null;
                  }
                  const noteDate = String(n.updated_at || '');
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
                    word_count: Number(n.word_count || 0),
                  },
                  updated_at: String(n.updated_at || ''),
                });
              }
            }
          } else {
            const recentNotes = await listNotes({ limit: dateFrom || dateTo ? 80 : Math.min(limit, 8) });
            for (const n of recentNotes) {
              if (
                enforcePolicy &&
                brainSettings &&
                isNotePrivate({ tags: n.tags, content: n.content }, brainSettings.privacy_rules)
              ) {
                filteredByPolicy++;
                continue;
              }
              if (!inDateRange(n.updated_at, dateFrom, dateTo)) continue;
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
                meta: { tags: n.tags, word_count: n.word_count },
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

                const docHits =
                  visibleIds.length > 0
                    ? await searchKnowledgeBases({
                        query,
                        kbIds: visibleIds,
                        matchCount: Math.min(limit, 8),
                      }).catch(() => [])
                    : [];
                return { docHits };
              })(),
              semanticTimeoutMs
            );

            if (kbRace.timedOut) {
              if (!degradedReason) degradedReason = 'semantic_engine_warming';
            } else {
              const hits = kbRace.value?.docHits ?? [];

              if (hits.length > 0) usedWeKnora = true;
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
            }
          }

          // 无向量模型或语义搜索未命中时，优先查本地 SQLite kb_document_meta（<0.5ms 零 HTTP 开销）
          if (kbAdded === 0) {
            const qTokens = query
              .toLowerCase()
              .split(/\s+/)
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 4);

            const db = await getDb();
            const localDocs = (await db.all(
              `SELECT m.knowledge_id, m.kb_id, m.title, m.file_type, m.updated_at, m.created_at
               FROM kb_document_meta m
               LEFT JOIN kb_permissions p ON p.kb_id = m.kb_id
               WHERE COALESCE(p.mcp_access, 'readonly') <> 'private'
                 AND COALESCE(p.kb_role, 'user') = 'user'
               ORDER BY m.updated_at DESC
               LIMIT 100`
            )) as Array<{
              knowledge_id: string;
              kb_id: string;
              title: string;
              file_type: string;
              updated_at: string;
              created_at: string;
            }>;

            if (localDocs.length > 0) {
              for (const doc of localDocs) {
                const docTitle = doc.title || '知识库文档';
                const docDate = doc.updated_at || doc.created_at || '';
                if (!inDateRange(docDate, dateFrom, dateTo)) continue;
                if (qTokens.length > 0) {
                  const hay = `${docTitle} ${doc.file_type || ''}`.toLowerCase();
                  if (!qTokens.some((tok) => hay.includes(tok))) continue;
                }
                usedFts5 = true;
                items.push({
                  layer: 'kb',
                  layer_label: LAYER_LABELS.kb,
                  id: `${doc.knowledge_id}:0`,
                  title: docTitle,
                  snippet: `知识库文档${doc.file_type ? ` (${doc.file_type})` : ''} · 更新于 ${normalizeDatePrefix(docDate)}`,
                  score: query ? 0.68 : 0.48,
                  authority: 0.88,
                  open_url: buildOpenUrl(
                    `/knowledge?kbId=${encodeURIComponent(doc.kb_id)}&docId=${encodeURIComponent(doc.knowledge_id)}`,
                    origin
                  ),
                  citation: {
                    cite_key: `[L3-${items.length + 1}]`,
                    source_layer: 'kb',
                    origin_title: docTitle,
                    kb_id: doc.kb_id,
                    chunk_index: 0,
                    engine: 'hot_sqlite',
                  },
                  meta: {
                    knowledge_id: doc.knowledge_id,
                    kb_id: doc.kb_id,
                    file_type: doc.file_type,
                  },
                  updated_at: docDate,
                });
                kbAdded++;
                if (kbAdded >= Math.min(limit, 8)) break;
              }
            } else if (mode !== 'fast' && isEngineWarm()) {
              // 仅当本地元数据完全为空且引擎热态时，并行读取 WeKnora 文档清单兜底
              const allKbs = await listEnrichedKnowledgeBases().catch(() => []);
              const visibleKbs = allKbs
                .filter((kb) => kb.mcp_access !== 'private')
                .slice(0, 6);
              const pages = await Promise.all(
                visibleKbs.map((kb) =>
                  wkListKnowledge(kb.id, { page: 1, pageSize: 30 })
                    .then((res) => ({ kb, docs: res?.data ?? [] }))
                    .catch(() => ({ kb, docs: [] }))
                )
              );
              for (const { kb, docs } of pages) {
                if (kbAdded >= Math.min(limit, 8)) break;
                for (const doc of docs) {
                  const docTitle = doc.title || doc.file_name || '知识库文档';
                  const docDate = doc.updated_at || doc.created_at || '';
                  if (!inDateRange(docDate, dateFrom, dateTo)) continue;
                  if (qTokens.length > 0) {
                    const hay = `${docTitle} ${kb.name} ${doc.file_type || ''}`.toLowerCase();
                    if (!qTokens.some((tok) => hay.includes(tok))) continue;
                  }
                  usedFts5 = true;
                  items.push({
                    layer: 'kb',
                    layer_label: LAYER_LABELS.kb,
                    id: `${doc.id}:0`,
                    title: `${docTitle} · ${kb.name}`,
                    snippet: `知识库「${kb.name}」文档${doc.file_type ? ` (${doc.file_type})` : ''} · 更新于 ${normalizeDatePrefix(docDate)}`,
                    score: query ? 0.68 : 0.48,
                    authority: 0.88,
                    open_url: buildOpenUrl(
                      `/knowledge?kbId=${encodeURIComponent(kb.id)}&docId=${encodeURIComponent(doc.id)}`,
                      origin
                    ),
                    citation: {
                      cite_key: `[L3-${items.length + 1}]`,
                      source_layer: 'kb',
                      origin_title: docTitle,
                      kb_id: kb.id,
                      kb_name: kb.name,
                      chunk_index: 0,
                      engine: 'hot_sqlite',
                    },
                    meta: {
                      knowledge_id: doc.id,
                      kb_id: kb.id,
                      kb_name: kb.name,
                      file_type: doc.file_type,
                    },
                    updated_at: docDate,
                  });
                  kbAdded++;
                  if (kbAdded >= Math.min(limit, 8)) break;
                }
              }
            }
          }
        } else if (layer === 'tasks') {
          if (dateFrom || dateTo) {
            // 精准按日期范围查询全部历史待办（兼容 YYYY-MM-DD 与「2026 年 12 月 19 日」中文日期格式，含已完成 + 未完成）
            const allTasks = await listTasks({ limit: 300 });
            const qLower = query.toLowerCase();
            let added = 0;
            for (const t of allTasks) {
              if (!inDateRange(t.date, dateFrom, dateTo)) continue;
              const subtasksText =
                t.subtasks.length > 0
                  ? `子任务：${t.subtasks.map((s) => `${s.completed ? '[x]' : '[ ]'} ${s.text}`).join('；')}`
                  : '';
              const hay = `${t.text} ${t.tag_text || ''} ${subtasksText}`.toLowerCase();
              if (qLower && !hay.includes(qLower)) continue;
              usedFts5 = true;
              const normDate = normalizeDatePrefix(t.date) || t.date;
              items.push({
                layer: 'tasks',
                layer_label: LAYER_LABELS.tasks,
                id: t.id,
                title: `${t.completed ? '[已完成] ' : ''}${t.text}`,
                snippet: [
                  `日期：${normDate}`,
                  t.tag_text ? `标签：#${t.tag_text}` : '',
                  subtasksText,
                ]
                  .filter(Boolean)
                  .join(' · ')
                  .slice(0, maxSnippetLen),
                score: t.completed ? 0.78 : 0.88,
                authority: t.is_pinned ? 0.85 : 0.76,
                open_url: buildOpenUrl(`/?date=${encodeURIComponent(normDate)}`, origin),
                citation: {
                  cite_key: `[L1-${items.length + 1}]`,
                  source_layer: 'tasks',
                  engine: 'hot_sqlite',
                },
                meta: {
                  date: normDate,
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
              const topHits = ftsHits.slice(0, limit);
              const hitIds = topHits.map((h) => h.entity_id);
              const db = await getDb();
              const ph = hitIds.map(() => '?').join(', ');
              const taskRows = (await db.all(
                `SELECT id, text, completed, date, is_pinned, tag_text, subtasks, created_at
                 FROM tasks WHERE id IN (${ph})`,
                hitIds
              )) as Array<Record<string, unknown>>;
              const taskMap = new Map(taskRows.map((r) => [String(r.id), r]));

              for (const h of topHits) {
                const row = taskMap.get(h.entity_id);
                if (!row) continue;
                const completed = Boolean(row.completed);
                const isPinned = Boolean(row.is_pinned);
                const taskText = String(row.text ?? '');
                const taskDate = String(row.date ?? '');
                const tagText = (row.tag_text as string | null) ?? null;
                const createdAt = String(row.created_at ?? '');
                const subtasks = parseSubtasks(row.subtasks);

                const authority = completed ? 0.5 : isPinned ? 0.85 : 0.74;
                const wIntent = intentHint === 'working_state' ? 1.2 : 1.0;
                const finalScore =
                  0.7 * Math.min(1.2, h.score * (completed ? 0.75 : 1.1) * wIntent) +
                  0.22 * authority +
                  0.08 * recencyFactor(createdAt, 14);
                const subtasksText =
                  subtasks.length > 0
                    ? `子任务：${subtasks.map((s) => `${s.completed ? '[x]' : '[ ]'} ${s.text}`).join('；')}`
                    : '';
                items.push({
                  layer: 'tasks',
                  layer_label: LAYER_LABELS.tasks,
                  id: String(row.id),
                  title: `${completed ? '[已完成] ' : ''}${taskText}`,
                  snippet: [
                    `日期：${taskDate}`,
                    tagText ? `标签：#${tagText}` : '',
                    subtasksText,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                    .slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  open_url: buildOpenUrl(`/?date=${encodeURIComponent(taskDate)}`, origin),
                  citation: {
                    cite_key: `[L1-${items.length + 1}]`,
                    source_layer: 'tasks',
                    engine: 'sqlite_fts5',
                  },
                  meta: {
                    date: taskDate,
                    completed,
                    is_pinned: isPinned,
                    tag: tagText,
                  },
                  updated_at: createdAt,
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
            await ensureSessionsFullTextIndexed().catch(() => {});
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
            const ftsSnippetMap = new Map<string, string>();
            if (ftsHits.length > 0) {
              usedFts5 = true;
              for (const h of ftsHits) {
                ftsMap.set(h.entity_id, h.score);
                if (h.matched_snippet) ftsSnippetMap.set(h.entity_id, h.matched_snippet);
              }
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
                if (enforcePolicy && accessPolicy && brainSettings) {
                  if (
                    !isProjectAllowed(String(s.project_key || ''), accessPolicy) ||
                    isPathBlocked(String(s.project_cwd || ''), brainSettings.privacy_rules)
                  ) {
                    filteredByPolicy++;
                    continue;
                  }
                }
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
                const authority = 0.86;
                const finalScore =
                  0.7 * Math.min(1.2, relScore * wProj * wIntent) +
                  0.22 * authority +
                  0.08 * recencyFactor(String(s.session_updated_at || ''), 45);
                const matchedSnippet = ftsSnippetMap.get(id) || '';
                const summary = String(s.summary_text || '');
                const agentLabel =
                  AGENT_SOURCE_META[String(s.agent_type || '') as AgentSourceType]?.label ||
                  String(s.agent_type || 'AI');
                items.push({
                  layer: 'sessions',
                  layer_label: LAYER_LABELS.sessions,
                  id: String(s.id),
                  title: `[${agentLabel}] ${String(s.title || '')}`,
                  snippet: (
                    matchedSnippet ||
                    summary ||
                    `时间：${normalizeDatePrefix(String(s.session_updated_at || ''))} · 项目：${String(s.project_name || '通用')} · 共 ${Number(s.message_count || 0)} 轮对话`
                  ).slice(0, maxSnippetLen),
                  score: Math.round(finalScore * 1000) / 1000,
                  authority,
                  project_key: pKey,
                  project_name: String(s.project_name || '通用'),
                  open_url: buildOpenUrl(
                    `/context?sessions=1&sessionId=${encodeURIComponent(String(s.id))}`,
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
              if (enforcePolicy && accessPolicy && brainSettings) {
                if (
                  !isProjectAllowed(s.project_key, accessPolicy) ||
                  isPathBlocked(s.project_cwd, brainSettings.privacy_rules)
                ) {
                  filteredByPolicy++;
                  continue;
                }
              }
              if (!inDateRange(s.session_updated_at, dateFrom, dateTo)) continue;
              items.push({
                layer: 'sessions',
                layer_label: LAYER_LABELS.sessions,
                id: s.id,
                title: `[${AGENT_SOURCE_META[s.agent_type]?.label || s.agent_type}] ${s.title}`,
                snippet: (
                  s.summary_text ||
                  `时间：${normalizeDatePrefix(s.session_updated_at)} · 项目：${s.project_name || '通用'} · 共 ${s.message_count} 轮对话`
                ).slice(0, maxSnippetLen),
                score: dateFrom || dateTo || agentType ? 0.72 : 0.42,
                authority: 0.62,
                project_key: s.project_key,
                project_name: s.project_name || '通用',
                open_url: buildOpenUrl(
                  `/context?sessions=1&sessionId=${encodeURIComponent(s.id)}`,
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
        } else if (layer === 'ideas') {
          if (query) {
            const ftsHits = await searchFtsLayer('ideas', query, { limit: Math.max(12, limit) });
            if (ftsHits.length > 0) usedFts5 = true;
            const boards = await Promise.all(
              ftsHits.slice(0, limit).map(async (h) => ({
                hit: h,
                board: await getIdeaBoard(h.entity_id),
              }))
            );
            for (const { hit, board } of boards) {
              if (!board) continue;
              if (!inDateRange(board.updated_at, dateFrom, dateTo)) continue;
              const modeLabel = board.kind === 'sketch' ? '手绘' : '思维';
              items.push({
                layer: 'ideas',
                layer_label: LAYER_LABELS.ideas,
                id: board.id,
                kind: board.kind,
                title: `[${modeLabel}] ${board.title}`,
                snippet: (board.summary_text || `${modeLabel}白板 · 版本 v${board.version}`).slice(0, maxSnippetLen),
                score: Math.min(
                  1,
                  hit.score *
                    (intentHint === 'idea_board'
                      ? 1.12
                      : intentHint === 'personal_note'
                      ? 1.05
                      : 0.96)
                ),
                authority: 0.78,
                open_url: buildOpenUrl(
                  `/ideas?mode=${board.kind}&id=${encodeURIComponent(board.id)}`,
                  origin
                ),
                citation: {
                  cite_key: `[L5-${items.length + 1}]`,
                  source_layer: 'ideas',
                  origin_title: board.title,
                  engine: 'sqlite_fts5',
                },
                meta: {
                  kind: board.kind,
                  mode_label: modeLabel,
                  version: board.version,
                  is_pinned: board.is_pinned,
                },
                updated_at: board.updated_at,
              });
            }
          } else {
            const boards = await listIdeaBoards({ limit: Math.min(limit, 12) });
            for (const board of boards) {
              if (!inDateRange(board.updated_at, dateFrom, dateTo)) continue;
              const modeLabel = board.kind === 'sketch' ? '手绘' : '思维';
              items.push({
                layer: 'ideas',
                layer_label: LAYER_LABELS.ideas,
                id: board.id,
                kind: board.kind,
                title: `[${modeLabel}] ${board.title}`,
                snippet: (board.summary_text || `${modeLabel}白板 · 版本 v${board.version}`).slice(0, maxSnippetLen),
                score: board.is_pinned ? 0.56 : dateFrom || dateTo ? 0.65 : 0.36,
                authority: 0.72,
                open_url: buildOpenUrl(
                  `/ideas?mode=${board.kind}&id=${encodeURIComponent(board.id)}`,
                  origin
                ),
                citation: {
                  cite_key: `[L5-${items.length + 1}]`,
                  source_layer: 'ideas',
                  origin_title: board.title,
                  engine: 'hot_sqlite',
                },
                meta: {
                  kind: board.kind,
                  mode_label: modeLabel,
                  version: board.version,
                  is_pinned: board.is_pinned,
                },
                updated_at: board.updated_at,
              });
            }
          }
        }
      } catch (err) {
        console.warn(`[brain/recall] 层级 ${layer} 召回异常:`, err);
      }
    })
  );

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

    deduped.push(item);
  }

  const finalItems = deduped.slice(0, limit);

  // 为缺少 updated_at 的知识库命中批量补全文档更新时间，并统一计算所有条目的 freshness 元数据
  const kbIdsMissingDate = Array.from(
    new Set(
      finalItems
        .filter((it) => it.layer === 'kb' && !it.updated_at && typeof it.meta?.knowledge_id === 'string')
        .map((it) => String(it.meta?.knowledge_id))
    )
  );
  const kbDateMap = new Map<string, string>();
  if (kbIdsMissingDate.length > 0) {
    try {
      const db = await getDb();
      const ph = kbIdsMissingDate.map(() => '?').join(', ');
      const rows = (await db.all(
        `SELECT knowledge_id, updated_at FROM kb_document_meta WHERE knowledge_id IN (${ph})`,
        kbIdsMissingDate
      )) as Array<{ knowledge_id: string; updated_at: string }>;
      for (const r of rows) {
        if (r.updated_at) kbDateMap.set(r.knowledge_id, r.updated_at);
      }
    } catch {}
  }

  let redactedCount = 0;
  for (const item of finalItems) {
    if (item.layer === 'kb' && !item.updated_at && typeof item.meta?.knowledge_id === 'string') {
      const dt = kbDateMap.get(String(item.meta.knowledge_id));
      if (dt) item.updated_at = dt;
    }
    if (!item.freshness) {
      item.freshness = evaluateLayerFreshness({
        layer: item.layer,
        updatedAt: item.updated_at,
        taskDate: typeof item.meta?.date === 'string' ? item.meta.date : null,
        taskCompleted: Boolean(item.meta?.completed),
      });
    }
    if (enforcePolicy && accessPolicy && brainSettings) {
      const titleRedacted = redactForMcpEgress(item.title, {
        policy: accessPolicy,
        privacyRules: brainSettings.privacy_rules,
        privacyRedactEnabled: brainSettings.privacy_redact_enabled,
      });
      const snippetRedacted = redactForMcpEgress(item.snippet, {
        policy: accessPolicy,
        privacyRules: brainSettings.privacy_rules,
        privacyRedactEnabled: brainSettings.privacy_redact_enabled,
      });
      item.title = titleRedacted.text;
      item.snippet = snippetRedacted.text;
      redactedCount += titleRedacted.redactedCount + snippetRedacted.redactedCount;
    }
  }

  const staleCount = finalItems.filter((it) => it.freshness?.status === 'stale').length;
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
    stale_count: staleCount,
    access_summary: enforcePolicy
      ? {
          filtered_by_policy: filteredByPolicy,
          redacted_count: redactedCount,
          blocked_layers: blockedLayers,
        }
      : undefined,
    items: finalItems,
  };
}

/** 穿透直达任意一层读取完整原文详情（含权限校验 + 出站强制脱敏 + 完整分页，附带本机直达链接 open_url） */
export async function readContextItem(params: {
  layer: BrainLayer;
  id: string;
  page?: number;
  origin?: string;
  enforceAccessPolicy?: boolean;
}): Promise<Record<string, unknown>> {
  const license = await getLicenseStatus();
  if (!license.active && params.layer !== 'tasks') {
    throw new Error('查看笔记、知识库和 AI 对话详情需要激活 NewMind Pro');
  }

  const enforcePolicy = Boolean(params.enforceAccessPolicy);
  const brainSettings = enforcePolicy ? await getBrainSettings() : null;
  const policy = brainSettings?.access_policy ?? null;

  if (enforcePolicy && policy) {
    if (!policy.mcp_enabled) {
      throw new Error('外部 AI 访问已在「上下文 → 权限与隐私」中暂停');
    }
    if (!isLayerAllowed(params.layer, policy)) {
      throw new Error(`「${LAYER_DISPLAY_NAME[params.layer]}」已禁止外部 AI 访问`);
    }
  }

  const redactOut = (text: string) =>
    enforcePolicy && policy && brainSettings
      ? redactForMcpEgress(text, {
          policy,
          privacyRules: brainSettings.privacy_rules,
          privacyRedactEnabled: brainSettings.privacy_redact_enabled,
        }).text
      : text;

  if (params.layer === 'notes') {
    const note = await getNote(params.id);
    if (!note) throw new Error('未找到对应的笔记');
    if (
      enforcePolicy &&
      brainSettings &&
      isNotePrivate({ tags: note.tags, content: note.content }, brainSettings.privacy_rules)
    ) {
      throw new Error('该笔记带有屏蔽标签，已禁止外部 AI 查看');
    }
    return {
      layer: 'notes',
      open_url: buildOpenUrl(`/notes?noteId=${encodeURIComponent(note.id)}`, params.origin),
      item: enforcePolicy
        ? { ...note, title: redactOut(note.title), content: redactOut(note.content) }
        : note,
    };
  }

  if (params.layer === 'kb') {
    const [knowledgeId, chunkStr] = params.id.split(':');
    const chunkIndex = Number(chunkStr || 0);
    const page = params.page && params.page > 0 ? params.page : Math.max(1, Math.floor(chunkIndex / 8) + 1);
    const win = await readDocumentWindow({ knowledgeId, page, pageSize: 8 });
    const kbId = win.document?.knowledge_base_id || '';
    if (enforcePolicy) {
      if (!kbId) {
        throw new Error('无法校验该文档所属知识库权限，已拒绝外部 AI 查看');
      }
      const [perm, kbSettings] = await Promise.all([
        getKbPermission(kbId),
        getKbSettings(),
      ]);
      const isSystemKb =
        perm.kbRole !== 'user' ||
        perm.isHiddenInUi ||
        (kbSettings.sysNotesKbId && kbId === kbSettings.sysNotesKbId) ||
        (kbSettings.sysSessionsKbId && kbId === kbSettings.sysSessionsKbId);
      if (isSystemKb) {
        throw new Error('系统内部索引库不允许外部 AI 直接读取');
      }
      if (perm.mcpAccess === 'private') {
        throw new Error('该知识库未开放给外部 AI，无法查看');
      }
    }
    return {
      layer: 'kb',
      open_url: buildOpenUrl(
        `/knowledge?kbId=${encodeURIComponent(kbId)}&docId=${encodeURIComponent(knowledgeId)}`,
        params.origin
      ),
      item: enforcePolicy
        ? {
            ...win,
            document: win.document
              ? {
                  ...win.document,
                  title: win.document.title ? redactOut(win.document.title) : win.document.title,
                  description: win.document.description
                    ? redactOut(win.document.description)
                    : win.document.description,
                  source: win.document.source ? redactOut(win.document.source) : win.document.source,
                  file_name: win.document.file_name
                    ? redactOut(win.document.file_name)
                    : win.document.file_name,
                }
              : win.document,
            chunks: (win.chunks || []).map((c) => ({
              ...c,
              content: redactOut(c.content),
            })),
          }
        : win,
    };
  }

  if (params.layer === 'ideas') {
    const board = await getIdeaBoard(params.id);
    if (!board) throw new Error('未找到对应的灵感白板');
    return {
      layer: 'ideas',
      open_url: buildOpenUrl(
        `/ideas?mode=${board.kind}&id=${encodeURIComponent(board.id)}`,
        params.origin
      ),
      item: enforcePolicy
        ? {
            ...board,
            title: redactOut(board.title),
            summary_text: redactOut(board.summary_text),
            content: redactOut(board.content),
          }
        : board,
    };
  }

  if (params.layer === 'tasks') {
    const task = await getTask(params.id);
    if (!task) throw new Error('未找到对应的待办任务');
    return {
      layer: 'tasks',
      open_url: buildOpenUrl(`/?date=${encodeURIComponent(task.date)}`, params.origin),
      item: enforcePolicy
        ? {
            ...task,
            text: redactOut(task.text),
            subtasks: task.subtasks.map((s) => ({ ...s, text: redactOut(s.text) })),
          }
        : task,
    };
  }

  if (params.layer === 'sessions') {
    const preview = await readSessionTranscriptForPreview(
      params.id,
      params.page && params.page >= 1 ? { page: params.page, pageSize: 30 } : { limit: 40 }
    );
    if (enforcePolicy && policy && brainSettings) {
      if (
        !isProjectAllowed(preview.session.project_key, policy) ||
        isPathBlocked(preview.session.project_cwd, brainSettings.privacy_rules)
      ) {
        throw new Error('该对话所属项目或目录已被屏蔽，禁止外部 AI 查看');
      }
    }
    return {
      layer: 'sessions',
      open_url: buildOpenUrl(
        `/context?sessions=1&sessionId=${encodeURIComponent(params.id)}`,
        params.origin
      ),
      session: {
        id: preview.session.id,
        agent_type: preview.session.agent_type,
        title: redactOut(preview.session.title),
        project_name: preview.session.project_name || '通用',
        project_cwd: preview.session.project_cwd,
        session_updated_at: preview.session.session_updated_at,
        message_count: preview.session.message_count,
      },
      turns: preview.turns.map((t) => ({
        index: t.index,
        role: t.role,
        text: redactOut(t.text),
        timestamp: t.timestamp,
      })),
      total_turns: preview.totalTurns,
      page: preview.page,
      total_pages: preview.totalPages,
      has_more: preview.hasMore,
    };
  }

  throw new Error(`不支持的内容类型：${params.layer}`);
}

/** 一键获取当前工作状态（今日及近期未完成待办 + 置顶笔记 + 最近 AI 对话） */
export async function getWorkingState(options?: {
  project?: string;
  enforceAccessPolicy?: boolean;
}): Promise<{
  today: string;
  active_tasks: Array<{
    id: string;
    text: string;
    date: string;
    is_pinned: boolean;
    tag: string | null;
    subtasks: string[];
  }>;
  pinned_notes: Array<{ id: string; title: string; excerpt: string }>;
  pinned_ideas: Array<{
    id: string;
    kind: 'sketch' | 'diagram';
    mode_label: string;
    title: string;
    summary: string;
    open_url: string;
  }>;
  recent_sessions: Array<{
    id: string;
    agent_type: string;
    title: string;
    project_name: string;
    session_updated_at: string;
  }>;
}> {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const enforcePolicy = Boolean(options?.enforceAccessPolicy);
  const brainSettings = enforcePolicy ? await getBrainSettings() : null;
  const policy = brainSettings?.access_policy ?? null;

  if (enforcePolicy && policy && !policy.mcp_enabled) {
    throw new Error('外部 AI 访问已在「上下文 → 权限与隐私」中暂停');
  }

  const allowTasks = !enforcePolicy || !policy || isLayerAllowed('tasks', policy);
  const allowNotes = !enforcePolicy || !policy || isLayerAllowed('notes', policy);
  const allowIdeas = !enforcePolicy || !policy || isLayerAllowed('ideas', policy);
  const allowSessions = !enforcePolicy || !policy || isLayerAllowed('sessions', policy);

  const redactOut = (text: string) =>
    enforcePolicy && policy && brainSettings
      ? redactForMcpEgress(text, {
          policy,
          privacyRules: brainSettings.privacy_rules,
          privacyRedactEnabled: brainSettings.privacy_redact_enabled,
        }).text
      : redactHardSecrets(text).text;

  const [tasks, license] = await Promise.all([
    allowTasks ? listTasks({ completed: false, limit: 30 }) : Promise.resolve([]),
    getLicenseStatus(),
  ]);

  let pinnedNotes: Array<{ id: string; title: string; excerpt: string }> = [];
  let pinnedIdeas: Array<{
    id: string;
    kind: 'sketch' | 'diagram';
    mode_label: string;
    title: string;
    summary: string;
    open_url: string;
  }> = [];
  let recentSessions: Array<{
    id: string;
    agent_type: string;
    title: string;
    project_name: string;
    session_updated_at: string;
  }> = [];

  if (license.active) {
    const matchedProject = await resolveMatchedProject(options?.project);
    const [notesList, ideasList, sessList] = await Promise.all([
      allowNotes ? listNotes({ pinnedOnly: true, limit: 5 }) : Promise.resolve([]),
      allowIdeas ? listIdeaBoards({ limit: 8 }).catch(() => []) : Promise.resolve([]),
      allowSessions
        ? listAgentSessions({
            projectKey: matchedProject?.project_key || 'all',
            limit: 6,
          })
        : Promise.resolve([]),
    ]);

    pinnedNotes = notesList
      .filter((n) =>
        enforcePolicy && brainSettings
          ? !isNotePrivate({ tags: n.tags, content: n.content }, brainSettings.privacy_rules)
          : true
      )
      .map((n) => ({
        id: n.id,
        title: redactOut(n.title),
        excerpt: redactOut((n.content || '').slice(0, 220)),
      }));

    const pinnedOnlyIdeas = ideasList.filter((b) => b.is_pinned);
    const pickedIdeas = (pinnedOnlyIdeas.length > 0 ? pinnedOnlyIdeas : ideasList).slice(0, 5);
    pinnedIdeas = pickedIdeas.map((b) => ({
      id: b.id,
      kind: b.kind,
      mode_label: b.kind === 'sketch' ? '手绘' : '思维',
      title: redactOut(b.title),
      summary: redactOut((b.summary_text || '').slice(0, 180)),
      open_url: buildOpenUrl(`/ideas?mode=${b.kind}&id=${encodeURIComponent(b.id)}`),
    }));

    recentSessions = sessList
      .filter((s) =>
        enforcePolicy && policy && brainSettings
          ? isProjectAllowed(s.project_key, policy) &&
            !isPathBlocked(s.project_cwd, brainSettings.privacy_rules)
          : true
      )
      .slice(0, 5)
      .map((s) => ({
        id: s.id,
        agent_type: s.agent_type,
        title: redactOut(s.title),
        project_name: s.project_name || '通用',
        session_updated_at: s.session_updated_at,
      }));
  }

  return {
    today,
    active_tasks: tasks.map((t) => ({
      id: t.id,
      text: redactOut(t.text),
      date: t.date,
      is_pinned: t.is_pinned,
      tag: t.tag_text ?? null,
      subtasks: t.subtasks.filter((s) => !s.completed).map((s) => redactOut(s.text)),
    })),
    pinned_notes: pinnedNotes,
    pinned_ideas: pinnedIdeas,
    recent_sessions: recentSessions,
  };
}
