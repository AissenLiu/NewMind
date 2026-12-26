import crypto from 'node:crypto';
import { getDb } from '@/lib/db';
import { bumpDomainVersion, getOrComputeCached } from '@/lib/cache';

/**
 * NewMind Pro 离线激活码验签公钥（Ed25519 SPKI PEM）。
 * 对应私钥仅保存在开发者本地 `.license-secrets/private.pem`（严禁提交至代码库）。
 */
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAJeouwIABCOGVDC/rJA2Zk8pOjZSAB7RJ90IE4i+wzmo=
-----END PUBLIC KEY-----`;

export const TRIAL_DURATION_DAYS = 14;
const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000;

export type TrialState = 'not_started' | 'active' | 'expired' | 'licensed';

export type LicensePayload = {
  v: number;
  tier: 'pro';
  holder: string;
  order: string;
  issuedAt: string;
};

export type LicenseVerifyResult =
  | { valid: true; payload: LicensePayload }
  | { valid: false; error: string };

export type LicenseStatus = {
  /** 是否拥有完整 Pro 读写与后台能力（已激活正式版 OR 14 天试用期内） */
  active: boolean;
  /** 是否为永久正式买断激活 */
  licensed: boolean;
  /** 三态试用状态：未开启 / 试用中 / 已到期 / 已激活正式版 */
  trialState: TrialState;
  trialStartedAt: string | null;
  trialExpiresAt: string | null;
  trialDaysRemaining: number;
  /** 试用到期后进入只读与永久可导出保护模式（后台自动停跑） */
  readOnlyFallback: boolean;
  edition: 'pro';
  holder: string | null;
  order: string | null;
  issuedAt: string | null;
  activatedAt: string | null;
  maskedKey: string | null;
};

function getPublicKeyPem(): string {
  const envKey =
    process.env.NEWMIND_LICENSE_PUBLIC_KEY?.trim() ||
    process.env.FOCUSFLOW_LICENSE_PUBLIC_KEY?.trim();
  if (envKey) return envKey.replace(/\\n/g, '\n');
  return LICENSE_PUBLIC_KEY_PEM;
}

export function maskLicenseKey(rawKey: string): string {
  const cleaned = rawKey.trim();
  if (cleaned.length <= 18) return cleaned;
  return `${cleaned.slice(0, 12)}••••••${cleaned.slice(-6)}`;
}

export function verifyLicenseKey(rawKey: unknown): LicenseVerifyResult {
  if (typeof rawKey !== 'string') {
    return { valid: false, error: '请输入有效的激活码' };
  }

  const trimmed = rawKey.trim().replace(/\s+/g, '');
  if (!trimmed.startsWith('NMPRO-')) {
    return { valid: false, error: '激活码格式不正确（应以 NMPRO- 开头）' };
  }

  const body = trimmed.slice('NMPRO-'.length);
  const parts = body.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: '激活码结构不完整，请确认复制完整' };
  }

  const [payloadB64, sigB64] = parts;

  try {
    const signature = Buffer.from(sigB64, 'base64url');
    const verified = crypto.verify(
      null,
      Buffer.from(payloadB64, 'utf8'),
      getPublicKeyPem(),
      signature
    );

    if (!verified) {
      return { valid: false, error: '激活码校验失败，请检查是否输入有误' };
    }

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;

    if (parsed.tier !== 'pro' || typeof parsed.holder !== 'string' || !parsed.holder.trim()) {
      return { valid: false, error: '激活码授权信息无效' };
    }

    return {
      valid: true,
      payload: {
        v: Number(parsed.v ?? 1),
        tier: 'pro',
        holder: parsed.holder.trim(),
        order: typeof parsed.order === 'string' ? parsed.order.trim() : '',
        issuedAt: typeof parsed.issuedAt === 'string' ? parsed.issuedAt.trim() : '',
      },
    };
  } catch {
    return { valid: false, error: '无法解析激活码，请确认复制完整' };
  }
}

async function ensureSettingsRow() {
  const db = await getDb();
  await db.run(
    `INSERT OR IGNORE INTO settings (id, api_base, api_key, model, app_icon, license_key)
     VALUES (1, 'https://api.openai.com/v1', '', 'gpt-4o', 'graphite', '')`
  );
  return db;
}

async function computeLicenseStatus(): Promise<LicenseStatus> {
  const db = await getDb();
  let row = (await db.get(
    `SELECT license_key, license_activated_at, trial_started_at, trial_last_seen_at
     FROM settings WHERE id = 1`
  )) as
    | {
        license_key?: string | null;
        license_activated_at?: string | null;
        trial_started_at?: string | null;
        trial_last_seen_at?: string | null;
      }
    | undefined;
  if (!row) {
    await ensureSettingsRow();
    row = (await db.get(
      `SELECT license_key, license_activated_at, trial_started_at, trial_last_seen_at
       FROM settings WHERE id = 1`
    )) as typeof row;
  }

  const rawKey = (row?.license_key || '').trim();
  const trialStartedAt = row?.trial_started_at ? String(row.trial_started_at) : null;
  const trialLastSeenAt = row?.trial_last_seen_at ? String(row.trial_last_seen_at) : null;

  if (rawKey) {
    const checked = verifyLicenseKey(rawKey);
    if (checked.valid) {
      return {
        active: true,
        licensed: true,
        trialState: 'licensed',
        trialStartedAt,
        trialExpiresAt: null,
        trialDaysRemaining: 0,
        readOnlyFallback: false,
        edition: 'pro',
        holder: checked.payload.holder,
        order: checked.payload.order || null,
        issuedAt: checked.payload.issuedAt || null,
        activatedAt: row?.license_activated_at || null,
        maskedKey: maskLicenseKey(rawKey),
      };
    }
  }

  // 未激活正式版时，检查主动开启的 14 天本地试用状态
  if (trialStartedAt) {
    const startMs = Date.parse(trialStartedAt);
    if (!Number.isNaN(startMs)) {
      const nowMs = Date.now();
      const lastSeenMs = trialLastSeenAt ? Date.parse(trialLastSeenAt) : startMs;
      // 温和防回拨：取当前时间与历史最大观测时间的最大值作为有效时钟
      const effectiveNowMs = Number.isNaN(lastSeenMs) ? nowMs : Math.max(nowMs, lastSeenMs);

      // 单调推进 trial_last_seen_at（每小时最多写一次避免频繁写盘）
      if (Number.isNaN(lastSeenMs) || nowMs - lastSeenMs > 60 * 60 * 1000) {
        await db
          .run(`UPDATE settings SET trial_last_seen_at = ? WHERE id = 1`, [
            new Date(effectiveNowMs).toISOString(),
          ])
          .catch(() => {});
      }

      const expiresMs = startMs + TRIAL_DURATION_MS;
      const expiresIso = new Date(expiresMs).toISOString();
      const remainingMs = expiresMs - effectiveNowMs;

      if (remainingMs > 0) {
        return {
          active: true,
          licensed: false,
          trialState: 'active',
          trialStartedAt,
          trialExpiresAt: expiresIso,
          trialDaysRemaining: Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000))),
          readOnlyFallback: false,
          edition: 'pro',
          holder: '14 天全功能体验中',
          order: null,
          issuedAt: null,
          activatedAt: null,
          maskedKey: null,
        };
      }

      return {
        active: false,
        licensed: false,
        trialState: 'expired',
        trialStartedAt,
        trialExpiresAt: expiresIso,
        trialDaysRemaining: 0,
        readOnlyFallback: true,
        edition: 'pro',
        holder: null,
        order: null,
        issuedAt: null,
        activatedAt: null,
        maskedKey: null,
      };
    }
  }

  return {
    active: false,
    licensed: false,
    trialState: 'not_started',
    trialStartedAt: null,
    trialExpiresAt: null,
    trialDaysRemaining: TRIAL_DURATION_DAYS,
    readOnlyFallback: false,
    edition: 'pro',
    holder: null,
    order: null,
    issuedAt: null,
    activatedAt: null,
    maskedKey: null,
  };
}

export async function getLicenseStatus(): Promise<LicenseStatus> {
  return getOrComputeCached({
    key: 'license:status',
    ttlMs: 60_000,
    domains: ['license'],
    loader: computeLicenseStatus,
  });
}

/**
 * 主动触发式开启 14 天全功能本地试用（仅由用户在 Pro 欢迎页点击按钮调用，每台设备一次）。
 */
export async function startLocalTrial(): Promise<LicenseStatus> {
  const current = await getLicenseStatus();
  if (current.licensed) return current;
  if (current.trialState === 'active') return current;
  if (current.trialState === 'expired') {
    throw new Error('本机 14 天全功能试用已结束，已有数据仍可完整导出，输入 NMPRO- 激活码即可原地恢复全部能力');
  }

  const db = await ensureSettingsRow();
  const nowIso = new Date().toISOString();
  await db.run(
    `UPDATE settings SET trial_started_at = ?, trial_last_seen_at = ? WHERE id = 1`,
    [nowIso, nowIso]
  );
  bumpDomainVersion('license');

  return getLicenseStatus();
}

export async function activateLicenseKey(rawKey: string): Promise<LicenseStatus> {
  const cleaned = rawKey.trim().replace(/\s+/g, '');
  const checked = verifyLicenseKey(cleaned);
  if (!checked.valid) {
    throw new Error(checked.error);
  }

  const db = await ensureSettingsRow();
  const now = new Date().toISOString();
  await db.run(
    `UPDATE settings SET license_key = ?, license_activated_at = ? WHERE id = 1`,
    [cleaned, now]
  );
  bumpDomainVersion('license');

  return getLicenseStatus();
}

export async function deactivateLicenseKey(): Promise<LicenseStatus> {
  const db = await ensureSettingsRow();
  await db.run(`UPDATE settings SET license_key = '', license_activated_at = NULL WHERE id = 1`);
  bumpDomainVersion('license');
  return getLicenseStatus();
}
