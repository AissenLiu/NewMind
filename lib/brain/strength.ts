/**
 * L5 记忆强度（按类型分层的半衰期衰减）、新鲜度评估、双语分词检索打分
 * 以及否定词/数字保护相似度与版本冲突判定。
 */

import type { BrainLayer, FreshnessInfo, MemoryKind } from '@/lib/brain/types';

const DEFAULT_HALF_LIFE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const MEMORY_FRESHNESS_POLICY: Record<
  MemoryKind,
  { halfLifeDays: number; agingDays: number; staleDays: number }
> = {
  profile: { halfLifeDays: 180, agingDays: 180, staleDays: 365 },
  rule: { halfLifeDays: 180, agingDays: 180, staleDays: 365 },
  preference: { halfLifeDays: 60, agingDays: 60, staleDays: 150 },
  procedure: { halfLifeDays: 60, agingDays: 60, staleDays: 150 },
  fact: { halfLifeDays: 30, agingDays: 30, staleDays: 90 },
  reference: { halfLifeDays: 30, agingDays: 30, staleDays: 90 },
  episode: { halfLifeDays: 14, agingDays: 14, staleDays: 45 },
};

export function getMemoryHalfLifeDays(kind?: MemoryKind): number {
  if (!kind) return DEFAULT_HALF_LIFE_DAYS;
  return MEMORY_FRESHNESS_POLICY[kind]?.halfLifeDays ?? DEFAULT_HALF_LIFE_DAYS;
}

export function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 评估单条记忆的新鲜度：
 * - 取 updatedAt 与最近一次 reinforcedDay 的较新时间计算龄期；
 * - 置顶记忆（isPinned）永远视为 fresh；
 * - 按类型分层判定 fresh / aging / stale，并给出人类与 AI 可读的核实提示。
 */
export function evaluateMemoryFreshness(params: {
  kind: MemoryKind;
  updatedAt: string;
  reinforcedDays?: string[];
  isPinned?: boolean;
  now?: Date;
}): FreshnessInfo {
  const policy = MEMORY_FRESHNESS_POLICY[params.kind] ?? {
    halfLifeDays: DEFAULT_HALF_LIFE_DAYS,
    agingDays: 30,
    staleDays: 90,
  };
  const nowMs = (params.now ?? new Date()).getTime();
  let latestMs = Date.parse(params.updatedAt);

  if (Array.isArray(params.reinforcedDays) && params.reinforcedDays.length > 0) {
    for (const d of params.reinforcedDays.slice(-10)) {
      const ms = Date.parse(d);
      if (!Number.isNaN(ms) && (Number.isNaN(latestMs) || ms > latestMs)) {
        latestMs = ms;
      }
    }
  }

  const ageDays = Number.isNaN(latestMs)
    ? 0
    : Math.max(0, Math.floor((nowMs - latestMs) / MS_PER_DAY));

  if (params.isPinned) {
    return {
      status: 'fresh',
      age_days: ageDays,
      half_life_days: policy.halfLifeDays,
    };
  }

  if (ageDays >= policy.staleDays) {
    return {
      status: 'stale',
      age_days: ageDays,
      half_life_days: policy.halfLifeDays,
      warning: `已 ${ageDays} 天未更新或命中，引用前请核实是否仍然有效`,
    };
  }

  if (ageDays >= policy.agingDays) {
    return {
      status: 'aging',
      age_days: ageDays,
      half_life_days: policy.halfLifeDays,
      warning: `已 ${ageDays} 天未更新，可能存在更新版本`,
    };
  }

  return {
    status: 'fresh',
    age_days: ageDays,
    half_life_days: policy.halfLifeDays,
  };
}

/**
 * 评估任意层级资料（笔记、知识库文档、待办、AI 会话）的新鲜度，供 recall_context 返回体透出。
 */
