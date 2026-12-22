import { getLicenseStatus } from '@/lib/license';
import { getNote, listNotes } from '@/lib/services/notes';
import { getTask, listTasks } from '@/lib/services/tasks';
import { searchClipboard } from '@/lib/services/clipboard';
import {
  listEnrichedKnowledgeBases,
  readDocumentWindow,
  searchKnowledgeBases,
} from '@/lib/weknora/service';
import {
  MEMORY_KIND_META,
  type BrainLayer,
  type RecallContextResponse,
  type RecallResultItem,
} from '@/lib/brain/types';
import {
  getBrainMemory,
  listBrainMemories,
  listBrainSpaces,
  touchMemoriesOnRecall,
} from '@/lib/brain/memory-service';
import { listAgentSessions, readSessionTranscriptSlice } from '@/lib/brain/sessions/scanner';
import { scoreTextMatch } from '@/lib/brain/strength';

const LAYER_LABELS: Record<BrainLayer, string> = {
  tasks: '待办',
  notes: '笔记',
  kb: '知识库',
  sessions: 'AI 会话',
  brain: '长期记忆',
};

const ALL_LAYERS: BrainLayer[] = ['brain', 'notes', 'kb', 'tasks', 'sessions'];

async function resolveMatchedSpace(projectHint?: string, query?: string) {
  const spaces = await listBrainSpaces();
  const projectSpaces = spaces.filter((s) => s.kind !== 'global');

  if (projectHint && projectHint.trim()) {
    const hint = projectHint.trim().toLowerCase();
    const matched = projectSpaces.find(
      (s) =>
        s.space_key.toLowerCase() === hint ||
        s.name.toLowerCase() === hint ||
        s.space_key.toLowerCase().includes(hint) ||
        s.root_paths.some((p) => p.toLowerCase() === hint || p.toLowerCase().endsWith(`/${hint}`))
    );
    if (matched) return matched;
  }

  if (query && query.trim()) {
    const qLower = query.toLowerCase();
    const matched = projectSpaces.find(
      (s) => s.name.length >= 2 && qLower.includes(s.name.toLowerCase())
    );
    if (matched) return matched;
  }

  return null;
}

/**
 * L5 中枢大脑统一召回与可控分层路由引擎：
 * - layers 留空 -> auto（由 NewMind 第五层中枢自动并发检索全脑并按权威度融合重排）
 * - layers 指定 -> explicit（按外部 Agent 或用户指令，精准定向只查指定的一层或多层）
 */
