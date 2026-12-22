import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { callLlmJson } from '@/lib/llm';
import type { BrainMemoryRecord, MemoryKind } from '@/lib/brain/types';
import { getBrainSettings } from '@/lib/brain/settings';
import { getBrainMemory, isFixedMemory, listBrainMemories } from '@/lib/brain/memory-service';
import { deleteFtsMemory, upsertFtsMemory } from '@/lib/brain/fts';
import { enqueueLakeSync } from '@/lib/brain/lake-sync';
import { hasOppositePolarity, jaccardSimilarity, tokenizeBilingual } from '@/lib/brain/strength';

export interface DreamChangeEntry {
  action: 'merge' | 'archive' | 'prune_unreviewed';
  kept_id?: string;
  merged_ids?: string[];
  archived_id?: string;
  previous_statuses: Record<string, string>;
  reason: string;
}

interface DreamLlmResponse {
  merges?: Array<{
    indices: number[];
    merged_text: string;
    merged_why?: string;
    reason?: string;
  }>;
  archives?: Array<{
    index: number;
    reason?: string;
  }>;
}

const DREAM_SYSTEM_PROMPT = `你是 NewMind 第五层「One Brain 个人大脑」的夜间记忆整理器（Dreaming / Tidy）。
我会给你同一归属分组内一组可能重复、高度相似或已过时的记忆条目（带编号 n1, n2...）。

严格规则：
1. 标记为 [FIXED] 的条目是用户亲手编写或置顶锁定的，**绝对禁止修改其内容，也绝对禁止归档它**；如果其他普通条目与 [FIXED] 重复，可以合并到 [FIXED] 条目中（保留 [FIXED] 为主体）。
2. 只有真正表达同一件事的条目才合并；若含义不同、约束相反、或涉及不同数字/端口/技术组件，**绝不合并**。
3. 只有明显过时、自相矛盾或毫无长期价值的临时碎屑才建议归档（archive），宁可保留也不要误删。
4. 如果所有条目都清晰独立、无需整理，直接返回 \`{"merges": [], "archives": []}\`。

请只返回合法 JSON：
{
  "merges": [
    {
      "indices": [1, 2],
      "merged_text": "合并后的精炼表达",
      "merged_why": "合并原因或背景",
      "reason": "为什么要合并"
    }
  ],
  "archives": [
    {
      "index": 3,
      "reason": "过时或冗余的原因"
    }
  ]
}`;

function clusterAlikeMemories(memories: BrainMemoryRecord[]): BrainMemoryRecord[][] {
  const tokenMap = new Map<string, Set<string>>();
  for (const m of memories) {
    tokenMap.set(m.id, tokenizeBilingual(`${m.text} ${m.tags.join(' ')}`));
  }

  const visited = new Set<string>();
  const groups: BrainMemoryRecord[][] = [];

  for (let i = 0; i < memories.length; i++) {
    const a = memories[i];
    if (visited.has(a.id)) continue;
    const group = [a];
    const tokA = tokenMap.get(a.id)!;

    for (let j = i + 1; j < memories.length; j++) {
      if (group.length >= 12) break;
      const b = memories[j];
      if (visited.has(b.id)) continue;
      if (hasOppositePolarity(a.text, b.text)) continue;
      const sim = jaccardSimilarity(tokA, tokenMap.get(b.id)!);
      if (sim >= 0.32) {
        group.push(b);
      }
    }

    if (group.length >= 2) {
      if (group.every((m) => isFixedMemory(m))) continue;
      group.forEach((m) => visited.add(m.id));
      groups.push(group);
    }
  }

  return groups;
}

