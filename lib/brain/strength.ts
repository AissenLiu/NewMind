/**
 * L5 记忆强度（30 天半衰期衰减）、双语分词检索打分与否定词/数字保护相似度判定。
 * 借鉴 Magpie Memory 的 reinforce.go 与 guard 机制。
 */

const HALF_LIFE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 计算单条记忆的当前强度：
 * 每次被召回/确认的日期按 30 天半衰期衰减累加，加上最近更新时间的基准 1.0 衰减，
 * 确保新记忆不会被半年前高频但已过时的旧事实淹没。
 */
export function computeMemoryStrength(params: {
  reinforcedDays: string[];
  updatedAt: string;
  useCount?: number;
  now?: Date;
}): number {
  const nowMs = (params.now ?? new Date()).getTime();
  let score = 0;

  const updatedMs = Date.parse(params.updatedAt);
  if (!Number.isNaN(updatedMs)) {
    const ageDays = Math.max(0, (nowMs - updatedMs) / MS_PER_DAY);
    score += Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  } else {
    score += 1;
  }

  for (const dayStr of params.reinforcedDays.slice(-60)) {
    const dayMs = Date.parse(dayStr);
    if (Number.isNaN(dayMs)) continue;
    const ageDays = Math.max(0, (nowMs - dayMs) / MS_PER_DAY);
    score += Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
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
