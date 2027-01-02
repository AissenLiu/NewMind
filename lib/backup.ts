import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zip, unzipSync } from 'fflate';
import {
  closeDbConnection,
  getAutoBackupDefaultDir,
  getDb,
  getDbPath,
  getNoteAssetsDir,
  getWeKnoraDataDir,
  openStandaloneSqlite,
  type NewMindDb,
} from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '@/lib/crypto-vault';
import {
  expandRuntimeHome,
  getRuntimeTmpDir,
  joinRuntimePath,
  resolveRuntimePath,
} from '@/lib/runtime-paths';

const MAX_BACKUP_ZIP_BYTES = 450 * 1024 * 1024;
const MAX_BACKUP_UNZIPPED_BYTES = 700 * 1024 * 1024;
const MAX_BACKUP_ENTRIES = 10_000;
const MAX_SINGLE_NOTE_ASSET_BYTES = 30 * 1024 * 1024;
const MAX_SINGLE_KB_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_KB_FILES_BYTES = 260 * 1024 * 1024;
const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const AUTO_BACKUP_PREFIX = 'newmind-auto-';

function zipAsync(
  files: Record<string, Uint8Array>,
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, { level }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

export interface BackupManifest {
  app: 'NewMind';
  version: '3.0.0' | '3.1.0';
  createdAt: string;
  dbSizeBytes: number;
  assetsCount: number;
  kbFilesCount?: number;
  kbFilesIncluded?: boolean;
  secretsIncluded?: boolean;
  counts: {
    tasks: number;
    notes: number;
    sessions: number;
    ideas?: number;
  };
}

export interface BackupCreateOptions {
  /** 是否在快照中保留第三方大模型 API Key（默认 false：彻底剔除密钥，确保投递至网盘安全） */
  includeSecrets?: boolean;
  /** 是否一并打包内嵌知识库原始上传文档（weknora-data/files），默认 false */
  includeKbFiles?: boolean;
  /** 导出文件名前缀 */
  filenamePrefix?: string;
}

export interface AutoBackupConfig {
  enabled: boolean;
  targetDir: string;
  defaultDir: string;
  keepCount: number;
  includeKbFiles: boolean;
  lastBackupAt: string | null;
  lastBackupPath: string | null;
  lastError: string | null;
}

function escapeSqlString(raw: string): string {
  return raw.replace(/'/g, "''");
}

function getWeKnoraFilesDir(): string {
  return path.join(getWeKnoraDataDir(), 'files');
}

function collectKbFilesForArchive(
  files: Record<string, Uint8Array>
): { count: number; totalBytes: number; skippedCount: number } {
  const rootDir = getWeKnoraFilesDir();
  if (!fs.existsSync(rootDir)) {
    return { count: 0, totalBytes: 0, skippedCount: 0 };
  }

  let count = 0;
  let totalBytes = 0;
  let skippedCount = 0;

  const walk = (currentDir: string, relPrefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(fullPath, relPosix);
        continue;
      }
      if (!entry.isFile()) continue;

      try {
        const stat = fs.statSync(fullPath);
        if (
          stat.size <= 0 ||
          stat.size > MAX_SINGLE_KB_FILE_BYTES ||
          totalBytes + stat.size > MAX_TOTAL_KB_FILES_BYTES
        ) {
          skippedCount++;
          continue;
        }
        files[`kb-files/${relPosix}`] = new Uint8Array(fs.readFileSync(fullPath));
        count++;
        totalBytes += stat.size;
      } catch {
        skippedCount++;
      }
    }
  };

  walk(rootDir, '');
  return { count, totalBytes, skippedCount };
}

/**
 * 清理或导出临时快照库中的敏感凭据：
 * - 默认（includeSecrets = false）：彻底清空 `ai_providers.api_key` 与 `kb_settings` 各 API Key；
 * - 显式换机导出（includeSecrets = true）：将本机密文解密为跨机可移植值，在目标机器恢复时再自动用新机主密钥重新加密。
 */
