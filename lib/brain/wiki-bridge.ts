import { createHash } from 'node:crypto';
import { getDb } from '@/lib/db';
import { listBrainMemories, listBrainProjects } from '@/lib/brain/memory-service';
import { getBrainSettings } from '@/lib/brain/settings';
import { redactForExternalLlm } from '@/lib/brain/privacy';
import { ensureSystemKb } from '@/lib/brain/lake-sync';
import { recordTokenUsage } from '@/lib/brain/ledger';
import { resolveModelForScene } from '@/lib/models/registry';
import { createNote } from '@/lib/services/notes';
import { getKbSettings } from '@/lib/weknora/settings';
import {
  wkCreateManualKnowledge,
  wkGetWikiGraph,
  wkGetWikiPage,
  wkGetWikiStats,
  wkListWikiPages,
  wkListWikiRevisions,
  wkRevertWikiPage,
  wkSearchWikiPages,
  wkUpdateManualKnowledge,
} from '@/lib/weknora/client';
import type {
  WeKnoraWikiGraphData,
  WeKnoraWikiPage,
  WeKnoraWikiPageRevision,
  WeKnoraWikiStats,
} from '@/lib/weknora/types';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

interface SnapshotDoc {
  entityId: string;
  title: string;
  markdown: string;
  contentHash: string;
}

/**
 * 构建 One Brain 分篇增量快照：
 * - `__wiki_global__.md`：通用个人画像、核心红线规则、常用习惯、全局复盘与高价值方法论
 * - `__wiki_proj_<key>__.md`：每个活跃项目 1 篇精炼快照（记忆 + 最近会话摘要）
 * 仅变更篇章触发 WeKnora 增量更新，大幅节省 Auto-Wiki 编译耗时与 Token。
 */
async function buildPersonalWikiSnapshots(projectKeyFilter?: string): Promise<SnapshotDoc[]> {
  const [memories, projects, settings, chatSpec] = await Promise.all([
    listBrainMemories({ status: 'active', limit: 500 }),
    listBrainProjects(),
    getBrainSettings(),
    resolveModelForScene('kb_wiki_chat'),
  ]);
  const db = await getDb();
  const isLocal = Boolean(chatSpec?.isLocal);

  const safeText = (raw: string) =>
    redactForExternalLlm(raw, {
      enabled: settings.privacy_redact_enabled,
      rules: settings.privacy_rules,
      isLocalModel: isLocal,
    }).text;

  const docs: SnapshotDoc[] = [];

  // 1. 通用全局快照
  if (!projectKeyFilter || projectKeyFilter === 'global') {
    const globalMems = memories.filter(
      (m) => m.project_key === '' && (isLocal || m.privacy_level !== 'local_only')
    );
    if (globalMems.length > 0) {
      const grouped = new Map<string, typeof globalMems>();
      for (const m of globalMems) {
        const list = grouped.get(m.kind) ?? [];
        list.push(m);
        grouped.set(m.kind, list);
      }
      const sections: string[] = [
        '# 个人通用大脑与核心原则',
        '',
        '> 由 NewMind One Brain 自动聚合，包含个人画像、跨项目红线规则、工作偏好与通用方法论。',
        '',
      ];
      const kindTitles: Record<string, string> = {
        profile: '个人画像',
        rule: '长期红线与规范',
        preference: '协作与编码偏好',
        procedure: '高频稳定流程',
        episode: '关键决策与经验复盘',
        fact: '通用事实与背景',
        reference: '核心索引入口',
      };
      for (const [kind, label] of Object.entries(kindTitles)) {
        const list = grouped.get(kind);
        if (!list || list.length === 0) continue;
        sections.push(`## ${label}`);
        for (const m of list.slice(0, 40)) {
          sections.push(`- ${m.is_pinned ? '[核心] ' : ''}${m.text}${m.why ? `（背景：${m.why}）` : ''}`);
        }
        sections.push('');
      }
      const md = safeText(sections.join('\n'));
      docs.push({
        entityId: 'wiki:global',
        title: '__wiki_global__.md',
        markdown: md,
        contentHash: sha256(md),
      });
    }
  }

  // 2. 按活跃项目分篇快照（每项目 ≥ 2 条记忆才生成独立篇章，防止碎片噪声）
  const activeProjects = projects.filter((p) => p.project_key !== 'global');
  for (const proj of activeProjects) {
    if (projectKeyFilter && projectKeyFilter !== proj.project_key) continue;
    const projMems = memories.filter(
      (m) => m.project_key === proj.project_key && (isLocal || m.privacy_level !== 'local_only')
    );
    if (projMems.length < 2) continue;

    const sessRows = (await db.all(
      `SELECT title, summary_text, session_updated_at FROM agent_sessions
       WHERE project_key = ? AND length(trim(summary_text)) > 0
       ORDER BY session_updated_at DESC LIMIT 8`,
      [proj.project_key]
    )) as Array<{ title: string; summary_text: string; session_updated_at: string }>;

    const sections: string[] = [
      `# 项目百科：${proj.name}`,
      '',
      `- 项目标识：\`${proj.project_key}\``,
      `- 活跃记忆数：${projMems.length}`,
      '',
      '## 核心规范、事实与架构决策',
    ];
    for (const m of projMems.slice(0, 60)) {
      sections.push(`- [${m.kind}] ${m.text}${m.why ? `（${m.why}）` : ''}`);
    }
    if (sessRows.length > 0) {
      sections.push('', '## 近期关键开发会话摘要');
      for (const s of sessRows) {
        sections.push(`### ${s.title || '会话记录'} (${(s.session_updated_at || '').slice(0, 10)})`);
        sections.push(s.summary_text);
        sections.push('');
      }
    }

    const md = safeText(sections.join('\n'));
    const safeSlug = proj.project_key.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
    docs.push({
      entityId: `wiki:proj:${proj.project_key}`,
      title: `__wiki_proj_${safeSlug}__.md`,
      markdown: md,
      contentHash: sha256(md),
    });
  }

  return docs;
}

