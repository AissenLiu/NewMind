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
import { listBrainMemories, listBrainProjects } from '@/lib/brain/memory-service';
import { projectRootExistsOnThisMachine } from '@/lib/brain/sessions/project';

function rankMemoriesForDigest(memories: BrainMemoryRecord[]): BrainMemoryRecord[] {
  return [...memories].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
    const rankDiff = MEMORY_KIND_META[a.kind].rank - MEMORY_KIND_META[b.kind].rank;
    if (rankDiff !== 0) return rankDiff;
    if (Math.abs(b.strength - a.strength) > 0.01) return b.strength - a.strength;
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

  const [projects, activeMemories] = await Promise.all([
    listBrainProjects(),
    listBrainMemories({ status: 'active', limit: 400 }),
  ]);

  // 过滤本机存在的活跃项目，避免异机旧项目污染当前电脑的指令文件
  const localProjectKeys = new Set<string>();
  const projectNameMap = new Map<string, string>();
  for (const proj of projects) {
    if (await projectRootExistsOnThisMachine(proj.root_paths)) {
      localProjectKeys.add(proj.project_key);
      projectNameMap.set(proj.project_key, proj.name);
    }
  }

  const globalMemories = rankMemoriesForDigest(
    activeMemories.filter((m) => m.project_key === '')
  );
  const projectMemories = rankMemoriesForDigest(
    activeMemories.filter((m) => m.project_key !== '' && localProjectKeys.has(m.project_key))
  );

  const header = [
    '## Personal Context Digest (NewMind Brain)',
    '',
    '> 以下是由本地 NewMind 个人大脑编译的高价值上下文摘要。',
    '> 若某条记忆与当前项目仓库内的文档或指令文件（如 `AGENTS.md` / `CLAUDE.md` / 代码本身）冲突，以项目文件为准。',
    '> 此摘要受篇幅预算限制，涉及完整历史经验、双链笔记、本地资料库或今日待办时，请优先调用 `recall_context` 工具。',
    '',
  ].join('\n');

  const sections: string[] = [header];
  let currentLen = header.length;
  let includedCount = 0;

  if (globalMemories.length > 0) {
    const secTitle = '### 通用自我与原则\n';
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

  const byProject = new Map<string, BrainMemoryRecord[]>();
  for (const mem of projectMemories) {
    const arr = byProject.get(mem.project_key) ?? [];
    arr.push(mem);
    byProject.set(mem.project_key, arr);
  }

  for (const [projKey, list] of byProject.entries()) {
    const name = projectNameMap.get(projKey) || list[0]?.project_name || projKey;
    const secTitle = `### 项目：${name}\n`;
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