export async function recallContext(params: {
  query: string;
  project?: string;
  layers?: BrainLayer[];
  mode?: 'compact' | 'deep';
  limit?: number;
}): Promise<RecallContextResponse> {
  const query = params.query.trim();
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
  const requestedLayers: BrainLayer[] = explicitLayers ?? ALL_LAYERS;

  // Free tier strictly allows L1 tasks; Pro unlocks L2~L5 full AI second brain
  const allowedLayers = proActive
    ? requestedLayers
    : requestedLayers.filter((l) => l === 'tasks');

  const upgradeHint =
    !proActive && requestedLayers.some((l) => l !== 'tasks')
      ? '笔记、本地知识库、AI 会话与 Context Lake 记忆属于 NewMind Pro 权益，当前免费版仅返回待办结果。激活 Pro 后即可解锁完整跨源检索。'
      : undefined;

  const matchedSpace = proActive ? await resolveMatchedSpace(params.project, query) : null;

  const items: RecallResultItem[] = [];
  const touchedMemoryIds: string[] = [];

  await Promise.all(
    allowedLayers.map(async (layer) => {
      try {
        if (layer === 'brain') {
          const allActive = await listBrainMemories({ status: 'active', limit: 300 });
          const scoped = allActive.filter(
            (m) =>
              m.space_key === 'global' ||
              !matchedSpace ||
              m.space_key === matchedSpace.space_key
          );

          const ranked = scoped
            .map((m) => {
              const hay = `${m.text} ${m.why} ${m.tags.join(' ')} ${m.space_key}`;
              const textScore = query ? scoreTextMatch(query, hay) : 0.5;
              const spaceBoost =
                matchedSpace && m.space_key === matchedSpace.space_key ? 1.18 : 1.0;
              const pinBoost = m.is_pinned ? 1.25 : 1.0;
              const kindAuthority =
                m.kind === 'rule' || m.kind === 'profile'
                  ? 0.98
                  : m.kind === 'preference' || m.kind === 'procedure'
                  ? 0.9
                  : 0.82;
              const finalScore =
                textScore * spaceBoost * pinBoost * (0.85 + Math.min(0.35, m.strength * 0.1));
              return { m, textScore, finalScore, kindAuthority };
            })
            .filter((x) => (!query ? true : x.textScore > 0.12))
            .sort((a, b) => b.finalScore - a.finalScore)
            .slice(0, limit);

          for (const { m, finalScore, kindAuthority } of ranked) {
            touchedMemoryIds.push(m.id);
            items.push({
              layer: 'brain',
              layer_label: LAYER_LABELS.brain,
              id: m.id,
              title: `[${MEMORY_KIND_META[m.kind].shortLabel}] ${m.text.split('\n')[0].slice(0, 60)}`,
              snippet: `${m.text}${m.why ? `\n原因：${m.why}` : ''}`.slice(0, maxSnippetLen),
              score: Math.round(finalScore * 1000) / 1000,
              authority: m.is_pinned ? 1.0 : kindAuthority,
              space_key: m.space_key,
              kind: m.kind,
              meta: {
                origin: m.origin,
                pinned: m.is_pinned,
                tags: m.tags,
                use_count: m.use_count,
                promoted_note_id: m.promoted_note_id,
              },
              updated_at: m.updated_at,
            });
          }
        } else if (layer === 'notes') {
          const allNotes = await listNotes({ limit: 200 });
          const ranked = allNotes
            .map((n) => {
              const hay = `${n.title} ${n.content.slice(0, 2000)} ${n.tags.join(' ')}`;
              const score = query ? scoreTextMatch(query, hay) : 0.4;
              return { n, score };
            })
            .filter((x) => (!query ? true : x.score > 0.12))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);

          for (const { n, score } of ranked) {
            items.push({
              layer: 'notes',
              layer_label: LAYER_LABELS.notes,
              id: n.id,
              title: n.title,
              snippet: (n.content || '').slice(0, maxSnippetLen),
              score: Math.round(score * 0.92 * 1000) / 1000,
              authority: 0.85,
              meta: {
                tags: n.tags,
                is_daily: n.is_daily,
                daily_date: n.daily_date,
                word_count: n.word_count,
              },
              updated_at: n.updated_at,
            });
          }
        } else if (layer === 'kb') {
          if (!query) return;
          const allKbs = await listEnrichedKnowledgeBases().catch(() => []);
          let visibleIds = allKbs
            .filter((kb) => kb.mcp_access !== 'private')
            .map((kb) => kb.id);
          if (matchedSpace && matchedSpace.linked_kb_ids.length > 0) {
            const linked = visibleIds.filter((id) => matchedSpace.linked_kb_ids.includes(id));
            if (linked.length > 0) visibleIds = linked;
          }
          if (visibleIds.length === 0) return;

          const hits = await searchKnowledgeBases({
            query,
            kbIds: visibleIds,
            matchCount: Math.min(limit, 8),
          }).catch(() => []);

          for (const h of hits) {
            items.push({
              layer: 'kb',
              layer_label: LAYER_LABELS.kb,
              id: `${h.knowledge_id}:${h.chunk_index ?? 0}`,
              title: `${h.knowledge_title || '知识库文档'}${h.knowledge_base_name ? ` · ${h.knowledge_base_name}` : ''}`,
              snippet: String(h.content || '').slice(0, maxSnippetLen),
              score: Math.round(Math.min(1, Math.max(0.2, h.score ?? 0.5)) * 0.96 * 1000) / 1000,
              authority: 0.92, // L3 外部权威体系知识高权威度
              meta: {
                knowledge_id: h.knowledge_id,
                kb_id: h.knowledge_base_id,
                chunk_index: h.chunk_index,
              },
            });
          }
        } else if (layer === 'tasks') {
          const allTasks = await listTasks({ limit: 150 });
          const ranked = allTasks
            .map((t) => {
              const hay = `${t.text} ${t.tag_text || ''} ${(t.subtasks || []).map((s) => s.text).join(' ')}`;
              const score = query ? scoreTextMatch(query, hay) : t.completed ? 0.25 : 0.55;
              const activeBoost = t.completed ? 0.8 : 1.1;
              return { t, score: score * activeBoost };
            })
            .filter((x) => (!query ? true : x.score > 0.14))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);

          for (const { t, score } of ranked) {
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
              score: Math.round(score * 0.8 * 1000) / 1000,
              authority: 0.72,
              meta: {
                date: t.date,
                completed: t.completed,
                is_pinned: t.is_pinned,
                tag: t.tag_text,
              },
            });
          }
        } else if (layer === 'sessions') {
          const sessions = await listAgentSessions({
            spaceKey: matchedSpace?.space_key,
            limit: 60,
          });
          const ranked = sessions
            .map((s) => {
              const hay = `${s.title} ${s.project_cwd} ${s.agent_type} ${s.space_key}`;
              const score = query ? scoreTextMatch(query, hay) : 0.35;
              return { s, score };
            })
            .filter((x) => (!query ? true : x.score > 0.14))
            .sort((a, b) => b.score - a.score)
            .slice(0, Math.min(limit, 6));

          for (const { s, score } of ranked) {
            items.push({
              layer: 'sessions',
              layer_label: LAYER_LABELS.sessions,
              id: s.id,
              title: `[${s.agent_type}] ${s.title}`,
              snippet: `空间：${s.space_key} · 消息轮次：${s.message_count} · 状态：${s.status}${s.project_cwd ? ` · 目录：${s.project_cwd}` : ''}`,
              score: Math.round(score * 0.65 * 1000) / 1000,
              authority: 0.55,
              space_key: s.space_key,
              updated_at: s.session_updated_at,
            });
          }
        }
      } catch (err) {
        console.warn(`[brain/recall] 层级 ${layer} 召回异常:`, err);
      }
    })
  );

  // Record daily reinforcement on matched L5 memories asynchronously
  if (touchedMemoryIds.length > 0) {
    void touchMemoriesOnRecall(touchedMemoryIds.slice(0, 12));
  }

  // Final authority + relevance fusion sort
  items.sort((a, b) => {
    const rankA = a.score * 0.75 + a.authority * 0.25;
    const rankB = b.score * 0.75 + b.authority * 0.25;
    return rankB - rankA;
  });

  const finalItems = items.slice(0, limit);

  return {
    query,
    routed_mode: routedMode,
    searched_layers: allowedLayers,
    matched_space: matchedSpace
      ? { space_key: matchedSpace.space_key, name: matchedSpace.name }
      : null,
    pro_active: proActive,
    upgrade_hint: upgradeHint,
    total: finalItems.length,
    items: finalItems,
  };
}