async function prepareSnapshotSecrets(
  snapshotPath: string,
  includeSecrets: boolean
): Promise<void> {
  const snapDb = await openStandaloneSqlite(snapshotPath);
  try {
    if (!includeSecrets) {
      await snapDb.run(`UPDATE ai_providers SET api_key = ''`).catch(() => {});
      await snapDb
        .run(
          `UPDATE kb_settings
           SET external_api_key = '',
               embedding_api_key = '',
               rerank_api_key = '',
               vlm_api_key = ''`
        )
        .catch(() => {});
    } else {
      const providers = (await snapDb
        .all<Array<{ id: string; api_key?: string | null }>>(`SELECT id, api_key FROM ai_providers`)
        .catch(() => [])) as Array<{ id: string; api_key?: string | null }>;
      for (const p of providers) {
        const raw = String(p.api_key || '').trim();
        if (raw && isEncryptedSecret(raw)) {
          await snapDb.run(`UPDATE ai_providers SET api_key = ? WHERE id = ?`, [
            decryptSecret(raw),
            p.id,
          ]);
        }
      }

      const kbRow = (await snapDb
        .get<Record<string, unknown>>(
          `SELECT external_api_key, embedding_api_key, rerank_api_key, vlm_api_key FROM kb_settings WHERE id = 1`
        )
        .catch(() => undefined)) as Record<string, unknown> | undefined;
      if (kbRow) {
        await snapDb.run(
          `UPDATE kb_settings
           SET external_api_key = ?,
               embedding_api_key = ?,
               rerank_api_key = ?,
               vlm_api_key = ?
           WHERE id = 1`,
          [
            decryptSecret(String(kbRow.external_api_key || '')),
            decryptSecret(String(kbRow.embedding_api_key || '')),
            decryptSecret(String(kbRow.rerank_api_key || '')),
            decryptSecret(String(kbRow.vlm_api_key || '')),
          ]
        );
      }
    }
  } finally {
    await snapDb.close();
  }
}

/**
 * 将数据库中仍为明文的 API Key 统一加密为本机 AES-256-GCM 密文（用于备份恢复后的自动加固）。
 */
export async function encryptPlaintextSecretsInDb(db: NewMindDb): Promise<void> {
  const providers = (await db
    .all<Array<{ id: string; api_key?: string | null }>>(`SELECT id, api_key FROM ai_providers`)
    .catch(() => [])) as Array<{ id: string; api_key?: string | null }>;

  for (const p of providers) {
    const raw = String(p.api_key || '').trim();
    if (raw && !isEncryptedSecret(raw)) {
      await db.run(`UPDATE ai_providers SET api_key = ? WHERE id = ?`, [
        encryptSecret(raw),
        p.id,
      ]);
    }
  }

  const kbRow = (await db
    .get<Record<string, unknown>>(
      `SELECT external_api_key, embedding_api_key, rerank_api_key, vlm_api_key FROM kb_settings WHERE id = 1`
    )
    .catch(() => undefined)) as Record<string, unknown> | undefined;
  if (kbRow) {
    const cols = ['external_api_key', 'embedding_api_key', 'rerank_api_key', 'vlm_api_key'] as const;
    const needsEncrypt = cols.some((c) => {
      const val = String(kbRow[c] || '').trim();
      return Boolean(val) && !isEncryptedSecret(val);
    });
    if (needsEncrypt) {
      await db.run(
        `UPDATE kb_settings
         SET external_api_key = ?,
             embedding_api_key = ?,
             rerank_api_key = ?,
             vlm_api_key = ?
         WHERE id = 1`,
        [
          encryptSecret(String(kbRow.external_api_key || '')),
          encryptSecret(String(kbRow.embedding_api_key || '')),
          encryptSecret(String(kbRow.rerank_api_key || '')),
          encryptSecret(String(kbRow.vlm_api_key || '')),
        ]
      );
    }
  }
}

/**
 * 使用 SQLite 原生 `VACUUM INTO` 创建 100% 事务一致的整库快照（不中断 WAL 并发读写），
 * 默认剔除敏感 API Key，可选打包知识库原文档，并与 `note-assets/` 及 `manifest.json` 打包为 `.newmind-backup.zip`。
 */
