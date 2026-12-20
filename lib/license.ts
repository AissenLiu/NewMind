import crypto from 'node:crypto';
import { getDb } from '@/lib/db';

/**
 * NewMind Pro 离线激活码验签公钥（Ed25519 SPKI PEM）。
 * 对应私钥仅保存在开发者本地 `.license-secrets/private.pem`（严禁提交至代码库）。
 */
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAJeouwIABCOGVDC/rJA2Zk8pOjZSAB7RJ90IE4i+wzmo=
-----END PUBLIC KEY-----`;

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
  active: boolean;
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

export async function getLicenseStatus(): Promise<LicenseStatus> {
  const db = await ensureSettingsRow();
  const row = (await db.get(
    `SELECT license_key, license_activated_at FROM settings WHERE id = 1`
  )) as { license_key?: string | null; license_activated_at?: string | null } | undefined;

  const rawKey = (row?.license_key || '').trim();
  if (!rawKey) {
    return {
      active: false,
      edition: 'pro',
      holder: null,
      order: null,
      issuedAt: null,
      activatedAt: null,
      maskedKey: null,
    };
  }

  const checked = verifyLicenseKey(rawKey);
  if (!checked.valid) {
    return {
      active: false,
      edition: 'pro',
      holder: null,
      order: null,
      issuedAt: null,
      activatedAt: null,
      maskedKey: null,
    };
  }

  return {
    active: true,
    edition: 'pro',
    holder: checked.payload.holder,
    order: checked.payload.order || null,
    issuedAt: checked.payload.issuedAt || null,
    activatedAt: row?.license_activated_at || null,
    maskedKey: maskLicenseKey(rawKey),
  };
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

  return {
    active: true,
    edition: 'pro',
    holder: checked.payload.holder,
    order: checked.payload.order || null,
    issuedAt: checked.payload.issuedAt || null,
    activatedAt: now,
    maskedKey: maskLicenseKey(cleaned),
  };
}

export async function deactivateLicenseKey(): Promise<LicenseStatus> {
  const db = await ensureSettingsRow();
  await db.run(`UPDATE settings SET license_key = '', license_activated_at = NULL WHERE id = 1`);
  return {
    active: false,
    edition: 'pro',
    holder: null,
    order: null,
    issuedAt: null,
    activatedAt: null,
    maskedKey: null,
  };
}