/**
 * 增量编译/刷新 L5 统一个人百科（`sys:l5_wiki`）：
 * 仅对 `content_hash` 发生变化的篇章推送更新，避免全量重编译烧 Token。
 */
export async function syncPersonalWikiSnapshots(options?: {
  force?: boolean;
  projectKey?: string;
}): Promise<{
  kbId: string;
  totalSnapshots: number;
  updatedSnapshots: number;
  skippedSnapshots: number;
}> {
  const kbId = await ensureSystemKb('system_wiki');
  const snapshots = await buildPersonalWikiSnapshots(options?.projectKey);
  const db = await getDb();
  const chatSpec = await resolveModelForScene('kb_wiki_chat');
  const nowIso = new Date().toISOString();

  let updatedSnapshots = 0;
  let skippedSnapshots = 0;

  for (const snap of snapshots) {
    const existing = (await db.get(
      `SELECT weknora_kb_id, weknora_knowledge_id, content_hash
       FROM brain_index_bindings
       WHERE entity_type = 'wiki_snapshot' AND entity_id = ?`,
      [snap.entityId]
    )) as
      | { weknora_kb_id: string; weknora_knowledge_id: string; content_hash: string }
      | undefined;

    if (
      !options?.force &&
      existing &&
      existing.weknora_kb_id === kbId &&
      existing.content_hash === snap.contentHash
    ) {
      skippedSnapshots++;
      continue;
    }

    let knowledgeId = existing?.weknora_knowledge_id || '';
    if (knowledgeId && existing?.weknora_kb_id === kbId) {
      try {
        await wkUpdateManualKnowledge(knowledgeId, {
          title: snap.title,
          content: snap.markdown,
        });
      } catch {
        const created = await wkCreateManualKnowledge(kbId, {
          title: snap.title,
          content: snap.markdown,
        });
        knowledgeId = created.id;
      }
    } else {
      const created = await wkCreateManualKnowledge(kbId, {
        title: snap.title,
        content: snap.markdown,
      });
      knowledgeId = created.id;
    }

    await db.run(
      `INSERT INTO brain_index_bindings (
        entity_type, entity_id, kb_role, weknora_kb_id, weknora_knowledge_id,
        content_hash, sync_state, soft_deleted_at, synced_at
      ) VALUES ('wiki_snapshot', ?, 'system_wiki', ?, ?, ?, 'synced', NULL, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        weknora_kb_id = excluded.weknora_kb_id,
        weknora_knowledge_id = excluded.weknora_knowledge_id,
        content_hash = excluded.content_hash,
        sync_state = 'synced',
        soft_deleted_at = NULL,
        synced_at = excluded.synced_at`,
      [snap.entityId, kbId, knowledgeId, snap.contentHash, nowIso]
    );

    void recordTokenUsage({
      category: 'wiki',
      modelName: chatSpec?.model || '',
      isLocalModel: Boolean(chatSpec?.isLocal),
      embedChars: snap.markdown.length,
    });

    updatedSnapshots++;
  }

  return {
    kbId,
    totalSnapshots: snapshots.length,
    updatedSnapshots,
    skippedSnapshots,
  };
}

