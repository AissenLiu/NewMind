import fs from 'node:fs';
import path from 'node:path';
import { zip, unzipSync } from 'fflate';
import { closeDbConnection, getDb, getDbPath, getNoteAssetsDir } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import {
  expandRuntimeHome,
  getRuntimeTmpDir,
  joinRuntimePath,
  resolveRuntimePath,
} from '@/lib/runtime-paths';

const MAX_BACKUP_ZIP_BYTES = 200 * 1024 * 1024;
const MAX_BACKUP_UNZIPPED_BYTES = 350 * 1024 * 1024;
const MAX_BACKUP_ENTRIES = 5000;

function zipAsync(files: Record<string, Uint8Array>, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, { level }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

export interface BackupManifest {
  app: 'NewMind';
  version: '3.0.0';
  createdAt: string;
  dbSizeBytes: number;
  assetsCount: number;
  counts: {
    tasks: number;
    notes: number;
    sessions: number;
    ideas?: number;
  };
}

function escapeSqlString(raw: string): string {
  return raw.replace(/'/g, "''");
}

/**
 * 使用 SQLite 原生 `VACUUM INTO` 创建 100% 事务一致的整库快照（不中断 WAL 并发读写），
 * 并与 `note-assets/` 及 `manifest.json` 一起异步打包为 `.newmind-backup.zip`。
 */
export async function createConsistentBackupZip(): Promise<{
  filename: string;
  buffer: Buffer;
  manifest: BackupManifest;
}> {
  const db = await getDb();
  const tmpDir = fs.mkdtempSync(joinRuntimePath(getRuntimeTmpDir(), 'newmind-backup-'));
  const snapshotPath = joinRuntimePath(tmpDir, 'database.sqlite');

  try {
    // 原子化一致性整库快照：自动合并 WAL 日志并压缩碎片，安全无锁冲突
    await db.exec(`VACUUM INTO '${escapeSqlString(snapshotPath)}'`);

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
        const full = path.join(assetsDir, entry);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && stat.size <= 30 * 1024 * 1024) {
            files[`note-assets/${entry}`] = new Uint8Array(fs.readFileSync(full));
            assetsCount++;
          }
        } catch {}
      }
    }

    const now = new Date();
    const manifest: BackupManifest = {
      app: 'NewMind',
      version: '3.0.0',
      createdAt: now.toISOString(),
      dbSizeBytes: dbBytes.byteLength,
      assetsCount,
      counts: {
        tasks: Number(tasksRow?.c ?? 0),
        notes: Number(notesRow?.c ?? 0),
        sessions: Number(sessRow?.c ?? 0),
        ideas: Number(ideasRow?.c ?? 0),
      },
    };
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));

    const zipped = await zipAsync(files, 6);
    const stamp = now.toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const filename = `newmind-backup-${stamp}.newmind-backup.zip`;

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
export async function exportBackupToDirectory(targetDir: string): Promise<{
  savedPath: string;
  sizeBytes: number;
  manifest: BackupManifest;
}> {
  const expanded = resolveRuntimePath(expandRuntimeHome(targetDir));
  fs.mkdirSync(expanded, { recursive: true });
  const { filename, buffer, manifest } = await createConsistentBackupZip();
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
  error?: string;
} {
  if (zipBytes.byteLength > MAX_BACKUP_ZIP_BYTES) {
    return {
      valid: false,
      dbSizeBytes: 0,
      assetsCount: 0,
      error: '备份压缩包体积超过 200MB 安全上限',
    };
  }

  try {
    let entryCount = 0;
    let totalUncompressed = 0;
    let limitError: string | null = null;
    let assetsCount = 0;

    const entries = unzipSync(zipBytes, {
      filter(file) {
        entryCount++;
        totalUncompressed += file.originalSize || 0;
        if (entryCount > MAX_BACKUP_ENTRIES) {
          limitError = '备份包内文件数量超过安全上限（5000）';
          return false;
        }
        if (totalUncompressed > MAX_BACKUP_UNZIPPED_BYTES) {
          limitError = '备份包解压体积超过 350MB 安全上限';
          return false;
        }
        if (file.name.startsWith('note-assets/')) {
          assetsCount++;
          // 校验阶段无需把所有附件内容解到内存，仅解压核心数据库与 manifest
          return false;
        }
        return file.name === 'database.sqlite' || file.name === 'manifest.json';
      },
    });

    if (limitError) {
      return { valid: false, dbSizeBytes: 0, assetsCount: 0, error: limitError };
    }

    const dbFile = entries['database.sqlite'];
    if (!dbFile || dbFile.byteLength < 100) {
      return { valid: false, dbSizeBytes: 0, assetsCount: 0, error: '备份文件不完整，缺少核心数据' };
    }
    const header = Buffer.from(dbFile.slice(0, 16)).toString('utf8');
    if (!header.startsWith('SQLite format 3')) {
      return { valid: false, dbSizeBytes: 0, assetsCount: 0, error: '备份文件已损坏或格式不受支持' };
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
    };
  } catch (err) {
    console.error('Failed to inspect backup zip:', err);
    return {
      valid: false,
      dbSizeBytes: 0,
      assetsCount: 0,
      error: '无法读取备份文件，请确认上传的是有效的 NewMind 备份压缩包',
    };
  }
}

export async function getBackupEnvironmentInfo(): Promise<{
  dbPath: string;
  dbSizeBytes: number;
  assetsDir: string;
  assetsCount: number;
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
  return { dbPath, dbSizeBytes, assetsDir, assetsCount };
}

/**
 * 安全恢复 `.newmind-backup.zip` 快照包：
 * 1. 先经 inspectBackupZip 完整校验（体积/条目/SQLite 魔数）；
 * 2. 自动留存当前库恢复前副本 (`database.sqlite.pre-restore-*.bak`)；
 * 3. 安全关闭活跃连接、原子替换主库并清除陈旧 WAL/SHM，随后恢复 note-assets 并重开连接。
 */
export async function restoreBackupZip(zipBytes: Uint8Array): Promise<{
  ok: boolean;
  manifest?: BackupManifest;
  restoredAssets: number;
  safetyBackupPath?: string;
  error?: string;
}> {
  const inspected = inspectBackupZip(zipBytes);
  if (!inspected.valid) {
    return { ok: false, restoredAssets: 0, error: inspected.error || '备份文件校验失败' };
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
          limitError = '备份包内文件数量超过安全上限（5000）';
          return false;
        }
        if (totalUncompressed > MAX_BACKUP_UNZIPPED_BYTES) {
          limitError = '备份包解压体积超过 350MB 安全上限';
          return false;
        }
        if (file.name.includes('..') || file.name.startsWith('/') || file.name.includes('\\')) {
          return false;
        }
        return file.name === 'database.sqlite' || file.name.startsWith('note-assets/');
      },
    });
  } catch (err) {
    console.error('Failed to extract backup zip for restore:', err);
    return { ok: false, restoredAssets: 0, error: '解压备份包失败，请检查文件是否完整' };
  }

  if (limitError) {
    return { ok: false, restoredAssets: 0, error: limitError };
  }

  const dbBytes = entries['database.sqlite'];
  if (!dbBytes || dbBytes.byteLength < 100) {
    return { ok: false, restoredAssets: 0, error: '备份包缺少有效数据库文件' };
  }

  const dbPath = getDbPath();
  const assetsDir = getNoteAssetsDir();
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
    await getDb();

    return {
      ok: true,
      manifest: inspected.manifest,
      restoredAssets,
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
    return { ok: false, restoredAssets: 0, error: '恢复备份失败，已保留原数据' };
  }
}
