import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDbPath } from '@/lib/db';

const CIPHER_PREFIX = 'nmenc:v1:';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

interface VaultKeyCache {
  keyPath: string;
  key: Buffer;
}

const globalForVault = globalThis as unknown as {
  __newmindVaultKeyCache?: VaultKeyCache | null;
};

export function getVaultKeyPath(): string {
  return path.join(path.dirname(getDbPath()), '.newmind-vault.key');
}

export function resetVaultKeyCache(): void {
  globalForVault.__newmindVaultKeyCache = null;
}

function getOrCreateVaultKey(): Buffer {
  const keyPath = getVaultKeyPath();
  const cached = globalForVault.__newmindVaultKeyCache;
  if (cached && cached.keyPath === keyPath) {
    return cached.key;
  }

  let key: Buffer | null = null;
  if (fs.existsSync(keyPath)) {
    try {
      const hex = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        key = Buffer.from(hex, 'hex');
      }
    } catch {
      // Fall through to regenerate if unreadable
    }
  }

  if (!key) {
    key = crypto.randomBytes(KEY_BYTES);
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    const tmpPath = `${keyPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, keyPath);
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      // Windows ignores POSIX chmod
    }
  }

  globalForVault.__newmindVaultKeyCache = { keyPath, key };
  return key;
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(CIPHER_PREFIX);
}

/**
 * 使用本机 256 位随机主密钥（AES-256-GCM）加密敏感凭据（如大模型 API Key）。
 * 空字符串原样返回；已加密字符串幂等返回，避免重复加密。
 */
export function encryptSecret(plaintext: string | null | undefined): string {
  const trimmed = typeof plaintext === 'string' ? plaintext.trim() : '';
  if (!trimmed) return '';
  if (isEncryptedSecret(trimmed)) return trimmed;

  const key = getOrCreateVaultKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${CIPHER_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * 解密本机加密存储的敏感凭据。
 * - 若为旧版明文存储（无 `nmenc:v1:` 前缀），平滑返回明文以兼容迁移；
 * - 若密文损坏或来自未携带密钥的另一台设备，安全返回空字符串而不崩溃。
 */
export function decryptSecret(stored: string | null | undefined): string {
  const trimmed = typeof stored === 'string' ? stored.trim() : '';
  if (!trimmed) return '';
  if (!isEncryptedSecret(trimmed)) return trimmed;

  const body = trimmed.slice(CIPHER_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return '';
  }

  try {
    const key = getOrCreateVaultKey();
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) {
      return '';
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8').trim();
  } catch {
    return '';
  }
}