export async function createConsistentBackupZip(options?: BackupCreateOptions): Promise<{
  filename: string;
  buffer: Buffer;
  manifest: BackupManifest;
}> {
  const includeSecrets = Boolean(options?.includeSecrets);
  const includeKbFiles = Boolean(options?.includeKbFiles);
  const filenamePrefix = options?.filenamePrefix || 'newmind-backup-';

  const db = await getDb();
  const tmpDir = fs.mkdtempSync(joinRuntimePath(getRuntimeTmpDir(), 'newmind-backup-'));
  const snapshotPath = joinRuntimePath(tmpDir, 'database.sqlite');

  try {
    // 原子化一致性整库快照：自动合并 WAL 日志并压缩碎片，安全无锁冲突
    await db.exec(`VACUUM INTO '${escapeSqlString(snapshotPath)}'`);

    // 脱敏或按需转换为跨机可移植凭据（仅作用于临时快照，绝不修改活跃主库）
    await prepareSnapshotSecrets(snapshotPath, includeSecrets);

    const [tasksRow, notesRow, sessRow, ideasRow] = await Promise.all([
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM tasks`),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM notes`),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM agent_sessions`),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM idea_boards`).catch(() => ({ c: 0 })),
    ]);

    const dbBytes = fs.readFileSync(snapshotPath);
    const files: Record<string, Uint8Array> = {
      'database.sqlite': new Uint8Array(dbBytes),
    };

    let assetsCount = 0;
    const assetsDir = getNoteAssetsDir();
    if (fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()) {
      for (const entry of fs.readdirSync(assetsDir)) {
        if (!entry || entry.startsWith('.')) continue;
        const full = path.join(assetsDir, entry);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && stat.size <= MAX_SINGLE_NOTE_ASSET_BYTES) {
            files[`note-assets/${entry}`] = new Uint8Array(fs.readFileSync(full));
            assetsCount++;
          }
        } catch {}
      }
    }

    let kbFilesCount = 0;
    if (includeKbFiles) {
      const kbArchive = collectKbFilesForArchive(files);
      kbFilesCount = kbArchive.count;
    }

    const now = new Date();
    const manifest: BackupManifest = {
      app: 'NewMind',
      version: '3.1.0',
      createdAt: now.toISOString(),
      dbSizeBytes: dbBytes.byteLength,
      assetsCount,
      kbFilesCount,
      kbFilesIncluded: includeKbFiles,
      secretsIncluded: includeSecrets,
      counts: {
        tasks: Number(tasksRow?.c ?? 0),
        notes: Number(notesRow?.c ?? 0),
        sessions: Number(sessRow?.c ?? 0),
        ideas: Number(ideasRow?.c ?? 0),
      },
    };
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));

    // 对已压缩格式（如图片/PDF/docx）较多的归档使用较轻的 level 3 降低内存与 CPU 峰值
    const zipped = await zipAsync(files, includeKbFiles ? 3 : 6);
    const stamp = now.toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const filename = `${filenamePrefix}${stamp}.newmind-backup.zip`;

    return {
      filename,
      buffer: Buffer.from(zipped),
      manifest,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * 将一致性快照归档写入用户指定的本地或网盘归档目录（如 iCloud Drive / 坚果云备份文件夹）。
 * 严禁把活 SQLite WAL 放网盘；只投递静态 `.zip` 快照归档包，100% 安全无损坏风险。
 */
export async function exportBackupToDirectory(
  targetDir: string,
  options?: BackupCreateOptions
): Promise<{
  savedPath: string;
  sizeBytes: number;
  manifest: BackupManifest;
}> {
  const expanded = resolveRuntimePath(expandRuntimeHome(targetDir));
  fs.mkdirSync(expanded, { recursive: true });
  const { filename, buffer, manifest } = await createConsistentBackupZip(options);
  const savedPath = joinRuntimePath(expanded, filename);
  const tmpPath = `${savedPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, savedPath);

  return {
    savedPath,
    sizeBytes: buffer.byteLength,
    manifest,
  };
}

/**
 * 校验一个 `.newmind-backup.zip` 快照包的完整性（不覆盖现有数据）。
 * 解压前严格校验压缩体积、条目数与总解压体积，防止 Zip Bomb / 内存溢出。
 */
export function inspectBackupZip(zipBytes: Uint8Array): {
  valid: boolean;
  manifest?: BackupManifest;
  dbSizeBytes: number;
  assetsCount: number;
  kbFilesCount: number;
  secretsIncluded: boolean;
  error?: string;
} {
  if (zipBytes.byteLength > MAX_BACKUP_ZIP_BYTES) {
    return {
      valid: false,
      dbSizeBytes: 0,
      assetsCount: 0,
      kbFilesCount: 0,
      secretsIncluded: false,
      error: '备份压缩包体积超过 450MB 安全上限',
    };
  }

  try {
    let entryCount = 0;
    let totalUncompressed = 0;
    let limitError: string | null = null;
    let assetsCount = 0;
    let kbFilesCount = 0;

    const entries = unzipSync(zipBytes, {
      filter(file) {
        entryCount++;
        totalUncompressed += file.originalSize || 0;
        if (entryCount > MAX_BACKUP_ENTRIES) {
          limitError = '备份包内文件数量超过安全上限（10000）';
          return false;
        }
        if (totalUncompressed > MAX_BACKUP_UNZIPPED_BYTES) {
          limitError = '备份包解压体积超过 700MB 安全上限';
          return false;
        }
        if (file.name.startsWith('note-assets/')) {
          assetsCount++;
          return false;
        }
        if (file.name.startsWith('kb-files/')) {
          kbFilesCount++;
          return false;
        }
        return file.name === 'database.sqlite' || file.name === 'manifest.json';
      },
    });

    if (limitError) {
      return {
        valid: false,
        dbSizeBytes: 0,
        assetsCount: 0,
        kbFilesCount: 0,
        secretsIncluded: false,
        error: limitError,
      };
    }

    const dbFile = entries['database.sqlite'];
    if (!dbFile || dbFile.byteLength < 100) {
      return {
        valid: false,
        dbSizeBytes: 0,
        assetsCount: 0,
        kbFilesCount: 0,
        secretsIncluded: false,
        error: '备份文件不完整，缺少核心数据',
      };
    }
    const header = Buffer.from(dbFile.slice(0, 16)).toString('utf8');
    if (!header.startsWith('SQLite format 3')) {
      return {
        valid: false,
        dbSizeBytes: 0,
        assetsCount: 0,
        kbFilesCount: 0,
        secretsIncluded: false,
        error: '备份文件已损坏或格式不受支持',
      };
    }

    let manifest: BackupManifest | undefined;
    if (entries['manifest.json']) {
      manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json'])) as BackupManifest;
    }

    return {
      valid: true,
      manifest,
      dbSizeBytes: dbFile.byteLength,
      assetsCount,
      kbFilesCount,
      secretsIncluded: Boolean(manifest?.secretsIncluded),
    };
  } catch (err) {
    console.error('Failed to inspect backup zip:', err);
    return {
      valid: false,
      dbSizeBytes: 0,
      assetsCount: 0,
      kbFilesCount: 0,
      secretsIncluded: false,
      error: '无法读取备份文件，请确认上传的是有效的 NewMind 备份压缩包',
    };
  }
}

function countKbOriginalFiles(): { count: number; sizeBytes: number } {
  const rootDir = getWeKnoraFilesDir();
  if (!fs.existsSync(rootDir)) return { count: 0, sizeBytes: 0 };
  let count = 0;
  let sizeBytes = 0;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(full);
          count++;
          sizeBytes += st.size;
        } catch {}
      }
    }
  };
  walk(rootDir);
  return { count, sizeBytes };
}

export async function getAutoBackupConfig(): Promise<AutoBackupConfig> {
  const db = await getDb();
  const row = (await db.get<Record<string, unknown>>(
    `SELECT auto_backup_enabled, auto_backup_dir, auto_backup_keep,
            auto_backup_include_kb, auto_backup_last_at, auto_backup_last_path,
            auto_backup_last_error
     FROM settings WHERE id = 1`
  )) as Record<string, unknown> | undefined;

  const keepRaw = Number(row?.auto_backup_keep ?? 7);
  const keepCount = Number.isFinite(keepRaw) ? Math.min(30, Math.max(1, Math.floor(keepRaw))) : 7;

  return {
    enabled: Boolean(row?.auto_backup_enabled),
    targetDir: String(row?.auto_backup_dir || '').trim(),
    defaultDir: getAutoBackupDefaultDir(),
    keepCount,
    includeKbFiles: Boolean(row?.auto_backup_include_kb),
    lastBackupAt: row?.auto_backup_last_at ? String(row.auto_backup_last_at) : null,
    lastBackupPath: row?.auto_backup_last_path ? String(row.auto_backup_last_path) : null,
    lastError: row?.auto_backup_last_error ? String(row.auto_backup_last_error) : null,
  };
}

export async function updateAutoBackupConfig(patch: {
  enabled?: boolean;
  targetDir?: string;
  keepCount?: number;
  includeKbFiles?: boolean;
}): Promise<AutoBackupConfig> {
  const current = await getAutoBackupConfig();
  const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
  const nextDir = patch.targetDir !== undefined ? patch.targetDir.trim() : current.targetDir;
  const nextKeep =
    patch.keepCount !== undefined && Number.isFinite(Number(patch.keepCount))
      ? Math.min(30, Math.max(1, Math.floor(Number(patch.keepCount))))
      : current.keepCount;
  const nextIncludeKb =
    patch.includeKbFiles !== undefined ? Boolean(patch.includeKbFiles) : current.includeKbFiles;

  const db = await getDb();
  await db.run(`INSERT OR IGNORE INTO settings (id, license_key) VALUES (1, '')`);
  await db.run(
    `UPDATE settings
     SET auto_backup_enabled = ?,
         auto_backup_dir = ?,
         auto_backup_keep = ?,
         auto_backup_include_kb = ?
     WHERE id = 1`,
    [nextEnabled ? 1 : 0, nextDir, nextKeep, nextIncludeKb ? 1 : 0]
  );
  bumpDomainVersion('settings');
  return getAutoBackupConfig();
}

export async function getBackupEnvironmentInfo(): Promise<{
  dbPath: string;
  dbSizeBytes: number;
  assetsDir: string;
  assetsCount: number;
  kbFilesCount: number;
  kbFilesSizeBytes: number;
  autoBackup: AutoBackupConfig;
}> {
  const dbPath = getDbPath();
  const assetsDir = getNoteAssetsDir();
  const dbSizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  let assetsCount = 0;
  if (fs.existsSync(assetsDir)) {
    try {
      assetsCount = fs.readdirSync(assetsDir).filter((f) => !f.startsWith('.')).length;
    } catch {}
  }
  const kbStats = countKbOriginalFiles();
  const autoBackup = await getAutoBackupConfig();

  return {
    dbPath,
    dbSizeBytes,
    assetsDir,
    assetsCount,
    kbFilesCount: kbStats.count,
    kbFilesSizeBytes: kbStats.sizeBytes,
    autoBackup,
  };
}

async function computeWorkspaceChangeFingerprint(db: NewMindDb): Promise<string> {
  const queries = [
    db.get<{ c: number; m: string | null }>(`SELECT COUNT(*) AS c, MAX(COALESCE(completed_at, created_at)) AS m FROM tasks`),
    db.get<{ c: number; m: string | null }>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM notes`),
    db.get<{ c: number; m: string | null }>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM idea_boards`).catch(() => ({ c: 0, m: null })),
    db.get<{ c: number; m: string | null }>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM agent_sessions`).catch(() => ({ c: 0, m: null })),
    db.get<{ c: number; m: string | null }>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM countdowns`).catch(() => ({ c: 0, m: null })),
    db.get<{ c: number; m: string | null }>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM kb_document_meta`).catch(() => ({ c: 0, m: null })),
  ];
  const results = await Promise.all(queries);
  const raw = results.map((r) => `${r?.c ?? 0}:${r?.m ?? ''}`).join('|');
  return crypto.createHash('sha1').update(raw).digest('hex');
}