/** 穿透直达任意一层读取完整原文详情 */
export async function readContextItem(params: {
  layer: BrainLayer;
  id: string;
}): Promise<Record<string, unknown>> {
  const license = await getLicenseStatus();
  if (!license.active && params.layer !== 'tasks') {
    throw new Error('读取笔记、知识库、会话与长期记忆详情需要激活 NewMind Pro 专业版授权');
  }

  if (params.layer === 'brain') {
    const mem = await getBrainMemory(params.id);
    if (!mem) throw new Error('未找到对应的长期记忆');
    return { layer: 'brain', item: mem };
  }

  if (params.layer === 'notes') {
    const note = await getNote(params.id);
    if (!note) throw new Error('未找到对应的笔记');
    return { layer: 'notes', item: note };
  }

  if (params.layer === 'kb') {
    const [knowledgeId, chunkStr] = params.id.split(':');
    const chunkIndex = Number(chunkStr || 0);
    const page = Math.max(1, Math.floor(chunkIndex / 8) + 1);
    const win = await readDocumentWindow({ knowledgeId, page, pageSize: 8 });
    return { layer: 'kb', item: win };
  }

  if (params.layer === 'tasks') {
    const task = await getTask(params.id);
    if (!task) throw new Error('未找到对应的待办任务');
    return { layer: 'tasks', item: task };
  }

  if (params.layer === 'sessions') {
    const slice = await readSessionTranscriptSlice(params.id, 18_000);
    return {
      layer: 'sessions',
      session: slice.session,
      turns: [...slice.contextTurns, ...slice.newTurns].slice(0, 30),
      total_turns: slice.totalTurns,
    };
  }

  throw new Error(`不支持的层级：${params.layer}`);
}

/** 一键获取 L1 实时工作态（今日及近期未完成待办 + 最近剪切板） */
export async function getWorkingState(): Promise<{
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
}> {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const [tasks, clipboard] = await Promise.all([
    listTasks({ completed: false, limit: 30 }),
    searchClipboard({ limit: 8 }).catch(() => []),
  ]);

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
      content: c.content.slice(0, 300),
      created_at: c.created_at,
    })),
  };
}
