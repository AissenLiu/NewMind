/**
 * 资料新鲜度评估与双语分词工具（英文词元 + 中文 2-gram）。
 */

import type { BrainLayer, FreshnessInfo } from '@/lib/brain/types';
import { parseTaskGroupDate, toDateInputValue } from '@/lib/taskDates';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 评估任意数据源（笔记、知识库文档、待办、AI 对话）的新鲜度，供 recall_context 返回体透出。
 */
export function evaluateLayerFreshness(params: {
  layer: BrainLayer;
  updatedAt?: string | null;
  taskDate?: string | null;
  taskCompleted?: boolean;
  now?: Date;
}): FreshnessInfo {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const ts = params.updatedAt ? Date.parse(params.updatedAt) : NaN;
  const ageDays = Number.isNaN(ts) ? 0 : Math.max(0, Math.floor((nowMs - ts) / MS_PER_DAY));

  if (params.layer === 'tasks') {
    const today = todayDateKey(now);
    if (params.taskCompleted) {
      return {
        status: ageDays >= 7 ? 'stale' : 'aging',
        age_days: ageDays,
        half_life_days: 7,
        warning: '该待办已完成，仅作历史参考',
      };
    }
    const parsedTaskDate = params.taskDate ? parseTaskGroupDate(params.taskDate, now) : null;
    const normalizedTaskDate = parsedTaskDate ? toDateInputValue(parsedTaskDate) : null;
    if (normalizedTaskDate && normalizedTaskDate < today) {
      return {
        status: 'aging',
        age_days: ageDays,
        half_life_days: 14,
        warning: `计划日期（${params.taskDate}）已逾期，需确认当前状态`,
      };
    }
    return { status: 'fresh', age_days: ageDays, half_life_days: 14 };
  }

  const thresholds: Record<
    Exclude<BrainLayer, 'tasks'>,
    { halfLifeDays: number; agingDays: number; staleDays: number }
  > = {
    notes: { halfLifeDays: 60, agingDays: 60, staleDays: 180 },
    kb: { halfLifeDays: 90, agingDays: 90, staleDays: 270 },
    sessions: { halfLifeDays: 21, agingDays: 21, staleDays: 60 },
    ideas: { halfLifeDays: 60, agingDays: 60, staleDays: 180 },
  };
  const cfg = thresholds[params.layer];

  const layerNoun =
    params.layer === 'notes'
      ? '笔记'
      : params.layer === 'kb'
      ? '文档'
      : params.layer === 'ideas'
      ? '白板'
      : '对话';

  if (ageDays >= cfg.staleDays) {
    return {
      status: 'stale',
      age_days: ageDays,
      half_life_days: cfg.halfLifeDays,
      warning: `该${layerNoun}距今 ${ageDays} 天，可能已过时`,
    };
  }
  if (ageDays >= cfg.agingDays) {
    return {
      status: 'aging',
      age_days: ageDays,
      half_life_days: cfg.halfLifeDays,
      warning: `距上次更新已 ${ageDays} 天`,
    };
  }
  return {
    status: 'fresh',
    age_days: ageDays,
    half_life_days: cfg.halfLifeDays,
  };
}

/** 提取中英文混合 token（英文按词、中文按 2-gram + 单字兜底），零外部依赖实现高质量双语匹配 */
export function tokenizeBilingual(text: string): Set<string> {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();

  const latinMatches = lower.match(/[a-z0-9_./-]{2,}/g) ?? [];
  for (const w of latinMatches) {
    tokens.add(w);
  }

  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }

  return tokens;
}
