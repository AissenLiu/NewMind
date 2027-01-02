import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';
import type { BrainLayer } from '@/lib/brain/types';
import { listBrainProjects } from '@/lib/brain/sessions/project';
import { getCurrentMcpOrigin } from '@/lib/mcp/client-context';

export function buildOpenUrl(pathWithQuery: string, origin?: string): string {
  const base = (origin || getCurrentMcpOrigin()).replace(/\/+$/, '');
  return `${base}${pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`}`;
}

export function normalizeDatePrefix(raw?: string | null): string {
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

export function inDateRange(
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

export const LAYER_LABELS: Record<BrainLayer, string> = {
  tasks: '待办',
  notes: '笔记',
  kb: '知识库',
  sessions: 'AI 对话',
  ideas: '灵感白板',
};

export const ALL_LAYERS: BrainLayer[] = ['sessions', 'notes', 'kb', 'tasks', 'ideas'];

export type IntentHint =
  | 'working_state'
  | 'procedural'
  | 'external_doc'
  | 'personal_note'
  | 'idea_board'
  | 'session_trace'
  | 'balanced';

export function detectIntentHint(query: string): IntentHint {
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

export async function resolveMatchedProject(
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

export function recencyFactor(iso?: string | null, halfLifeDays = 90): number {
  if (!iso) return 0.5;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 0.5;
  const days = Math.max(0, (Date.now() - ts) / (24 * 60 * 60 * 1000));
  return Math.exp(-days / halfLifeDays);
}

export async function raceTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: boolean; value?: T }> {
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

export async function getSyncedBindingCounts(): Promise<Record<string, number>> {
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
