import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { getBrainSettings } from '@/lib/brain/settings';

export type TokenLedgerCategory =
  | 'distill_sessions'
  | 'ingest_notes'
  | 'ingest_kb'
  | 'dream'
  | 'wiki'
  | 'embed_sync'
  | 'chat';

export interface TokenLedgerDaySummary {
  dayKey: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  embedChars: number;
  savedByCache: number;
  localTokens: number;
  cloudTokens: number;
}

export interface TokenLedgerOverview {
  today: TokenLedgerDaySummary & {
    llmBudget: number;
    embedBudget: number;
    llmPercent: number;
    embedPercent: number;
  };
  byCategory: Array<{
    category: TokenLedgerCategory;
    totalTokens: number;
    embedChars: number;
    calls: number;
  }>;
  recentDays: TokenLedgerDaySummary[];
}

export function getLocalDayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  // 中英混合经验估算：中文约 1.5 字/token，英文约 4 字符/token，折中 2.2 字符/token
  return Math.max(1, Math.ceil(text.length / 2.2));
}

export async function recordTokenUsage(input: {
  category: TokenLedgerCategory;
  modelName?: string;
  isLocalModel?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  embedChars?: number;
  savedByCache?: number;
}): Promise<void> {
  try {
    const db = await getDb();
    const dayKey = getLocalDayKey();
    await db.run(
      `INSERT INTO brain_token_ledger (
        id, day_key, category, model_name, is_local_model,
        prompt_tokens, completion_tokens, embed_chars, saved_by_cache
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        dayKey,
        input.category,
        (input.modelName || '').slice(0, 120),
        input.isLocalModel ? 1 : 0,
        Math.max(0, Math.round(input.promptTokens ?? 0)),
        Math.max(0, Math.round(input.completionTokens ?? 0)),
        Math.max(0, Math.round(input.embedChars ?? 0)),
        Math.max(0, Math.round(input.savedByCache ?? 0)),
      ]
    );
  } catch (err) {
    console.error('[ledger] 记录 Token 账本失败:', err);
  }
}

export async function checkDailyBudget(
  kind: 'llm' | 'embed',
  options?: { isLocalModel?: boolean; isManual?: boolean }
): Promise<{
  allowed: boolean;
  used: number;
  limit: number;
  remaining: number;
  reason?: string;
}> {
  const settings = await getBrainSettings();
  const limit =
    kind === 'llm'
      ? Math.max(10_000, settings.daily_llm_token_budget)
      : Math.max(20_000, settings.daily_embed_char_budget);

  // 手动触发或纯本机 Ollama 模型不受云端费用软上限阻断
  if (options?.isManual || options?.isLocalModel) {
    return { allowed: true, used: 0, limit, remaining: limit };
  }

  const db = await getDb();
  const dayKey = getLocalDayKey();

  if (kind === 'llm') {
    const row = (await db.get(
      `SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS used
       FROM brain_token_ledger
       WHERE day_key = ? AND is_local_model = 0`,
      [dayKey]
    )) as { used?: number } | undefined;
    const used = Number(row?.used ?? 0);
    const remaining = Math.max(0, limit - used);
    if (used >= limit) {
      return {
        allowed: false,
        used,
        limit,
        remaining: 0,
        reason: `今日后台 LLM Token 已达预算软上限（${used.toLocaleString()} / ${limit.toLocaleString()}），已暂停自动蒸馏；手动触发或切换本地 Ollama 不受影响`,
      };
    }
    return { allowed: true, used, limit, remaining };
  }

  const row = (await db.get(
    `SELECT COALESCE(SUM(embed_chars), 0) AS used
     FROM brain_token_ledger
     WHERE day_key = ? AND is_local_model = 0`,
    [dayKey]
  )) as { used?: number } | undefined;
  const used = Number(row?.used ?? 0);
  const remaining = Math.max(0, limit - used);
  if (used >= limit) {
    return {
      allowed: false,
      used,
      limit,
      remaining: 0,
      reason: `今日后台 Embedding 字符数已达预算软上限（${used.toLocaleString()} / ${limit.toLocaleString()}），已暂停自动向量同步`,
    };
  }
  return { allowed: true, used, limit, remaining };
}

export async function getTokenLedgerSummary(days = 7): Promise<TokenLedgerOverview> {
  const db = await getDb();
  const settings = await getBrainSettings();
  const todayKey = getLocalDayKey();
  const windowDays = Math.min(30, Math.max(1, days));

  const dayKeys: string[] = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
    dayKeys.push(getLocalDayKey(d));
  }
  const minDay = dayKeys[0];

  const [dayRows, catRows] = await Promise.all([
    db.all(
      `SELECT
        day_key,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(embed_chars), 0) AS embed_chars,
        COALESCE(SUM(saved_by_cache), 0) AS saved_by_cache,
        COALESCE(SUM(CASE WHEN is_local_model = 1 THEN prompt_tokens + completion_tokens ELSE 0 END), 0) AS local_tokens,
        COALESCE(SUM(CASE WHEN is_local_model = 0 THEN prompt_tokens + completion_tokens ELSE 0 END), 0) AS cloud_tokens
       FROM brain_token_ledger
       WHERE day_key >= ?
       GROUP BY day_key`,
      [minDay]
    ) as Promise<Array<Record<string, unknown>>>,
    db.all(
      `SELECT
        category,
        COUNT(*) AS calls,
        COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens,
        COALESCE(SUM(embed_chars), 0) AS embed_chars
       FROM brain_token_ledger
       WHERE day_key >= ?
       GROUP BY category
       ORDER BY total_tokens DESC, embed_chars DESC`,
      [minDay]
    ) as Promise<Array<Record<string, unknown>>>,
  ]);

  const byDay = new Map<string, TokenLedgerDaySummary>();
  for (const r of dayRows) {
    const promptTokens = Number(r.prompt_tokens ?? 0);
    const completionTokens = Number(r.completion_tokens ?? 0);
    byDay.set(String(r.day_key), {
      dayKey: String(r.day_key),
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      embedChars: Number(r.embed_chars ?? 0),
      savedByCache: Number(r.saved_by_cache ?? 0),
      localTokens: Number(r.local_tokens ?? 0),
      cloudTokens: Number(r.cloud_tokens ?? 0),
    });
  }

  const recentDays: TokenLedgerDaySummary[] = dayKeys.map(
    (dk) =>
      byDay.get(dk) ?? {
        dayKey: dk,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        embedChars: 0,
        savedByCache: 0,
        localTokens: 0,
        cloudTokens: 0,
      }
  );

  const todaySummary = recentDays[recentDays.length - 1] ?? {
    dayKey: todayKey,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    embedChars: 0,
    savedByCache: 0,
    localTokens: 0,
    cloudTokens: 0,
  };

  const llmBudget = Math.max(10_000, settings.daily_llm_token_budget);
  const embedBudget = Math.max(20_000, settings.daily_embed_char_budget);

  return {
    today: {
      ...todaySummary,
      llmBudget,
      embedBudget,
      llmPercent: Math.min(100, Math.round((todaySummary.cloudTokens / llmBudget) * 100)),
      embedPercent: Math.min(100, Math.round((todaySummary.embedChars / embedBudget) * 100)),
    },
    byCategory: catRows.map((r) => ({
      category: String(r.category || 'chat') as TokenLedgerCategory,
      totalTokens: Number(r.total_tokens ?? 0),
      embedChars: Number(r.embed_chars ?? 0),
      calls: Number(r.calls ?? 0),
    })),
    recentDays,
  };
}
