import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';
import { getDb, getDbPath, getNoteAssetsDir } from '@/lib/db';

export interface BackupManifest {
  app: 'NewMind';
  version: '3.0.0';
  createdAt: string;
  dbSizeBytes: number;
  assetsCount: number;
  counts: {
    tasks: number;
    notes: number;
    memories: number;
    sessions: number;
  };
}

function escapeSqlString(raw: string): string {
  return raw.replace(/'/g, "''");
}

function expandHome(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * 使用 SQLite 原生 `VACUUM INTO` 创建 100% 事务一致的整库快照（不中断 WAL 并发读写），
 * 并与 `note-assets/` 及 `manifest.json` 一起打包为 `.newmind-backup.zip`。
 */
export async function createConsistentBackupZip(): Promise<{
  filename: string;
  buffer: Buffer;
  manifest: BackupManifest;
}> {
  const db = await getDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-backup-'));
  const snapshotPath = path.join(tmpDir, 'database.sqlite');

  try {
    // 原子化一致性整库快照：自动合并 WAL 日志并压缩碎片，安全无锁冲突
    await db.exec(`VACUUM INTO '${escapeSqlString(snapshotPath)}'`);

    const [tasksRow, notesRow, memRow, sessRow] = await Promise.all([
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM tasks`),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM notes`),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM brain_memories`),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM agent_sessions`),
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
        memories: Number(memRow?.c ?? 0),
        sessions: Number(sessRow?.c ?? 0),
      },
    };
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));

    const zipped = zipSync(files, { level: 6 });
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
  const expanded = path.resolve(expandHome(targetDir));
  fs.mkdirSync(expanded, { recursive: true });
  const { filename, buffer, manifest } = await createConsistentBackupZip();
  const savedPath = path.join(expanded, filename);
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
 */
export function inspectBackupZip(zipBytes: Uint8Array): {
  valid: boolean;
  manifest?: BackupManifest;
  dbSizeBytes: number;
  assetsCount: number;
  error?: string;
} {
  try {
    const entries = unzipSync(zipBytes);
    const dbFile = entries['database.sqlite'];
    if (!dbFile || dbFile.byteLength < 100) {
      return { valid: false, dbSizeBytes: 0, assetsCount: 0, error: '备份包缺少有效的 database.sqlite 文件' };
    }
    const header = Buffer.from(dbFile.slice(0, 16)).toString('utf8');
    if (!header.startsWith('SQLite format 3')) {
      return { valid: false, dbSizeBytes: 0, assetsCount: 0, error: 'database.sqlite 文件头校验失败，非合法 SQLite 数据库' };
    }

    let manifest: BackupManifest | undefined;
    if (entries['manifest.json']) {
      manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json'])) as BackupManifest;
    }

    const assetsCount = Object.keys(entries).filter((k) => k.startsWith('note-assets/')).length;
    return {
      valid: true,
      manifest,
      dbSizeBytes: dbFile.byteLength,
      assetsCount,
    };
  } catch (err) {
    return {
      valid: false,
      dbSizeBytes: 0,
      assetsCount: 0,
      error: err instanceof Error ? err.message : '无法解析备份压缩包',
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
