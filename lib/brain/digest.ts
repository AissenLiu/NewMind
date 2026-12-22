import fs from 'node:fs/promises';
import path from 'node:path';
import { getDb } from '@/lib/db';
import {
  MEMORY_KIND_META,
  type BrainMemoryRecord,
  type DigestTargetConfig,
} from '@/lib/brain/types';
import {
  DIGEST_END_MARKER,
  DIGEST_START_MARKER,
  getBrainSettings,
} from '@/lib/brain/settings';
import { listBrainMemories, listBrainSpaces } from '@/lib/brain/memory-service';
import { spaceExistsOnThisMachine } from '@/lib/brain/sessions/project';

function rankMemoriesForDigest(memories: BrainMemoryRecord[]): BrainMemoryRecord[] {
  return [...memories].sort((a, b) => {
    // 1. Pinned first
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
    // 2. Kind rank (profile -> rule -> preference -> procedure -> fact -> reference -> episode)
    const rankDiff = MEMORY_KIND_META[a.kind].rank - MEMORY_KIND_META[b.kind].rank;
    if (rankDiff !== 0) return rankDiff;
    // 3. 30-day half-life reinforcement strength
    if (Math.abs(b.strength - a.strength) > 0.01) return b.strength - a.strength;
    // 4. Latest updated
    return b.updated_at.localeCompare(a.updated_at);
  });
}

function formatMemoryLine(mem: BrainMemoryRecord, includeWhy: boolean): string {
  const kindTag = MEMORY_KIND_META[mem.kind].shortLabel;
  const lines = mem.text.split('\n');
  const firstLine = `- [${kindTag}] ${lines[0]}${includeWhy && mem.why ? `（原因：${mem.why}）` : ''}`;
  if (lines.length === 1) return firstLine;
  const rest = lines.slice(1).map((l) => `  ${l}`).join('\n');
  return `${firstLine}\n${rest}`;
}

export async function renderBrainDigest(options?: {
  budgetChars?: number;
  includeWhy?: boolean;
}): Promise<{
  markdown: string;
  charCount: number;
  budgetChars: number;
  includedCount: number;
  totalActiveCount: number;
}> {
  const settings = await getBrainSettings();
  const budgetChars = options?.budgetChars ?? settings.digest_budget_chars;
  const includeWhy = options?.includeWhy ?? settings.digest_include_why;

  const [spaces, activeMemories] = await Promise.all([
    listBrainSpaces(),
    listBrainMemories({ status: 'active', limit: 400 }),
  ]);

  // Filter project spaces whose recorded root directories exist on this machine
  const localSpaces = [];
  for (const sp of spaces) {
    if (sp.kind === 'global' || sp.kind === 'domain') {
      localSpaces.push(sp);
    } else if (await spaceExistsOnThisMachine(sp.root_paths)) {
      localSpaces.push(sp);
    }
  }
  const allowedSpaceKeys = new Set(localSpaces.map((s) => s.space_key));
  const spaceNameMap = new Map(localSpaces.map((s) => [s.space_key, s.name]));

  const globalMemories = rankMemoriesForDigest(
    activeMemories.filter((m) => m.space_key === 'global')
  );
  const projectMemories = rankMemoriesForDigest(
    activeMemories.filter((m) => m.space_key !== 'global' && allowedSpaceKeys.has(m.space_key))
  );

  const header = [
    '## Personal Context Digest (NewMind Brain)',
    '',
    '> 以下是由本地 NewMind 中枢大脑编译的高价值个人上下文摘要。',
    '> 若某条记忆与当前项目仓库内的文档或指令文件（如 `AGENTS.md` / `CLAUDE.md` / 代码本身）冲突，以项目文件为准。',
    '> 此摘要受篇幅预算限制，涉及完整历史经验、双链笔记、本地知识库文档或今日待办时，请优先调用 `recall_context` 工具（可留空由中枢自动路由，或指定 `layers` 精准查询某层）。',
    '',
  ].join('\n');

  const sections: string[] = [header];
  let currentLen = header.length;
  let includedCount = 0;

  // 1. Global self & rules
  if (globalMemories.length > 0) {
    const secTitle = '### 全局自我与通用原则\n';
    const secLines: string[] = [];
    for (const mem of globalMemories) {
      const line = formatMemoryLine(mem, includeWhy);
      const addedLen = (secLines.length === 0 ? secTitle.length : 0) + line.length + 1;
      if (currentLen + addedLen > budgetChars) continue;
      secLines.push(line);
      currentLen += addedLen;
      includedCount++;
    }
    if (secLines.length > 0) {
      sections.push(`${secTitle}${secLines.join('\n')}\n`);
    }
  }

  // 2. Local project spaces grouped cleanly
  const byProject = new Map<string, BrainMemoryRecord[]>();
  for (const mem of projectMemories) {
    const arr = byProject.get(mem.space_key) ?? [];
    arr.push(mem);
    byProject.set(mem.space_key, arr);
  }

  for (const [spaceKey, list] of byProject.entries()) {
    const name = spaceNameMap.get(spaceKey) || spaceKey.replace(/^project:/, '');
    const secTitle = `### 项目空间：${name}\n`;
    const secLines: string[] = [];
    for (const mem of list) {
      const line = formatMemoryLine(mem, includeWhy);
      const addedLen = (secLines.length === 0 ? secTitle.length : 0) + line.length + 1;
      if (currentLen + addedLen > budgetChars) continue;
      secLines.push(line);
      currentLen += addedLen;
      includedCount++;
    }
    if (secLines.length > 0) {
      sections.push(`${secTitle}${secLines.join('\n')}\n`);
    }
  }

  const markdown = sections.join('\n').trim();
  return {
    markdown,
    charCount: markdown.length,
    budgetChars,
    includedCount,
    totalActiveCount: activeMemories.length,
  };
}