export function pruneOldAutoBackups(dirPath: string, keepCount: number): number {
  const resolved = resolveRuntimePath(expandRuntimeHome(dirPath));
  if (!fs.existsSync(resolved)) return 0;

  let entries: string[];
  try {
    entries = fs.readdirSync(resolved);
  } catch {
    return 0;
  }

  const autoFiles = entries
    .filter((name) => name.startsWith(AUTO_BACKUP_PREFIX) && name.endsWith('.newmind-backup.zip'))
    .map((name) => {
      const full = path.join(resolved, name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(full).mtimeMs;
      } catch {}
      return { name, full, mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  let removed = 0;
  for (const stale of autoFiles.slice(Math.max(1, keepCount))) {
    try {
      fs.unlinkSync(stale.full);
      removed++;
    } catch {}
  }
  return removed;
}

const globalForAutoBackup = globalThis as unknown as {
  __newmindAutoBackupRunning?: boolean;
};

/**
 * 执行每日静默自动本地备份与旧包轮转：
 * - 自动备份永远不包含第三方 API Key（includeSecrets = false）；
 * - 距上次自动备份不足 24 小时或工作区数据无变化时静默跳过，避免空转。
 */
export async function runAutoBackupIfDue(options?: { force?: boolean }): Promise<{
  ran: boolean;
  skippedReason?: string;
  savedPath?: string;
  prunedCount?: number;
  error?: string;
}> {
  if (globalForAutoBackup.__newmindAutoBackupRunning) {
    return { ran: false, skippedReason: 'already_running' };
  }
  globalForAutoBackup.__newmindAutoBackupRunning = true;

  try {
    const cfg = await getAutoBackupConfig();
    if (!options?.force && !cfg.enabled) {
      return { ran: false, skippedReason: 'disabled' };
    }

    const db = await getDb();
    const row = (await db.get<{ auto_backup_last_hash?: string | null }>(
      `SELECT auto_backup_last_hash FROM settings WHERE id = 1`
    )) as { auto_backup_last_hash?: string | null } | undefined;

    if (!options?.force && cfg.lastBackupAt) {
      const lastMs = Date.parse(cfg.lastBackupAt);
      if (!Number.isNaN(lastMs) && Date.now() - lastMs < AUTO_BACKUP_INTERVAL_MS) {
        return { ran: false, skippedReason: 'not_due' };
      }
    }

    const fingerprint = await computeWorkspaceChangeFingerprint(db);
    if (!options?.force && row?.auto_backup_last_hash && row.auto_backup_last_hash === fingerprint) {
      return { ran: false, skippedReason: 'no_changes' };
    }

    const targetDir = cfg.targetDir || cfg.defaultDir;
    const exported = await exportBackupToDirectory(targetDir, {
      includeSecrets: false,
      includeKbFiles: cfg.includeKbFiles,
      filenamePrefix: AUTO_BACKUP_PREFIX,
    });
    const prunedCount = pruneOldAutoBackups(targetDir, cfg.keepCount);
    const nowIso = new Date().toISOString();

    await db.run(
      `UPDATE settings
       SET auto_backup_last_at = ?,
           auto_backup_last_path = ?,
           auto_backup_last_hash = ?,
           auto_backup_last_error = NULL
       WHERE id = 1`,
      [nowIso, exported.savedPath, fingerprint]
    );
    bumpDomainVersion('settings');

    return {
      ran: true,
      savedPath: exported.savedPath,
      prunedCount,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '自动备份失败';
    try {
      const db = await getDb();
      await db.run(`UPDATE settings SET auto_backup_last_error = ? WHERE id = 1`, [msg.slice(0, 300)]);
    } catch {}
    return { ran: false, error: msg };
  } finally {
    globalForAutoBackup.__newmindAutoBackupRunning = false;
  }
}

function isSafeArchiveRelativePath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return false;
  if (relPath.startsWith('/') || relPath.endsWith('/')) return false;
  const segments = relPath.split('/');
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && !seg.startsWith('.'));
}

/**
 * 安全恢复 `.newmind-backup.zip` 快照包：
 * 1. 先经 inspectBackupZip 完整校验（体积/条目/SQLite 魔数）；
 * 2. 自动留存当前库恢复前副本 (`database.sqlite.pre-restore-*.bak`)；
 * 3. 安全关闭活跃连接、原子替换主库并清除陈旧 WAL/SHM，随后恢复 note-assets 与可选 kb-files；
 * 4. 重开连接后自动用本机密钥重新加密库中任何可移植明文 API Key。
 */
export async function restoreBackupZip(zipBytes: Uint8Array): Promise<{
  ok: boolean;
  manifest?: BackupManifest;
  restoredAssets: number;
  restoredKbFiles: number;
  safetyBackupPath?: string;
  error?: string;
}> {
  const inspected = inspectBackupZip(zipBytes);
  if (!inspected.valid) {
    return {
      ok: false,
      restoredAssets: 0,
      restoredKbFiles: 0,
      error: inspected.error || '备份文件校验失败',
    };
  }

  let entryCount = 0;
  let totalUncompressed = 0;
  let limitError: string | null = null;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes, {
      filter(file) {
        entryCount++;
        totalUncompressed += file.originalSize || 0;
        if (entryCount > MAX_BACKUP_ENTRIES) {
          limitError = '备份包内文件数量超过安全上限（10000）';
          return false;
        }
        if (totalUncompressed > MAX_BACKUP_UNZIPPED_BYTES) {
          limitError = '备份包解压体积超过 700MB 安全上限';
          return false;
        }
        if (file.name.includes('..') || file.name.startsWith('/') || file.name.includes('\\')) {
          return false;
        }
        return (
          file.name === 'database.sqlite' ||
          file.name.startsWith('note-assets/') ||
          file.name.startsWith('kb-files/')
        );
      },
    });
  } catch (err) {
    console.error('Failed to extract backup zip for restore:', err);
    return {
      ok: false,
      restoredAssets: 0,
      restoredKbFiles: 0,
      error: '解压备份包失败，请检查文件是否完整',
    };
  }

  if (limitError) {
    return { ok: false, restoredAssets: 0, restoredKbFiles: 0, error: limitError };
  }

  const dbBytes = entries['database.sqlite'];
  if (!dbBytes || dbBytes.byteLength < 100) {
    return {
      ok: false,
      restoredAssets: 0,
      restoredKbFiles: 0,
      error: '备份包缺少有效数据库文件',
    };
  }

  const dbPath = getDbPath();
  const assetsDir = getNoteAssetsDir();
  const kbFilesDir = getWeKnoraFilesDir();
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const safetyBackupPath = `${dbPath}.pre-restore-${stamp}.bak`;

  await closeDbConnection();

  try {
    if (fs.existsSync(dbPath)) {
      fs.copyFileSync(dbPath, safetyBackupPath);
    }

    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const tmpDb = `${dbPath}.restore.tmp.${process.pid}`;
    fs.writeFileSync(tmpDb, dbBytes);
    fs.renameSync(tmpDb, dbPath);

    // 清理旧库残留的 WAL / SHM 边车文件，防止与恢复后的新库冲突
    for (const suffix of ['-wal', '-shm']) {
      try {
        if (fs.existsSync(`${dbPath}${suffix}`)) {
          fs.unlinkSync(`${dbPath}${suffix}`);
        }
      } catch {}
    }

    // 恢复 note-assets 附件（严格限制为单层安全文件名）
    let restoredAssets = 0;
    fs.mkdirSync(assetsDir, { recursive: true });
    const resolvedAssetsRoot = path.resolve(assetsDir);
    for (const [name, data] of Object.entries(entries)) {
      if (!name.startsWith('note-assets/') || data.byteLength === 0) continue;
      const base = path.basename(name);
      if (!base || base === '.' || base === '..' || base.startsWith('.')) continue;
      const dest = path.resolve(assetsDir, base);
      if (!dest.startsWith(`${resolvedAssetsRoot}${path.sep}`)) continue;
      fs.writeFileSync(dest, data);
      restoredAssets++;
    }

    // 若备份包含知识库原文档，安全恢复至 weknora-data/files/
    let restoredKbFiles = 0;
    const kbEntries = Object.entries(entries).filter(
      ([name, data]) => name.startsWith('kb-files/') && data.byteLength > 0
    );
    if (kbEntries.length > 0) {
      fs.mkdirSync(kbFilesDir, { recursive: true });
      const resolvedKbRoot = path.resolve(kbFilesDir);
      for (const [name, data] of kbEntries) {
        const rel = name.slice('kb-files/'.length);
        if (!isSafeArchiveRelativePath(rel)) continue;
        const dest = path.resolve(kbFilesDir, ...rel.split('/'));
        if (!dest.startsWith(`${resolvedKbRoot}${path.sep}`)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, data);
        restoredKbFiles++;
      }
    }

    // 失效全量内存缓存与一次性回填/种子标记，并重新初始化连接与 Schema
    bumpDomainVersion(
      'license',
      'settings',
      'brain_settings',
      'kb_settings',
      'kb',
      'tasks',
      'notes',
      'ideas',
      'brain',
      'sessions',
      'mcp'
    );
    try {
      const [{ resetFtsBackfillFlag }, { resetStarterSeedMemoryFlags }] = await Promise.all([
        import('@/lib/brain/fts'),
        import('@/lib/starter-seed'),
      ]);
      resetFtsBackfillFlag();
      resetStarterSeedMemoryFlags();
    } catch {}
    const reopenedDb = await getDb();
    await encryptPlaintextSecretsInDb(reopenedDb);

    return {
      ok: true,
      manifest: inspected.manifest,
      restoredAssets,
      restoredKbFiles,
      safetyBackupPath: fs.existsSync(safetyBackupPath) ? safetyBackupPath : undefined,
    };
  } catch (err) {
    console.error('Failed to restore backup:', err);
    // 尝试回滚到恢复前快照
    try {
      if (fs.existsSync(safetyBackupPath)) {
        fs.copyFileSync(safetyBackupPath, dbPath);
      }
      await getDb();
    } catch {}
    return {
      ok: false,
      restoredAssets: 0,
      restoredKbFiles: 0,
      error: '恢复备份失败，已保留原数据',
    };
  }
}
