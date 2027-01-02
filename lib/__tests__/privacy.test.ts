import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_PRIVACY_RULES,
  containsHardSecret,
  isNotePrivate,
  isPathBlocked,
  redactForExternalLlm,
  redactHardSecrets,
} from '@/lib/brain/privacy';

describe('privacy redaction & L0/L1/L2 boundaries', () => {
  it('always redacts L0 hard secrets across providers, URLs, JWTs, and .env blocks', () => {
    const sample = [
      'OPENAI_API_KEY=sk-proj-abc123456789012345678901234',
      'ANTHROPIC=sk-ant-api03-1234567890abcdefghij12345',
      'GH=ghp_1234567890abcdefghijklmnop',
      'AWS=AKIAIOSFODNN7EXAMPLE',
      'DB=postgres://admin:supersecret@db.internal:5432/prod',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature_part_xyz',
      '{"api_key": "K9x!mP2qR7vL4nW8zB3cF6hJ1"}',
    ].join('\n');

    assert.equal(containsHardSecret(sample), true);
    const res = redactHardSecrets(sample);
    assert.ok(res.redactedCount >= 6);
    assert.ok(!res.text.includes('sk-proj-'));
    assert.ok(!res.text.includes('sk-ant-'));
    assert.ok(!res.text.includes('ghp_123456'));
    assert.ok(!res.text.includes('AKIAIOSFODNN7EXAMPLE'));
    assert.ok(!res.text.includes('supersecret'));
    assert.ok(!res.text.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!res.text.includes('K9x!mP2qR7vL4nW8zB3cF6hJ1'));
  });

  it('redacts L1 PII & custom terms for cloud models while keeping L0 active for local models', () => {
    const text = '联系我 user@example.com 或 13812345678，项目代号 ApolloX，密钥 sk-1234567890abcdefghijklmnop';

    const cloud = redactForExternalLlm(text, {
      enabled: true,
      isLocalModel: false,
      rules: { ...DEFAULT_PRIVACY_RULES, customTerms: ['ApolloX'] },
    });
    assert.ok(!cloud.text.includes('user@example.com'));
    assert.ok(!cloud.text.includes('13812345678'));
    assert.ok(!cloud.text.includes('ApolloX'));
    assert.ok(!cloud.text.includes('sk-1234567890'));

    const local = redactForExternalLlm(text, {
      enabled: true,
      isLocalModel: true,
      rules: { ...DEFAULT_PRIVACY_RULES, customTerms: ['ApolloX'] },
    });
    assert.ok(local.text.includes('user@example.com'));
    assert.ok(!local.text.includes('sk-1234567890'));
  });

  it('enforces L2 note privacy tags with strict tag boundary matching', () => {
    assert.equal(isNotePrivate({ tags: ['private'] }), true);
    assert.equal(isNotePrivate({ tags: ['#机密/财务'] }), true);
    assert.equal(isNotePrivate({ content: '正文末尾提到 #no-ai 不外发' }), true);
    assert.equal(isNotePrivate({ content: '普通笔记 #private-notes 不应误杀' }), false);
  });

  it('enforces L2 blocked paths for builtin sensitive dirs and custom rules', () => {
    assert.equal(isPathBlocked('/Users/demo/.ssh/keys'), true);
    assert.equal(isPathBlocked('/Users/demo/.aws'), true);
    assert.equal(
      isPathBlocked('/Users/demo/work/secret-repo/sub', {
        ...DEFAULT_PRIVACY_RULES,
        blockedPaths: ['secret-repo'],
      }),
      true
    );
    assert.equal(
      isPathBlocked('/Users/demo/work/public-repo', {
        ...DEFAULT_PRIVACY_RULES,
        blockedPaths: ['secret-repo'],
      }),
      false
    );
  });
});