function spliceFencedBlock(existingContent: string, blockContent: string | null): string {
  const startIdx = existingContent.indexOf(DIGEST_START_MARKER);
  const endIdx = existingContent.indexOf(DIGEST_END_MARKER);

  const fenced = blockContent
    ? `${DIGEST_START_MARKER}\n${blockContent}\n${DIGEST_END_MARKER}`
    : '';

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx).replace(/\s+$/, '');
    const after = existingContent.slice(endIdx + DIGEST_END_MARKER.length).replace(/^\s+/, '');
    return [before, fenced, after].filter(Boolean).join('\n\n') + (before || fenced || after ? '\n' : '');
  }

  if (!fenced) return existingContent;
  const trimmed = existingContent.trimEnd();
  return trimmed ? `${trimmed}\n\n${fenced}\n` : `${fenced}\n`;
}

async function writeFileAtomically(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.newmind.tmp.${Date.now()}`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, filePath);
}

/**
 * 将 Digest 安全同步到所有已勾选的外部 Agent 指令文件（未勾选的若曾注入则自动无痕清除围栏块）。
 */
export async function publishBrainDigest(overrideTargets?: DigestTargetConfig[]): Promise<{
  digest: Awaited<ReturnType<typeof renderBrainDigest>>;
  results: Array<{
    id: string;
    label: string;
    filePath: string;
    action: 'synced' | 'removed' | 'skipped' | 'error';
    error?: string;
  }>;
}> {
  const settings = await getBrainSettings();
  const targets = overrideTargets ?? settings.digest_targets;
  const digest = await renderBrainDigest();
  const results: Array<{
    id: string;
    label: string;
    filePath: string;
    action: 'synced' | 'removed' | 'skipped' | 'error';
    error?: string;
  }> = [];

  for (const target of targets) {
    try {
      let existing = '';
      let existed = true;
      try {
        existing = await fs.readFile(target.filePath, 'utf8');
      } catch {
        existed = false;
      }

      if (target.enabled) {
        const next = spliceFencedBlock(existing, digest.markdown);
        await writeFileAtomically(target.filePath, next);
        results.push({
          id: target.id,
          label: target.label,
          filePath: target.filePath,
          action: 'synced',
        });
      } else if (
        existed &&
        existing.includes(DIGEST_START_MARKER) &&
        existing.includes(DIGEST_END_MARKER)
      ) {
        const cleaned = spliceFencedBlock(existing, null);
        await writeFileAtomically(target.filePath, cleaned);
        results.push({
          id: target.id,
          label: target.label,
          filePath: target.filePath,
          action: 'removed',
        });
      } else {
        results.push({
          id: target.id,
          label: target.label,
          filePath: target.filePath,
          action: 'skipped',
        });
      }
    } catch (err) {
      results.push({
        id: target.id,
        label: target.label,
        filePath: target.filePath,
        action: 'error',
        error: err instanceof Error ? err.message : '写入失败',
      });
    }
  }

  const db = await getDb();
  const now = new Date().toISOString();
  await db.run(
    `UPDATE brain_settings SET digest_last_published_at = ?, updated_at = ? WHERE id = 1`,
    [now, now]
  );

  return { digest, results };
}
