import { getDb } from '@/lib/db';
import { listNotes } from '@/lib/services/notes';
import { listBrainMemories, listBrainSpaces } from '@/lib/brain/memory-service';
import { listAgentSessions } from '@/lib/brain/sessions/scanner';
import { listEnrichedKnowledgeBases } from '@/lib/weknora/service';
import { wkGetWikiGraph } from '@/lib/weknora/client';

export type ContextGraphNodeType =
  | 'space'
  | 'memory'
  | 'skill'
  | 'note'
  | 'kb'
  | 'wiki'
  | 'session';

export interface ContextGraphNode {
  id: string;
  type: ContextGraphNodeType;
  label: string;
  subtitle?: string;
  excerpt?: string;
  spaceKey?: string;
  sourceLayer?: string;
  kind?: string;
  tags?: string[];
  href?: string;
  refId?: string;
  weight: number;
}

export interface ContextGraphEdge {
  source: string;
  target: string;
  relation: 'belongs_to' | 'distilled_from' | 'wikilink' | 'shared_tag';
}

export interface ContextGraphResponse {
  nodes: ContextGraphNode[];
  edges: ContextGraphEdge[];
  stats: {
    totalNodes: number;
    totalEdges: number;
    byType: Record<ContextGraphNodeType, number>;
  };
}

/**
 * 构建跨「空间 · 记忆与技能 · 笔记 · 知识库/Wiki · AI 会话」的全局 Context Lake 知识图谱。
 * 将原分散在知识库与笔记中的图谱能力统一收口到 Context Lake 湖区。
 */
