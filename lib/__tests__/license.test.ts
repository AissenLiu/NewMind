import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { closeDbConnection, getDb } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import {
  activateLicenseKey,
  checkProWriteAccess,
  deactivateLicenseKey,
  getLicenseStatus,
  maskLicenseKey,
  startLocalTrial,
  verifyLicenseKey,
} from '@/lib/license';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-license-test-'));
const originalDbPath = process.env.DATABASE_PATH;
const originalPubKey = process.env.NEWMIND_LICENSE_PUBLIC_KEY;

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const testPublicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

function signTestLicense(payload: Record<string, unknown>): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), privateKey).toString('base64url');
  return `NMPRO-${payloadB64}.${sigB64}`;
}

async function resetTestDb(name: string) {
  await closeDbConnection();
  process.env.DATABASE_PATH = path.join(tempRoot, `${name}.sqlite`);
  process.env.NEWMIND_LICENSE_PUBLIC_KEY = testPublicPem;
  bumpDomainVersion('license');
}

after(async () => {
  await closeDbConnection();
  if (originalDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDbPath;
  if (originalPubKey === undefined) delete process.env.NEWMIND_LICENSE_PUBLIC_KEY;
  else process.env.NEWMIND_LICENSE_PUBLIC_KEY = originalPubKey;
  bumpDomainVersion('license');
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('Ed25519 license & 14-day trial state machine', () => {
  it('verifies valid NMPRO tokens and rejects malformed or tampered keys', () => {
    process.env.NEWMIND_LICENSE_PUBLIC_KEY = testPublicPem;
    const validKey = signTestLicense({
      v: 1,
      tier: 'pro',
      holder: 'Aissen',
      order: 'ORD-2027-001',
      issuedAt: '2027-01-01',
    });

    const ok = verifyLicenseKey(validKey);
    assert.equal(ok.valid, true);
    if (ok.valid) {
      assert.equal(ok.payload.holder, 'Aissen');
      assert.equal(ok.payload.order, 'ORD-2027-001');
    }

    // Tampered character invalidates Ed25519 signature
    const tampered = `${validKey.slice(0, -2)}${validKey.endsWith('AA') ? 'BB' : 'AA'}`;
    assert.equal(verifyLicenseKey(tampered).valid, false);
    assert.equal(verifyLicenseKey('INVALID-KEY').valid, false);
    assert.equal(verifyLicenseKey('').valid, false);
    assert.ok(maskLicenseKey(validKey).includes('••••••'));
  });

  it('transitions cleanly through not_started -> active -> expired (read-only) -> licensed -> unbound', async () => {
    await resetTestDb('lifecycle');

    const initial = await getLicenseStatus();
    assert.equal(initial.trialState, 'not_started');
    assert.equal(initial.active, false);
    assert.equal((await checkProWriteAccess()).allowed, false);

    // Start 14-day local trial
    const trialing = await startLocalTrial();
    assert.equal(trialing.trialState, 'active');
    assert.equal(trialing.active, true);
    assert.equal(trialing.readOnlyFallback, false);
    assert.ok(trialing.trialDaysRemaining >= 13);
    assert.equal((await checkProWriteAccess()).allowed, true);

    // Simulate 16 days elapsed -> expired read-only fallback
    const db = await getDb();
    const sixteenDaysAgo = new Date(Date.now() - 16 * 24 * 60 * 60 * 1000).toISOString();
    await db.run(
      `UPDATE settings SET trial_started_at = ?, trial_last_seen_at = ? WHERE id = 1`,
      [sixteenDaysAgo, new Date().toISOString()]
    );
    bumpDomainVersion('license');

    const expired = await getLicenseStatus();
    assert.equal(expired.trialState, 'expired');
    assert.equal(expired.active, false);
    assert.equal(expired.readOnlyFallback, true);
    assert.equal((await checkProWriteAccess()).allowed, false);

    // Cannot re-start trial once expired
    await assert.rejects(() => startLocalTrial());

    // Clock rollback cannot resurrect an expired trial if trial_last_seen_at is already past expiry
    const futureLastSeen = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    const thirteenDaysAgo = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000).toISOString();
    await db.run(
      `UPDATE settings SET trial_started_at = ?, trial_last_seen_at = ? WHERE id = 1`,
      [thirteenDaysAgo, futureLastSeen]
    );
    bumpDomainVersion('license');
    const stillExpired = await getLicenseStatus();
    assert.equal(stillExpired.trialState, 'expired');

    // Activate permanent Pro license
    const validKey = signTestLicense({
      v: 1,
      tier: 'pro',
      holder: 'Pro User',
      order: 'ORD-99',
      issuedAt: '2027-01-02',
    });
    const licensed = await activateLicenseKey(validKey);
    assert.equal(licensed.licensed, true);
    assert.equal(licensed.active, true);
    assert.equal(licensed.trialState, 'licensed');
    assert.equal((await checkProWriteAccess()).allowed, true);

    // Unbind returns to expired read-only state
    const unbound = await deactivateLicenseKey();
    assert.equal(unbound.licensed, false);
    assert.equal(unbound.trialState, 'expired');
  });
});