export function evaluateLayerFreshness(params: {
  layer: Exclude<BrainLayer, 'brain'>;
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
    if (params.taskDate && params.taskDate < today) {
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
    Exclude<BrainLayer, 'brain' | 'tasks'>,
    { halfLifeDays: number; agingDays: number; staleDays: number }
  > = {
    notes: { halfLifeDays: 60, agingDays: 60, staleDays: 180 },
    kb: { halfLifeDays: 90, agingDays: 90, staleDays: 270 },
    sessions: { halfLifeDays: 21, agingDays: 21, staleDays: 60 },
  };
  const cfg = thresholds[params.layer];

  if (ageDays >= cfg.staleDays) {
    return {
      status: 'stale',
      age_days: ageDays,
      half_life_days: cfg.halfLifeDays,
      warning: `该${params.layer === 'notes' ? '笔记' : params.layer === 'kb' ? '文档' : '对话'}距今 ${ageDays} 天，可能已过时`,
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

/**
 * 计算单条记忆的当前强度：
 * 每次被召回/确认的日期按类型分层半衰期衰减累加，加上最近更新时间的基准 1.0 衰减，
 * 确保长期规则不易遗忘，而临时决策与旧事实自然退潮。
 */
export function computeMemoryStrength(params: {
  kind?: MemoryKind;
  reinforcedDays: string[];
  updatedAt: string;
  useCount?: number;
  now?: Date;
}): number {
  const halfLifeDays = getMemoryHalfLifeDays(params.kind);
  const nowMs = (params.now ?? new Date()).getTime();
  let score = 0;

  const updatedMs = Date.parse(params.updatedAt);
  if (!Number.isNaN(updatedMs)) {
    const ageDays = Math.max(0, (nowMs - updatedMs) / MS_PER_DAY);
    score += Math.pow(0.5, ageDays / halfLifeDays);
  } else {
    score += 1;
  }

  for (const dayStr of params.reinforcedDays.slice(-60)) {
    const dayMs = Date.parse(dayStr);
    if (Number.isNaN(dayMs)) continue;
    const ageDays = Math.max(0, (nowMs - dayMs) / MS_PER_DAY);
    score += Math.pow(0.5, ageDays / halfLifeDays);
  }

  // Fallback gentle bonus for legacy uses without dated reinforcement
  if (params.reinforcedDays.length === 0 && (params.useCount ?? 0) > 0) {
    score += Math.min(2, Math.log2(1 + (params.useCount ?? 0)) * 0.4);
  }

  return Math.round(score * 1000) / 1000;
}

export function normalizeMemoryText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[，。！？、；：“”‘’（）()【】\[\],.!?;:'"`]/g, '')
    .trim();
}

/** 提取中英文混合 token（英文按词、中文按 2-gram + 单字兜底），零外部依赖实现高质量双语匹配 */
export function tokenizeBilingual(text: string): Set<string> {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();

  // Latin / alphanumeric words
  const latinMatches = lower.match(/[a-z0-9_./-]{2,}/g) ?? [];
  for (const w of latinMatches) {
    tokens.add(w);
  }

  // CJK contiguous runs -> bigrams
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

function countNegations(text: string): number {
  const lower = text.toLowerCase();
  const zh = (lower.match(/不要|不能|禁止|切勿|严禁|别用|不用|避免|不可|不许|绝不|非/g) ?? []).length;
  const en = (lower.match(/\b(not|no|never|don't|do not|avoid|forbid|must not|cannot|can't|disable|disabled)\b/g) ?? []).length;
  return zh + en;
}

function extractNumbers(text: string): string {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).sort().join(',');
}

const OPPOSITE_PAIRS: Array<[RegExp, RegExp]> = [
  [/开启|启用|\benable\b|\benabled\b/i, /关闭|禁用|\bdisable\b|\bdisabled\b/i],
  [/上传|\bupload\b/i, /下载|\bdownload\b/i],
  [/允许|\ballow\b/i, /拒绝|禁止|\bdeny\b|\bblock\b/i],
  [/公开|\bpublic\b/i, /私密|私有|\bprivate\b/i],
];

export function hasOppositePolarity(a: string, b: string): boolean {
  if (countNegations(a) !== countNegations(b)) return true;
  if (extractNumbers(a) !== extractNumbers(b)) return true;
  for (const [pos, neg] of OPPOSITE_PAIRS) {
    const aPos = pos.test(a);
    const aNeg = neg.test(a);
    const bPos = pos.test(b);
    const bNeg = neg.test(b);
    if ((aPos && bNeg && !aNeg && !bPos) || (aNeg && bPos && !aPos && !bNeg)) {
      return true;
    }
  }
  return false;
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) {
    if (b.has(t)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * 判断两条记忆是否实质相同（用于去重与黑名单比对）。
 * 若否定词数量、关键数字或反义词极性相反，绝不误判为相同！
 */
export function isMemoryAlike(a: string, b: string, threshold = 0.6): boolean {
  const normA = normalizeMemoryText(a);
  const normB = normalizeMemoryText(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  if (hasOppositePolarity(a, b)) return false;

  if (normA.length < 8 || normB.length < 8) {
    return false;
  }

  const sim = jaccardSimilarity(tokenizeBilingual(a), tokenizeBilingual(b));
  return sim >= threshold;
}

/**
 * 判断两条记忆是否属于「同一主题的版本演进 / 冲突事实」：
 * - 极性或关键数字不同（如端口 3000 -> 8080、启用 -> 禁用）
 * - 但去掉数字后的主体词法高度重合（sim >= threshold），用于自动新压旧或提示用户确认替换。
 */
export function isConflictingMemory(a: string, b: string, threshold = 0.48): boolean {
  const normA = normalizeMemoryText(a);
  const normB = normalizeMemoryText(b);
  if (normA.length < 10 || normB.length < 10) return false;
  if (normA === normB) return false;
  if (!hasOppositePolarity(a, b)) return false;

  const stripNums = (s: string) => s.replace(/\d+(?:\.\d+)?/g, '');
  const sim = jaccardSimilarity(tokenizeBilingual(stripNums(a)), tokenizeBilingual(stripNums(b)));
  return sim >= threshold;
}

/** 计算 query 对目标文本的相关性分值（0~1） */
export function scoreTextMatch(query: string, target: string): number {
  const qNorm = query.trim().toLowerCase();
  const tNorm = target.toLowerCase();
  if (!qNorm || !tNorm) return 0;

  let score = 0;
  if (tNorm.includes(qNorm)) {
    score += 0.65;
  }

  const qTokens = tokenizeBilingual(qNorm);
  if (qTokens.size === 0) return score;

  const tTokens = tokenizeBilingual(tNorm);
  let matched = 0;
  for (const tok of qTokens) {
    if (tTokens.has(tok) || tNorm.includes(tok)) {
      matched++;
    }
  }
  const coverage = matched / qTokens.size;
  score += coverage * 0.55;

  return Math.min(1, Math.round(score * 1000) / 1000);
}
