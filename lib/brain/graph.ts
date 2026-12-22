import { getDb } from '@/lib/db';
import { listNotes } from '@/lib/services/notes';
import { listBrainMemories, listBrainProjects } from '@/lib/brain/memory-service';
import { listAgentSessions } from '@/lib/brain/sessions/scanner';
import { listEnrichedKnowledgeBases } from '@/lib/weknora/service';
import { getKbSettings } from '@/lib/weknora/settings';
import { wkGetWikiGraph } from '@/lib/weknora/client';

export type ContextGraphNodeType =
  | 'project'
  | 'memory'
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
  projectKey?: string;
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
 * 构建 One Brain 全脑知识图谱：
 * 统一连接「个人大脑核心 · 活跃项目聚类 · 长期记忆 · L2 双链笔记 · L3 资料库 · L5 个人百科 · AI 会话」。
 */
export async function buildContextLakeGraph(options?: {
  projectKey?: string;
}): Promise<ContextGraphResponse> {
  const db = await getDb();
  const filterProject =
    options?.projectKey && options.projectKey !== 'all' ? options.projectKey : undefined;

  const [projects, memories, notes, noteLinks, kbDocs, sessions, kbs, kbSettings] =
    await Promise.all([
      listBrainProjects(),
      listBrainMemories({ status: 'active', projectKey: filterProject, limit: 140 }),
      listNotes({ limit: 80 }),
      // 修复原 Bug：note_links 真实列名为 source_id（非 source_note_id）
      db
        .all<Array<{ source_id: string; target_title: string }>>(
          `SELECT source_id, target_title FROM note_links LIMIT 300`
        )
        .catch(() => []),
      // 修复原 Bug：kb_document_meta 现已补齐 title / updated_at 列
      db
        .all<Array<{ knowledge_id: string; kb_id: string; title: string }>>(
          `SELECT knowledge_id, kb_id, title FROM kb_document_meta WHERE title <> '' ORDER BY updated_at DESC LIMIT 50`
        )
        .catch(() => []),
      listAgentSessions({ projectKey: filterProject, limit: 40 }),
      listEnrichedKnowledgeBases().catch(() => []),
      getKbSettings().catch(() => null),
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
    const key =
      source < target ? `${source}|${target}|${relation}` : `${target}|${source}|${relation}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ source, target, relation });
  };

  // 1. One Brain 核心枢纽 + 轻量项目聚类节点
  const GLOBAL_HUB_ID = 'project:__global__';
  const projectNodeId = (projectKey: string) =>
    projectKey ? `project:${projectKey}` : GLOBAL_HUB_ID;

  addNode({
    id: GLOBAL_HUB_ID,
    type: 'project',
    label: '个人大脑（通用）',
    subtitle: '跨项目通用的个人画像、红线规则与偏好',
    projectKey: '',
    weight: 10,
  });

  for (const proj of projects) {
    if (filterProject && filterProject !== 'global' && proj.project_key !== filterProject) continue;
    addNode({
      id: projectNodeId(proj.project_key),
      type: 'project',
      label: proj.name,
      subtitle: proj.project_key.replace(/^dir:/, ''),
      projectKey: proj.project_key,
      weight: Math.min(8, 4 + Math.floor(proj.memory_count / 3)),
    });
    addEdge(projectNodeId(proj.project_key), GLOBAL_HUB_ID, 'belongs_to');
  }

  // 2. L2 双链笔记节点 + 双向链接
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
    const lowerTitle = `${n.title} ${n.tags.join(' ')}`.toLowerCase();
    const matchedProj = projects.find(
      (p) => p.name.length >= 2 && lowerTitle.includes(p.name.toLowerCase())
    );
    addEdge(id, projectNodeId(matchedProj ? matchedProj.project_key : ''), 'belongs_to');
  }

  for (const link of noteLinks) {
    const src = noteNodeId(link.source_id);
    const dst = noteByTitle.get((link.target_title || '').trim().toLowerCase());
    if (dst) addEdge(src, dst, 'wikilink');
  }

  // 3. L3 外部资料文档节点
  const kbNameMap = new Map(kbs.map((k) => [k.id, k.name]));
  const kbDocNodeId = (id: string) => `kb:${id}`;
  for (const doc of kbDocs) {
    const kbName = kbNameMap.get(doc.kb_id) || '资料库';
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
    const matchedProj = projects.find(
      (p) =>
        p.name.length >= 2 && `${doc.title} ${kbName}`.toLowerCase().includes(p.name.toLowerCase())
    );
    addEdge(id, projectNodeId(matchedProj ? matchedProj.project_key : ''), 'belongs_to');
  }

  // 4. L5 个人百科词条（sys:l5_wiki 若已编译且 WeKnora 在线则自动融合）
  if (kbSettings?.sysWikiKbId) {
    try {
      const wg = await wkGetWikiGraph(kbSettings.sysWikiKbId, { mode: 'overview', limit: 40 });
      const wikiId = (slug: string) => `wiki:${kbSettings.sysWikiKbId}:${slug}`;
      for (const wn of wg.nodes || []) {
        addNode({
          id: wikiId(wn.slug),
          type: 'wiki',
          label: wn.title,
          subtitle: '个人百科',
          sourceLayer: 'brain',
          kind: wn.page_type,
          href: '/context/memory?view=wiki',
          refId: wn.slug,
          weight: Math.min(6, 2 + (wn.link_count || 0)),
        });
        addEdge(wikiId(wn.slug), GLOBAL_HUB_ID, 'belongs_to');
      }
      for (const we of wg.edges || []) {
        addEdge(wikiId(we.source), wikiId(we.target), 'wikilink');
      }
    } catch {
      // WeKnora offline or wiki empty
    }
  }

  // 5. 已提炼的核心 AI 会话节点
  const sessionNodeId = (id: string) => `session:${id}`;
  const distilledSessions = sessions.filter((s) => s.status === 'distilled').slice(0, 18);
  for (const s of distilledSessions) {
    const id = sessionNodeId(s.id);
    addNode({
      id,
      type: 'session',
      label: s.title || s.external_id,
      subtitle: `${s.agent_type} · ${s.message_count} msgs`,
      excerpt: s.summary_text || undefined,
      projectKey: s.project_key,
      sourceLayer: 'sessions',
      href: '/context/observe?tab=ingest',
      refId: s.id,
      weight: 2,
    });
    addEdge(id, projectNodeId(s.project_key), 'belongs_to');
  }

  // 6. L5 长期原子记忆节点 + 四源溯源边
  const memNodeId = (id: string) => `mem:${id}`;
  for (const m of memories) {
    const id = memNodeId(m.id);
    addNode({
      id,
      type: 'memory',
      label: m.text.split('\n')[0].slice(0, 42),
      subtitle: m.why || undefined,
      excerpt: m.text,
      projectKey: m.project_key,
      sourceLayer: m.source_layer,
      kind: m.kind,
      tags: m.tags,
      refId: m.id,
      weight: m.is_pinned ? 5 : Math.min(5, 2 + Math.floor(m.use_count / 2)),
    });

    addEdge(id, projectNodeId(m.project_key), 'belongs_to');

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

  // 7. 跨源共享标签关联边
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
    project: 0,
    memory: 0,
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