export async function runBrainDream(): Promise<{
  logId: string;
  mergedCount: number;
  archivedCount: number;
  prunedCount: number;
  summary: string;
}> {
  const db = await getDb();
  const settings = await getBrainSettings();
  const now = new Date();
  const nowIso = now.toISOString();
  const changes: DreamChangeEntry[] = [];

  // 1. 超过 30 天未审核的自动蒸馏候选自动归档
  const cutoff30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const staleCandidates = (await db.all(
    `SELECT id, status FROM brain_memories
     WHERE status = 'candidate' AND is_pinned = 0 AND is_user_edited = 0 AND updated_at < ?`,
    [cutoff30d]
  )) as Array<{ id: string; status: string }>;

  let prunedCount = 0;
  for (const row of staleCandidates) {
    await db.run(
      `UPDATE brain_memories SET status = 'archived', updated_at = ? WHERE id = ?`,
      [nowIso, row.id]
    );
    await deleteFtsMemory(row.id).catch(() => {});
    changes.push({
      action: 'prune_unreviewed',
      archived_id: row.id,
      previous_statuses: { [row.id]: row.status },
      reason: '超过 30 天未审核的自动蒸馏候选记忆已自动归档',
    });
    prunedCount++;
  }

  // 2. 按轻量 project_key 分组聚类整理（通用归 ''，各项目各自聚类避免跨项目误合并）
  const all = await listBrainMemories({ status: 'all', limit: 500 });
  const live = all.filter((m) => m.status === 'active' || m.status === 'candidate');
  const byProject = new Map<string, BrainMemoryRecord[]>();
  for (const m of live) {
    const arr = byProject.get(m.project_key) ?? [];
    arr.push(m);
    byProject.set(m.project_key, arr);
  }

  let mergedCount = 0;
  let archivedCount = 0;

  for (const [projectKey, list] of byProject.entries()) {
    const groups = clusterAlikeMemories(list);
    if (groups.length === 0) continue;

    const indexed: BrainMemoryRecord[] = [];
    const lines: string[] = [];
    for (const grp of groups) {
      if (indexed.length + grp.length > 40) break;
      for (const m of grp) {
        indexed.push(m);
        const idx = indexed.length;
        const fixedTag = isFixedMemory(m) ? '[FIXED] ' : '';
        lines.push(
          `n${idx} | ${m.kind} | ${m.status} | used ${m.use_count}x | ${fixedTag}${m.text}${m.why ? ` — ${m.why}` : ''}`
        );
      }
      lines.push('');
    }

    if (indexed.length < 2) continue;
    const projectName = list[0]?.project_name || (projectKey ? projectKey : '通用');
    const projectRoot = list[0]?.project_root || '';

    let llmRes: DreamLlmResponse;
    try {
      llmRes = await callLlmJson<DreamLlmResponse>({
        systemPrompt: DREAM_SYSTEM_PROMPT,
        userPrompt: `归属分组：${projectName}\n\n候选相似记忆分组：\n${lines.join('\n')}`,
        temperature: 0.15,
        timeoutMs: 60_000,
        modelOverride: settings.distill_model_override || undefined,
        scene: 'brain_distill',
        ledgerCategory: 'dream',
        isManual: false,
      });
    } catch (err) {
      console.warn(`[brain/dream] 分组 ${projectName} 整理失败:`, err);
      continue;
    }

    const touchedIds = new Set<string>();

    for (const merge of llmRes.merges ?? []) {
      const members = (merge.indices ?? [])
        .map((n) => indexed[n - 1])
        .filter((m): m is BrainMemoryRecord => Boolean(m) && !touchedIds.has(m.id));
      if (members.length < 2) continue;

      const fixedMembers = members.filter((m) => isFixedMemory(m));
      if (fixedMembers.length >= 2) continue;

      const prevStatuses: Record<string, string> = {};
      members.forEach((m) => {
        prevStatuses[m.id] = m.status;
        touchedIds.add(m.id);
      });

      const mergedTags = Array.from(new Set(members.flatMap((m) => m.tags))).slice(0, 12);
      const mergedDays = Array.from(new Set(members.flatMap((m) => m.reinforced_days))).slice(-60);
      const totalUses = members.reduce((acc, m) => acc + m.use_count, 0);
      const anyActive = members.some((m) => m.status === 'active');

      let keptId: string;
      if (fixedMembers.length === 1) {
        keptId = fixedMembers[0].id;
        await db.run(
          `UPDATE brain_memories
           SET tags_json = ?, reinforced_days_json = ?, use_count = ?, updated_at = ?
           WHERE id = ?`,
          [JSON.stringify(mergedTags), JSON.stringify(mergedDays), totalUses, nowIso, keptId]
        );
      } else {
        keptId = randomUUID();
        const primaryKind: MemoryKind = members[0].kind;
        const text = (merge.merged_text || members[0].text).trim().slice(0, 1200);
        const why = (merge.merged_why || members[0].why).trim().slice(0, 400);
        await db.run(
          `INSERT INTO brain_memories
           (id, project_key, project_name, project_root, kind, scope, text, why, tags_json,
            origin, status, is_pinned, is_user_edited, use_count, reinforced_days_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'distilled', ?, 0, 0, ?, ?, ?, ?)`,
          [
            keptId,
            projectKey,
            projectKey ? projectName : '',
            projectKey ? projectRoot : '',
            primaryKind,
            projectKey ? 'project' : 'global',
            text,
            why,
            JSON.stringify(mergedTags),
            anyActive ? 'active' : 'candidate',
            totalUses,
            JSON.stringify(mergedDays),
            nowIso,
            nowIso,
          ]
        );
      }

      const keptMem = await getBrainMemory(keptId);
      if (keptMem) {
        await upsertFtsMemory(keptMem).catch(() => {});
        void enqueueLakeSync({ entityType: 'memory', entityId: keptId, op: 'upsert', priority: 2, debounceSec: 5 });
      }

      const supersededIds: string[] = [];
      for (const m of members) {
        if (m.id === keptId) continue;
        await db.run(
          `UPDATE brain_memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?`,
          [keptId, nowIso, m.id]
        );
        await deleteFtsMemory(m.id).catch(() => {});
        void enqueueLakeSync({ entityType: 'memory', entityId: m.id, op: 'soft_delete', priority: 2, debounceSec: 0 });
        supersededIds.push(m.id);
      }

      changes.push({
        action: 'merge',
        kept_id: keptId,
        merged_ids: supersededIds,
        previous_statuses: prevStatuses,
        reason: merge.reason || '夜间整理合并重复记忆',
      });
      mergedCount++;
    }

    for (const arch of llmRes.archives ?? []) {
      const mem = indexed[(arch.index ?? 0) - 1];
      if (!mem || touchedIds.has(mem.id) || isFixedMemory(mem)) continue;
      touchedIds.add(mem.id);
      await db.run(
        `UPDATE brain_memories SET status = 'archived', updated_at = ? WHERE id = ?`,
        [nowIso, mem.id]
      );
      await deleteFtsMemory(mem.id).catch(() => {});
      void enqueueLakeSync({ entityType: 'memory', entityId: mem.id, op: 'soft_delete', priority: 2, debounceSec: 0 });
      changes.push({
        action: 'archive',
        archived_id: mem.id,
        previous_statuses: { [mem.id]: mem.status },
        reason: arch.reason || '夜间整理归档过时记忆',
      });
      archivedCount++;
    }
  }

  const summary =
    changes.length === 0
      ? '记忆库整洁，本次整理未发现需要合并或归档的条目。'
      : `合并 ${mergedCount} 组重复记忆，归档 ${archivedCount} 条过时记忆，清理 ${prunedCount} 条超期未审核候选。`;

  const logId = randomUUID();
  await db.run(
    `INSERT INTO brain_dream_logs (id, summary, changes_json, undone, created_at)
     VALUES (?, ?, ?, 0, ?)`,
    [logId, summary, JSON.stringify(changes), nowIso]
  );
  await db.run(`UPDATE brain_settings SET dream_last_run_at = ?, updated_at = ? WHERE id = 1`, [
    nowIso,
    nowIso,
  ]);

  return { logId, mergedCount, archivedCount, prunedCount, summary };
}

