#!/usr/bin/env node
/**
 * Focusflow Pro 离线激活码签发工具（Ed25519）
 *
 * 用法：
 *   1. 初始化密钥对（仅首次执行，私钥保存在 .license-secrets/private.pem，严禁提交到 Git）：
 *      node scripts/license-keygen.mjs init
 *
 *   2. 签发一枚 Pro 激活码：
 *      node scripts/license-keygen.mjs issue --holder "买家昵称或邮箱" --order "WX2026121901"
 *
 *   3. 批量签发卡网专用卡密（每行 1 枚，输出至 .license-secrets/ 目录，直接导入卡网）：
 *      node scripts/license-keygen.mjs batch --count 200 --prefix WZYP --holder "Focusflow Pro 授权用户"
 *
 *   4. 本地校验激活码：
 *      node scripts/license-keygen.mjs verify "FFPRO-..."
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SECRETS_DIR = path.resolve(process.cwd(), '.license-secrets');
const PRIVATE_KEY_PATH = path.join(SECRETS_DIR, 'private.pem');
const PUBLIC_KEY_PATH = path.join(SECRETS_DIR, 'public.pem');

function parseArgs(argv) {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        result[key] = next;
        i++;
      } else {
        result[key] = true;
      }
    } else {
      result._.push(arg);
    }
  }
  return result;
}

function cmdInit(force = false) {
  if (fs.existsSync(PRIVATE_KEY_PATH) && !force) {
    console.log('密钥对已存在：', SECRETS_DIR);
    console.log('如需重新生成（会导致旧激活码失效），请附加 --force 参数。');
    console.log('\n当前公钥 PEM：\n');
    console.log(fs.readFileSync(PUBLIC_KEY_PATH, 'utf8'));
    return;
  }

  fs.mkdirSync(SECRETS_DIR, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  fs.writeFileSync(PRIVATE_KEY_PATH, privateKey, { mode: 0o600 });
  fs.writeFileSync(PUBLIC_KEY_PATH, publicKey, { mode: 0o644 });

  console.log('✅ Ed25519 密钥对已生成并保存至 .license-secrets/（已加入 .gitignore，严禁上传！）\n');
  console.log('请确保 lib/license.ts 中的 LICENSE_PUBLIC_KEY_PEM 与下方公钥一致：\n');
  console.log(publicKey);
}

function signPayload(privateKeyPem, payload) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem);
  const sigB64 = signature.toString('base64url');
  return `FFPRO-${payloadB64}.${sigB64}`;
}

function cmdIssue(args) {
  if (!fs.existsSync(PRIVATE_KEY_PATH)) {
    console.error('❌ 未找到私钥 .license-secrets/private.pem，请先运行：node scripts/license-keygen.mjs init');
    process.exit(1);
  }

  const holder = String(args.holder || '').trim();
  if (!holder) {
    console.error('❌ 请提供 --holder 参数（如买家昵称或邮箱），例如：');
    console.error('   node scripts/license-keygen.mjs issue --holder "alice@example.com" --order "WX001"');
    process.exit(1);
  }

  const order = String(args.order || `ORD-${Date.now().toString(36).toUpperCase()}`).trim();
  const issuedAt = new Date().toISOString().slice(0, 10);
  const payload = {
    v: 1,
    tier: 'pro',
    holder,
    order,
    issuedAt,
  };

  const privateKeyPem = fs.readFileSync(PRIVATE_KEY_PATH, 'utf8');
  const licenseKey = signPayload(privateKeyPem, payload);

  console.log('\n🎉 Focusflow Pro 激活码签发成功：\n');
  console.log(licenseKey);
  console.log('\n授权信息：', JSON.stringify(payload, null, 2));
}

function cmdBatch(args) {
  if (!fs.existsSync(PRIVATE_KEY_PATH) || !fs.existsSync(PUBLIC_KEY_PATH)) {
    console.error('❌ 未找到密钥对 .license-secrets/，请先运行：node scripts/license-keygen.mjs init');
    process.exit(1);
  }

  const count = Math.max(1, Math.min(10000, Math.trunc(Number(args.count || 100))));
  const prefix = String(args.prefix || 'CARD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  const holder = String(args.holder || 'Focusflow Pro 授权用户').trim();
  const issuedAt = new Date().toISOString().slice(0, 10);
  const dateCompact = issuedAt.replace(/-/g, '');
  const outName = String(
    args.out || `focusflow-pro-keys-${dateCompact}-${count}.txt`
  ).trim();
  const outPath = path.isAbsolute(outName) ? outName : path.join(SECRETS_DIR, outName);

  const privateKeyPem = fs.readFileSync(PRIVATE_KEY_PATH, 'utf8');
  const publicKeyPem = fs.readFileSync(PUBLIC_KEY_PATH, 'utf8');

  const keys = [];
  const seen = new Set();
  const padWidth = String(count).length;

  for (let i = 1; i <= count; i++) {
    const seq = String(i).padStart(padWidth, '0');
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    const order = `${prefix}-${dateCompact}-${seq}-${rand}`;
    const key = signPayload(privateKeyPem, {
      v: 1,
      tier: 'pro',
      holder,
      order,
      issuedAt,
    });

    // Self-verify every generated key immediately
    const [payloadB64, sigB64] = key.slice('FFPRO-'.length).split('.');
    const ok = crypto.verify(
      null,
      Buffer.from(payloadB64, 'utf8'),
      publicKeyPem,
      Buffer.from(sigB64, 'base64url')
    );
    if (!ok || seen.has(key)) {
      throw new Error(`第 ${i} 枚激活码校验失败或重复`);
    }
    seen.add(key);
    keys.push(key);
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${keys.join('\n')}\n`, { mode: 0o600 });

  console.log(`✅ 已批量签发并通过验签 ${keys.length} 枚 Focusflow Pro 离线激活码！`);
  console.log(`📄 导出路径（每行 1 枚，可直接导入卡网）：${outPath}`);
  console.log(`🔑 首条示例：${keys[0]}`);
  console.log(`🔑 末条示例：${keys[keys.length - 1]}`);
}

function cmdVerify(rawKey) {
  if (!rawKey) {
    console.error('❌ 请传入待校验的激活码：node scripts/license-keygen.mjs verify "FFPRO-..."');
    process.exit(1);
  }
  if (!fs.existsSync(PUBLIC_KEY_PATH)) {
    console.error('❌ 未找到公钥 .license-secrets/public.pem');
    process.exit(1);
  }

  const trimmed = String(rawKey).trim();
  if (!trimmed.startsWith('FFPRO-')) {
    console.error('❌ 格式错误：激活码必须以 FFPRO- 开头');
    process.exit(1);
  }

  const body = trimmed.slice('FFPRO-'.length);
  const [payloadB64, sigB64] = body.split('.');
  if (!payloadB64 || !sigB64) {
    console.error('❌ 格式错误：缺少载荷或签名段');
    process.exit(1);
  }

  const publicKeyPem = fs.readFileSync(PUBLIC_KEY_PATH, 'utf8');
  const ok = crypto.verify(
    null,
    Buffer.from(payloadB64, 'utf8'),
    publicKeyPem,
    Buffer.from(sigB64, 'base64url')
  );

  if (!ok) {
    console.error('❌ 签名校验失败：激活码无效或已被篡改');
    process.exit(1);
  }

  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  console.log('✅ 激活码有效！');
  console.log(JSON.stringify(payload, null, 2));
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

if (cmd === 'init') {
  cmdInit(Boolean(args.force));
} else if (cmd === 'issue') {
  cmdIssue(args);
} else if (cmd === 'batch') {
  cmdBatch(args);
} else if (cmd === 'verify') {
  cmdVerify(args._[1]);
} else {
  console.log(`Focusflow Pro 离线激活码工具

命令：
  node scripts/license-keygen.mjs init [--force]
  node scripts/license-keygen.mjs issue --holder "用户昵称/邮箱" [--order "订单号"]
  node scripts/license-keygen.mjs batch --count 200 [--prefix WZYP] [--holder "Focusflow Pro 授权用户"] [--out 文件名.txt]
  node scripts/license-keygen.mjs verify "FFPRO-..."
`);
}
