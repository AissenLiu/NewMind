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
  if (process.env.NODE_ENV !== 'production') {
    const envKey = process.env.NEWMIND_LICENSE_PUBLIC_KEY?.trim();
    if (envKey) return envKey.replace(/\\n/g, '\n');
  }
  return LICENSE_PUBLIC_KEY_PEM;
}

export function maskLicenseKey(rawKey: string): string {
  const cleaned = rawKey.trim();
  if (cleaned.length <= 18) return cleaned;
  return `${cleaned.slice(0, 12)}••••••${cleaned.slice(-6)}`;
}

export function verifyLicenseKey(rawKey: unknown): LicenseVerifyResult {
  if (typeof rawKey !== 'string') {
    return { valid: false, error: '请输入激活码' };
  }

  const trimmed = rawKey.trim().replace(/\s+/g, '');
  if (!trimmed.startsWith('NMPRO-')) {
    return { valid: false, error: '激活码格式有误，应以 NMPRO- 开头' };
  }

  const body = trimmed.slice('NMPRO-'.length);
  const parts = body.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: '激活码不完整，请检查是否完整复制' };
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
      return { valid: false, error: '激活码无效，请核对后重新输入' };
    }

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;

    if (parsed.tier !== 'pro' || typeof parsed.holder !== 'string' || !parsed.holder.trim()) {
      return { valid: false, error: '激活码无效，请联系客服核对' };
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
    return { valid: false, error: '无法识别该激活码，请检查是否完整复制' };
  }
}

async function ensureSettingsRow() {
  const db = await getDb();
  await db.run(`INSERT OR IGNORE INTO settings (id, license_key) VALUES (1, '')`);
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
      // 温和防回拨：取当前时间与历史最大观测时间的最大值；同时限制异常单次时钟前跳（>30天不永久写死）
      const MAX_SINGLE_FORWARD_JUMP_MS = 30 * 24 * 60 * 60 * 1000;
      const effectiveNowMs = Number.isNaN(lastSeenMs) ? nowMs : Math.max(nowMs, lastSeenMs);

      // 单调推进 trial_last_seen_at（每小时最多写一次避免频繁写盘）
      if (
        Number.isNaN(lastSeenMs) ||
        (nowMs - lastSeenMs > 60 * 60 * 1000 && nowMs - lastSeenMs <= MAX_SINGLE_FORWARD_JUMP_MS)
      ) {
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
 * 服务端 Pro 写操作权限校验：
 * - 已激活或 14 天试用期内允许读写；
 * - 未激活或试用到期时拒绝写入（只读浏览与数据导出路由不受此限制）。
 */
export async function checkProWriteAccess(): Promise<
  { allowed: true } | { allowed: false; error: string }
> {
  const status = await getLicenseStatus();
  if (status.active) {
    return { allowed: true };
  }
  return {
    allowed: false,
    error: status.readOnlyFallback
      ? '14 天试用已到期，当前为只读保护模式（已有数据可随时浏览与导出），激活 NewMind Pro 后可继续编辑'
      : '此功能需要开启 14 天试用或激活 NewMind Pro',
  };
}

/**
 * 主动触发式开启 14 天全功能本地试用（仅由用户在 Pro 欢迎页点击按钮调用，每台设备一次）。
 */
export async function startLocalTrial(): Promise<LicenseStatus> {
  const current = await getLicenseStatus();
  if (current.licensed) return current;
  if (current.trialState === 'active') return current;
  if (current.trialState === 'expired') {
    throw new Error('14 天试用已到期，数据仍可随时导出，输入激活码即可继续使用全部功能');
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