export async function undoLastBrainDream(): Promise<{
  undone: boolean;
  restoredCount: number;
  summary: string;
}> {
  const db = await getDb();
  const latest = (await db.get(
    `SELECT * FROM brain_dream_logs WHERE undone = 0 ORDER BY created_at DESC LIMIT 1`
  )) as { id: string; changes_json: string; summary: string } | undefined;

  if (!latest) {
    return { undone: false, restoredCount: 0, summary: '没有可撤销的整理记录' };
  }

  let changes: DreamChangeEntry[] = [];
  try {
    changes = JSON.parse(latest.changes_json || '[]') as DreamChangeEntry[];
  } catch {}

  const now = new Date().toISOString();
  let restoredCount = 0;

  for (const ch of changes) {
    if (ch.action === 'merge') {
      for (const [memId, prevStatus] of Object.entries(ch.previous_statuses)) {
        await db.run(
          `UPDATE brain_memories SET status = ?, superseded_by = NULL, updated_at = ? WHERE id = ?`,
          [prevStatus, now, memId]
        );
        const restored = await getBrainMemory(memId);
        if (restored) {
          await upsertFtsMemory(restored).catch(() => {});
          if (restored.status === 'active') {
            void enqueueLakeSync({ entityType: 'memory', entityId: memId, op: 'restore', priority: 1, debounceSec: 0 });
          }
        }
        restoredCount++;
      }
      if (ch.kept_id && !ch.previous_statuses[ch.kept_id]) {
        await db.run(
          `DELETE FROM brain_memories WHERE id = ? AND is_user_edited = 0`,
          [ch.kept_id]
        );
        await deleteFtsMemory(ch.kept_id).catch(() => {});
        void enqueueLakeSync({ entityType: 'memory', entityId: ch.kept_id, op: 'hard_delete', priority: 1, debounceSec: 0 });
      }
    } else if (ch.archived_id) {
      const prevStatus = ch.previous_statuses[ch.archived_id] || 'active';
      await db.run(
        `UPDATE brain_memories SET status = ?, updated_at = ? WHERE id = ? AND is_user_edited = 0`,
        [prevStatus, now, ch.archived_id]
      );
      const restored = await getBrainMemory(ch.archived_id);
      if (restored) {
        await upsertFtsMemory(restored).catch(() => {});
        if (restored.status === 'active') {
          void enqueueLakeSync({ entityType: 'memory', entityId: ch.archived_id, op: 'restore', priority: 1, debounceSec: 0 });
        }
      }
      restoredCount++;
    }
  }

  await db.run(`UPDATE brain_dream_logs SET undone = 1 WHERE id = ?`, [latest.id]);

  return {
    undone: true,
    restoredCount,
    summary: `已撤销最近一次整理，恢复 ${restoredCount} 条记忆原状态`,
  };
}

export async function getLatestDreamLog(): Promise<{
  id: string;
  summary: string;
  undone: boolean;
  created_at: string;
  change_count: number;
} | null> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT * FROM brain_dream_logs ORDER BY created_at DESC LIMIT 1`
  )) as
    | { id: string; summary: string; changes_json: string; undone: number; created_at: string }
    | undefined;
  if (!row) return null;
  let count = 0;
  try {
    const arr = JSON.parse(row.changes_json || '[]');
    if (Array.isArray(arr)) count = arr.length;
  } catch {}
  return {
    id: row.id,
    summary: row.summary,
    undone: Boolean(row.undone),
    created_at: row.created_at,
    change_count: count,
  };
}