export async function getPersonalWikiOverview(searchQuery?: string): Promise<{
  kbId: string;
  initialized: boolean;
  stats: WeKnoraWikiStats | null;
  pages: WeKnoraWikiPage[];
  snapshotsCount: number;
  lastSyncedAt: string | null;
}> {
  const [kbSettings, db] = await Promise.all([getKbSettings(), getDb()]);
  const kbId = kbSettings.sysWikiKbId;

  const snapMeta = (await db.get(
    `SELECT COUNT(*) AS c, MAX(synced_at) AS last_at
     FROM brain_index_bindings
     WHERE entity_type = 'wiki_snapshot' AND sync_state = 'synced'`
  )) as { c?: number; last_at?: string | null } | undefined;

  if (!kbId) {
    return {
      kbId: '',
      initialized: false,
      stats: null,
      pages: [],
      snapshotsCount: Number(snapMeta?.c ?? 0),
      lastSyncedAt: snapMeta?.last_at ?? null,
    };
  }

  try {
    const [stats, pagesRes] = await Promise.all([
      wkGetWikiStats(kbId).catch(() => null),
      searchQuery && searchQuery.trim()
        ? wkSearchWikiPages(kbId, searchQuery.trim(), 40).catch(() => [] as WeKnoraWikiPage[])
        : wkListWikiPages(kbId, { page: 1, pageSize: 100 })
            .then((r) => r.pages ?? [])
            .catch(() => [] as WeKnoraWikiPage[]),
    ]);

    return {
      kbId,
      initialized: true,
      stats,
      pages: pagesRes,
      snapshotsCount: Number(snapMeta?.c ?? 0),
      lastSyncedAt: snapMeta?.last_at ?? null,
    };
  } catch {
    return {
      kbId,
      initialized: false,
      stats: null,
      pages: [],
      snapshotsCount: Number(snapMeta?.c ?? 0),
      lastSyncedAt: snapMeta?.last_at ?? null,
    };
  }
}

export async function getPersonalWikiPageDetail(slug: string): Promise<{
  kbId: string;
  page: WeKnoraWikiPage | null;
  revisions: WeKnoraWikiPageRevision[];
}> {
  const kbSettings = await getKbSettings();
  const kbId = kbSettings.sysWikiKbId;
  if (!kbId) return { kbId: '', page: null, revisions: [] };

  const [page, revRes] = await Promise.all([
    wkGetWikiPage(kbId, slug).catch(() => null),
    wkListWikiRevisions(kbId, slug)
      .then((r) => r.revisions ?? [])
      .catch(() => [] as WeKnoraWikiPageRevision[]),
  ]);
  return { kbId, page, revisions: revRes };
}

export async function getPersonalWikiGraph(): Promise<WeKnoraWikiGraphData | null> {
  const kbSettings = await getKbSettings();
  if (!kbSettings.sysWikiKbId) return null;
  return wkGetWikiGraph(kbSettings.sysWikiKbId).catch(() => null);
}

export async function revertPersonalWikiPage(slug: string, version: number): Promise<WeKnoraWikiPage> {
  const kbSettings = await getKbSettings();
  if (!kbSettings.sysWikiKbId) {
    throw new Error('个人百科尚未初始化');
  }
  return wkRevertWikiPage(kbSettings.sysWikiKbId, slug, version);
}

/**
 * 单向「采纳为 L2 笔记」：绝不覆盖用户手写笔记，而是新建一篇带 `#个人百科` 标签的独立笔记。
 */
export async function adoptWikiPageToNote(slug: string): Promise<{
  noteId: string;
  title: string;
}> {
  const kbSettings = await getKbSettings();
  if (!kbSettings.sysWikiKbId) {
    throw new Error('个人百科尚未初始化');
  }
  const page = await wkGetWikiPage(kbSettings.sysWikiKbId, slug);
  if (!page) {
    throw new Error('未找到对应的个人百科词条');
  }

  const title = `百科 · ${page.title}`;
  const content = [
    `> 采纳自 NewMind 个人百科（词条 \`${page.slug}\`，版本 v${page.version ?? 1}）`,
    '#个人百科',
    '',
    page.content || '',
  ].join('\n');

  const created = await createNote({ title, content });
  return { noteId: created.id, title: created.title };
}
