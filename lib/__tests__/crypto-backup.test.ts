import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import {
  closeDbConnection,
  getDb,
  getNoteAssetsDir,
  getWeKnoraDataDir,
  openStandaloneSqlite,
} from '@/lib/db';
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  resetVaultKeyCache,
} from '@/lib/crypto-vault';
import {
  createConsistentBackupZip,
  inspectBackupZip,
  pruneOldAutoBackups,
  restoreBackupZip,
  runAutoBackupIfDue,
  updateAutoBackupConfig,
} from '@/lib/backup';
import { listAiProviders, upsertAiProvider } from '@/lib/models/registry';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-backup-test-'));
const originalDbPath = process.env.DATABASE_PATH;

async function switchIsolatedDb(name: string) {
  await closeDbConnection();
  resetVaultKeyCache();
  const dir = path.join(tempRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env.DATABASE_PATH = path.join(dir, 'database.sqlite');
  return dir;
}

after(async () => {
  await closeDbConnection();
  if (originalDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDbPath;
  resetVaultKeyCache();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('crypto-vault & backup security closure', () => {
  it('encrypts and decrypts secrets idempotently and handles legacy plaintext safely', async () => {
    await switchIsolatedDb('vault-only');
    const plain = 'sk-test-secret-value-1234567890';
    const enc = encryptSecret(plain);
    assert.ok(isEncryptedSecret(enc));
    assert.notEqual(enc, plain);
    assert.equal(encryptSecret(enc), enc);
    assert.equal(decryptSecret(enc), plain);
    assert.equal(decryptSecret('legacy-plaintext-key'), 'legacy-plaintext-key');
    assert.equal(decryptSecret('nmenc:v1:bad:tag:cipher'), '');
    assert.equal(encryptSecret(''), '');
  });

  it('stores provider API keys encrypted at rest and scrubs them from default backups', async () => {
    await switchIsolatedDb('backup-redaction');
    const secretKey = 'sk-live-secret-key-abcdef123456';
    await upsertAiProvider({
      id: 'prov-sec-1',
      name: 'Test Cloud',
      kind: 'openai_compat',
      api_base: 'https://api.example.com/v1',
      api_key: secretKey,
      models: ['gpt-4o-mini'],
    });

    // 1. Live SQLite stores ciphertext, while registry hydrates plaintext
    const db = await getDb();
    const rawRow = (await db.get<{ api_key: string }>(
      `SELECT api_key FROM ai_providers WHERE id = ?`,
      ['prov-sec-1']
    ))!;
    assert.ok(isEncryptedSecret(rawRow.api_key));
    assert.ok(!rawRow.api_key.includes(secretKey));

    const hydrated = (await listAiProviders()).find((p) => p.id === 'prov-sec-1');
    assert.equal(hydrated?.api_key, secretKey);

    // 2. Default backup (includeSecrets: false) strips API key completely
    const defaultBackup = await createConsistentBackupZip();
    assert.equal(defaultBackup.manifest.secretsIncluded, false);
    assert.equal(defaultBackup.manifest.kbFilesIncluded, false);

    const inspected = inspectBackupZip(new Uint8Array(defaultBackup.buffer));
    assert.equal(inspected.valid, true);
    assert.equal(inspected.secretsIncluded, false);

    const unzipped = unzipSync(new Uint8Array(defaultBackup.buffer));
    const checkDbPath = path.join(tempRoot, 'scrubbed-check.sqlite');
    fs.writeFileSync(checkDbPath, unzipped['database.sqlite']);
    const snapDb = await openStandaloneSqlite(checkDbPath);
    try {
      const snapRow = await snapDb.get<{ api_key: string }>(
        `SELECT api_key FROM ai_providers WHERE id = ?`,
        ['prov-sec-1']
      );
      assert.equal(snapRow?.api_key, '');
    } finally {
      await snapDb.close();
    }

    // Live DB remains untouched with its encrypted key
    const liveAfter = (await listAiProviders()).find((p) => p.id === 'prov-sec-1');
    assert.equal(liveAfter?.api_key, secretKey);
  });

  it('archives and restores note-assets, KB original files, and portable secrets across machines', async () => {
    await switchIsolatedDb('machine-a');
    const secretKey = 'sk-migrate-key-9876543210';
    await upsertAiProvider({
      id: 'prov-mig',
      name: 'Migration Provider',
      kind: 'deepseek',
      api_base: 'https://api.deepseek.com/v1',
      api_key: secretKey,
      models: ['deepseek-chat'],
    });

    const assetsDir = getNoteAssetsDir();
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'sample.txt'), 'note-asset-payload');

    const kbFilesDir = path.join(getWeKnoraDataDir(), 'files', 'kb-1');
    fs.mkdirSync(kbFilesDir, { recursive: true });
    fs.writeFileSync(path.join(kbFilesDir, 'handbook.md'), '# KB Original Doc');

    const fullBackup = await createConsistentBackupZip({
      includeSecrets: true,
      includeKbFiles: true,
    });
    assert.equal(fullBackup.manifest.secretsIncluded, true);
    assert.equal(fullBackup.manifest.kbFilesIncluded, true);
    assert.equal(fullBackup.manifest.kbFilesCount, 1);

    const inspected = inspectBackupZip(new Uint8Array(fullBackup.buffer));
    assert.equal(inspected.valid, true);
    assert.equal(inspected.assetsCount, 1);
    assert.equal(inspected.kbFilesCount, 1);
    assert.equal(inspected.secretsIncluded, true);

    // Switch to brand-new machine B (different directory & new vault key)
    await switchIsolatedDb('machine-b');
    const restored = await restoreBackupZip(new Uint8Array(fullBackup.buffer));
    assert.equal(restored.ok, true);
    assert.equal(restored.restoredAssets, 1);
    assert.equal(restored.restoredKbFiles, 1);

    assert.equal(
      fs.readFileSync(path.join(getNoteAssetsDir(), 'sample.txt'), 'utf8'),
      'note-asset-payload'
    );
    assert.equal(
      fs.readFileSync(path.join(getWeKnoraDataDir(), 'files', 'kb-1', 'handbook.md'), 'utf8'),
      '# KB Original Doc'
    );

    // Secret was re-encrypted under machine B's vault key and hydrates cleanly
    const dbB = await getDb();
    const rawB = (await dbB.get<{ api_key: string }>(
      `SELECT api_key FROM ai_providers WHERE id = ?`,
      ['prov-mig']
    ))!;
    assert.ok(isEncryptedSecret(rawB.api_key));
    const providersB = await listAiProviders();
    assert.equal(providersB.find((p) => p.id === 'prov-mig')?.api_key, secretKey);
  });

  it('rejects invalid backup zips cleanly', () => {
    const fakeZip = zipSync({
      'database.sqlite': new TextEncoder().encode('NOT_A_VALID_SQLITE_HEADER_AT_ALL_00000000000000000000000000000000000000000000000000000000000000000000'),
    });
    const res = inspectBackupZip(fakeZip);
    assert.equal(res.valid, false);
    assert.ok(res.error);
  });

  it('runs auto-backup rotation and skips unchanged workspace data', async () => {
    const dir = await switchIsolatedDb('auto-backup');
    const outDir = path.join(dir, 'auto-archives');
    await updateAutoBackupConfig({
      enabled: true,
      targetDir: outDir,
      keepCount: 2,
      includeKbFiles: false,
    });

    const first = await runAutoBackupIfDue({ force: true });
    assert.equal(first.ran, true);
    assert.ok(first.savedPath && fs.existsSync(first.savedPath));

    // Not due immediately after running
    const skippedNotDue = await runAutoBackupIfDue();
    assert.equal(skippedNotDue.ran, false);
    assert.equal(skippedNotDue.skippedReason, 'not_due');

    // Backdate last_at by 48h without modifying data -> skips as no_changes
    const db = await getDb();
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    await db.run(`UPDATE settings SET auto_backup_last_at = ? WHERE id = 1`, [twoDaysAgo]);
    const skippedNoChanges = await runAutoBackupIfDue();
    assert.equal(skippedNoChanges.ran, false);
    assert.equal(skippedNoChanges.skippedReason, 'no_changes');

    // Seed synthetic old auto-backup files and verify keepCount=2 pruning
    fs.writeFileSync(path.join(outDir, 'newmind-auto-2025-01-01-00-00-00.newmind-backup.zip'), 'a');
    fs.writeFileSync(path.join(outDir, 'newmind-auto-2025-01-02-00-00-00.newmind-backup.zip'), 'b');
    fs.writeFileSync(path.join(outDir, 'newmind-backup-manual.newmind-backup.zip'), 'keep-manual');
    const pruned = pruneOldAutoBackups(outDir, 2);
    assert.equal(pruned, 1);
    assert.ok(fs.existsSync(path.join(outDir, 'newmind-backup-manual.newmind-backup.zip')));
  });
});
