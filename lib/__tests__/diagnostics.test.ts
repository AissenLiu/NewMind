import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { closeDbConnection } from '@/lib/db';
import { resetVaultKeyCache } from '@/lib/crypto-vault';
import { upsertAiProvider, setSceneBinding } from '@/lib/models/registry';
import { generateDiagnosticReport, sanitizeDiagnosticText } from '@/lib/diagnostics';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-diag-test-'));
const originalDbPath = process.env.DATABASE_PATH;

after(async () => {
  await closeDbConnection();
  resetVaultKeyCache();
  if (originalDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDbPath;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('redacted diagnostic report', () => {
  it('sanitizes home directories, usernames, and secrets', () => {
    const raw = `Path ${os.homedir()}/secret/db.sqlite and /Users/alice/docs with sk-ant-api03-1234567890abcdefghijklmnop`;
    const clean = sanitizeDiagnosticText(raw);
    assert.ok(!clean.includes('alice'));
    assert.ok(!clean.includes('sk-ant-api03'));
  });

  it('generates report containing model slots without leaking API keys', async () => {
    await closeDbConnection();
    resetVaultKeyCache();
    process.env.DATABASE_PATH = path.join(tempRoot, 'diag.sqlite');

    const secretKey = 'sk-diag-super-secret-9999999999999';
    const prov = await upsertAiProvider({
      id: 'prov-diag',
      name: 'Diag Provider',
      kind: 'deepseek',
      api_base: 'https://api.deepseek.com/v1',
      api_key: secretKey,
      models: ['deepseek-chat'],
    });
    await setSceneBinding({
      scene: 'chat_main',
      provider_id: prov.id,
      model_name: 'deepseek-chat',
    });

    const report = await generateDiagnosticReport();
    assert.ok(report.markdown.includes('deepseek-chat'));
    assert.ok(report.markdown.includes('SQLite 驱动'));
    assert.ok(!report.markdown.includes(secretKey));
    assert.ok(report.filename.endsWith('.md'));
  });
});
