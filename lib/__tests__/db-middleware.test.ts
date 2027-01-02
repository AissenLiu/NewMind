import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { NextRequest } from 'next/server';
import { closeDbConnection, getDb } from '@/lib/db';
import { middleware } from '@/middleware';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-db-mw-test-'));
const originalDbPath = process.env.DATABASE_PATH;

after(async () => {
  await closeDbConnection();
  if (originalDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDbPath;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('SQLite transaction serialization & SAVEPOINTs', () => {
  it('serializes concurrent transactions and supports nested SAVEPOINT rollback', async () => {
    await closeDbConnection();
    process.env.DATABASE_PATH = path.join(tempRoot, 'tx.sqlite');
    const db = await getDb();

    // Concurrent transactions execute cleanly without SQLite nested BEGIN errors
    await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        db.transaction(async (tx) => {
          await tx.run(
            `INSERT INTO tasks (id, text, completed, date, sort_order, created_at)
             VALUES (?, ?, 0, '2027-01-02', ?, datetime('now'))`,
            [`tx-task-${idx}`, `Task ${idx}`, idx]
          );
        })
      )
    );

    const countRow = await db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM tasks WHERE id LIKE 'tx-task-%'`
    );
    assert.equal(countRow?.c, 8);

    // Nested SAVEPOINT rollback leaves outer transaction intact
    await db.transaction(async (outer) => {
      await outer.run(
        `INSERT INTO tasks (id, text, completed, date, sort_order, created_at)
         VALUES ('outer-kept', 'Outer Kept', 0, '2027-01-02', 0, datetime('now'))`
      );
      await assert.rejects(() =>
        outer.transaction(async (inner) => {
          await inner.run(
            `INSERT INTO tasks (id, text, completed, date, sort_order, created_at)
             VALUES ('inner-rolled', 'Inner Rolled', 0, '2027-01-02', 1, datetime('now'))`
          );
          throw new Error('force inner rollback');
        })
      );
    });

    const outerRow = await db.get(`SELECT id FROM tasks WHERE id = 'outer-kept'`);
    const innerRow = await db.get(`SELECT id FROM tasks WHERE id = 'inner-rolled'`);
    assert.ok(outerRow);
    assert.equal(innerRow, undefined);
  });
});

describe('local API security middleware', () => {
  function makeReq(url: string, init: { method?: string; headers?: Record<string, string> }) {
    return new NextRequest(url, {
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
    });
  }

  it('allows valid local requests and blocks DNS rebinding & cross-site CSRF', () => {
    const okLocal = middleware(
      makeReq('http://127.0.0.1:38749/api/tasks', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:38749',
          origin: 'http://127.0.0.1:38749',
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
      })
    );
    assert.equal(okLocal.status, 200);

    // DNS rebinding host rejected
    const badHost = middleware(
      makeReq('http://evil.local:38749/api/tasks', {
        headers: { host: 'evil.local:38749' },
      })
    );
    assert.equal(badHost.status, 403);

    // Cross-port localhost origin rejected
    const crossPort = middleware(
      makeReq('http://127.0.0.1:38749/api/tasks', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:38749',
          origin: 'http://127.0.0.1:9999',
          'content-type': 'application/json',
        },
      })
    );
    assert.equal(crossPort.status, 403);

    // Cross-site fetch rejected
    const crossSite = middleware(
      makeReq('http://127.0.0.1:38749/api/tasks', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:38749',
          'sec-fetch-site': 'cross-site',
        },
      })
    );
    assert.equal(crossSite.status, 403);

    // Simple-form text/plain CSRF payload rejected on mutating API
    const textPlain = middleware(
      makeReq('http://127.0.0.1:38749/api/tasks', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:38749',
          origin: 'http://127.0.0.1:38749',
          'sec-fetch-site': 'same-origin',
          'content-type': 'text/plain',
        },
      })
    );
    assert.equal(textPlain.status, 415);
  });
});