export async function buildContextLakeGraph(): Promise<ContextGraphResponse> {
  const db = await getDb();

  const [spaces, memories, notes, noteLinks, kbDocs, sessions, kbs] = await Promise.all([
    listBrainSpaces(),
    listBrainMemories({ status: 'active', limit: 140 }),
    listNotes({ limit: 80 }),
    db
      .all<Array<{ source_note_id: string; target_title: string }>>(
        `SELECT source_note_id, target_title FROM note_links LIMIT 300`
      )
      .catch(() => []),
    db
      .all<Array<{ knowledge_id: string; kb_id: string; title: string }>>(
        `SELECT knowledge_id, kb_id, title FROM kb_document_meta ORDER BY updated_at DESC LIMIT 50`
      )
      .catch(() => []),
    listAgentSessions({ limit: 40 }),
    listEnrichedKnowledgeBases().catch(() => []),
  ]);

  const nodes: ContextGraphNode[] = [];
  const nodeMap = new Map<string, ContextGraphNode>();
  const edges: ContextGraphEdge[] = [];
  const edgeKeys = new Set<string>();

  const addNode = (node: ContextGraphNode) => {
    if (nodeMap.has(node.id)) return;
    nodeMap.set(node.id, node);
    nodes.push(node);
  };

  const addEdge = (
    source: string,
    target: string,
    relation: ContextGraphEdge['relation']
  ) => {
    if (!source || !target || source === target) return;
    if (!nodeMap.has(source) || !nodeMap.has(target)) return;
    const key = source < target ? `${source}|${target}|${relation}` : `${target}|${source}|${relation}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ source, target, relation });
  };

  // 1. 空间枢纽节点（全局 + 项目）
  const spaceNodeId = (spaceKey: string) => `space:${spaceKey}`;
  for (const sp of spaces) {
    addNode({
      id: spaceNodeId(sp.space_key),
      type: 'space',
      label: sp.kind === 'global' ? '全局 Context' : sp.name,
      subtitle: sp.kind === 'global' ? '跨项目核心认知与规则' : sp.space_key.replace(/^project:(?:dir:)?/, ''),
      excerpt: sp.description || '',
      spaceKey: sp.space_key,
      refId: sp.id,
      weight: sp.kind === 'global' ? 10 : Math.min(8, 4 + Math.floor((sp.memory_count || 0) / 3)),
    });
  }

  // 2. 笔记节点 + 双向链接
  const noteByTitle = new Map<string, string>();
  const noteNodeId = (id: string) => `note:${id}`;
  for (const n of notes) {
    const id = noteNodeId(n.id);
    noteByTitle.set(n.title.trim().toLowerCase(), id);
    addNode({
      id,
      type: 'note',
      label: n.title,
      subtitle: n.tags.length > 0 ? n.tags.map((t) => `#${t}`).join(' ') : '个人笔记',
      excerpt: (n.content || '').replace(/\s+/g, ' ').slice(0, 260),
      tags: n.tags,
      sourceLayer: 'notes',
      href: '/notes',
      refId: n.id,
      weight: 3,
    });
    // 关联到匹配项目空间或全局
    const lowerTitle = `${n.title} ${n.tags.join(' ')}`.toLowerCase();
    const matchedSp = spaces.find(
      (s) => s.kind !== 'global' && s.name.length >= 2 && lowerTitle.includes(s.name.toLowerCase())
    );
    addEdge(id, spaceNodeId(matchedSp ? matchedSp.space_key : 'global'), 'belongs_to');
  }

  for (const link of noteLinks) {
    const src = noteNodeId(link.source_note_id);
    const dst = noteByTitle.get((link.target_title || '').trim().toLowerCase());
    if (dst) addEdge(src, dst, 'wikilink');
  }

  // 3. 知识库文档 + WeKnora Wiki 词条（如果 WeKnora 正在运行，自动升格汇入湖区图谱）
  const kbNameMap = new Map(kbs.map((k) => [k.id, k.name]));
  const kbDocNodeId = (id: string) => `kb:${id}`;
  for (const doc of kbDocs) {
    const kbName = kbNameMap.get(doc.kb_id) || '知识库';
    const id = kbDocNodeId(doc.knowledge_id);
    addNode({
      id,
      type: 'kb',
      label: doc.title,
      subtitle: kbName,
      sourceLayer: 'kb',
      href: '/knowledge',
      refId: doc.knowledge_id,
      weight: 3,
    });
    const matchedSp = spaces.find(
      (s) =>
        s.kind !== 'global' &&
        (s.linked_kb_ids.includes(doc.kb_id) ||
          (s.name.length >= 2 && `${doc.title} ${kbName}`.toLowerCase().includes(s.name.toLowerCase())))
    );
    addEdge(id, spaceNodeId(matchedSp ? matchedSp.space_key : 'global'), 'belongs_to');
  }

  // 尝试融合已开启 Wiki 的知识库词条图谱（若引擎未启动静默跳过，绝不报错）
  const wikiKbs = kbs.filter((k) => k.indexing_strategy?.wiki_enabled).slice(0, 3);
  for (const kb of wikiKbs) {
    try {
      const wg = await wkGetWikiGraph(kb.id, { mode: 'overview', limit: 30 });
      const wikiId = (slug: string) => `wiki:${kb.id}:${slug}`;
      for (const wn of wg.nodes || []) {
        addNode({
          id: wikiId(wn.slug),
          type: 'wiki',
          label: wn.title,
          subtitle: `Wiki · ${kb.name}`,
          excerpt: '',
          sourceLayer: 'kb',
          kind: wn.page_type,
          href: '/knowledge',
          refId: wn.slug,
          weight: Math.min(6, 2 + (wn.link_count || 0)),
        });
        addEdge(wikiId(wn.slug), spaceNodeId('global'), 'belongs_to');
      }
      for (const we of wg.edges || []) {
        addEdge(wikiId(we.source), wikiId(we.target), 'wikilink');
      }
    } catch {
      // WeKnora offline or wiki empty
    }
  }

  // 4. 已提炼的核心会话节点
  const sessionNodeId = (id: string) => `session:${id}`;
  const distilledSessions = sessions
    .filter((s) => s.status === 'distilled')
    .slice(0, 18);
  for (const s of distilledSessions) {
    const id = sessionNodeId(s.id);
    addNode({
      id,
      type: 'session',
      label: s.title || s.external_id,
      subtitle: `${s.agent_type} · ${s.message_count} msgs`,
      spaceKey: s.space_key,
      sourceLayer: 'sessions',
      href: '/context/observe?tab=ingest',
      refId: s.id,
      weight: 2,
    });
    addEdge(id, spaceNodeId(s.space_key), 'belongs_to');
  }

  // 5. 湖内长期记忆 & 技能（Skill）节点 + 四源溯源边
  const memNodeId = (id: string) => `mem:${id}`;
  for (const m of memories) {
    const isSkill = m.kind === 'procedure';
    const id = memNodeId(m.id);
    addNode({
      id,
      type: isSkill ? 'skill' : 'memory',
      label: m.text.split('\n')[0].slice(0, 42),
      subtitle: m.why || undefined,
      excerpt: m.text,
      spaceKey: m.space_key,
      sourceLayer: m.source_layer,
      kind: m.kind,
      tags: m.tags,
      refId: m.id,
      weight: m.is_pinned ? 5 : Math.min(5, 2 + Math.floor(m.use_count / 2)),
    });

    addEdge(id, spaceNodeId(m.space_key), 'belongs_to');

    if (m.source_layer === 'notes' && m.source_ref_id) {
      addEdge(id, noteNodeId(m.source_ref_id), 'distilled_from');
    } else if (m.source_layer === 'kb' && m.source_ref_id) {
      addEdge(id, kbDocNodeId(m.source_ref_id), 'distilled_from');
    } else if (m.source_session_id) {
      addEdge(id, sessionNodeId(m.source_session_id), 'distilled_from');
    }
    if (m.promoted_note_id) {
      addEdge(id, noteNodeId(m.promoted_note_id), 'wikilink');
    }
  }

  // 6. 跨源共享标签关联边（限制密度防止图谱变毛线球）
  const tagBuckets = new Map<string, string[]>();
  for (const n of nodes) {
    for (const rawTag of n.tags ?? []) {
      const tag = rawTag.trim().toLowerCase();
      if (!tag || tag.length < 2) continue;
      const arr = tagBuckets.get(tag) ?? [];
      if (arr.length < 6) {
        arr.push(n.id);
        tagBuckets.set(tag, arr);
      }
    }
  }
  for (const ids of tagBuckets.values()) {
    if (ids.length < 2) continue;
    for (let i = 1; i < ids.length; i++) {
      addEdge(ids[0], ids[i], 'shared_tag');
    }
  }

  const byType: Record<ContextGraphNodeType, number> = {
    space: 0,
    memory: 0,
    skill: 0,
    note: 0,
    kb: 0,
    wiki: 0,
    session: 0,
  };
  for (const n of nodes) {
    byType[n.type] = (byType[n.type] || 0) + 1;
  }

  return {
    nodes,
    edges,
    stats: {
      totalNodes: nodes.length,
      totalEdges: edges.length,
      byType,
    },
  };
}
