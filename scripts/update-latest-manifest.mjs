import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * 合并生成 Tauri v2 自动更新所需的 latest.json 清单。
 *
 * 用法示例：
 *   node scripts/update-latest-manifest.mjs \
 *     --tag v3.1.0 \
 *     --out dist/latest.json \
 *     --base dist/existing-latest.json \
 *     --notes "NewMind v3.1.0 更新" \
 *     --entry "darwin-aarch64=https://.../NewMind-macos-arm64.app.tar.gz::dist/NewMind-macos-arm64.app.tar.gz.sig"
 */

function parseArgs(argv) {
  const args = {
    tag: '',
    out: '',
    base: '',
    notes: '',
    entries: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === '--tag' && next) {
      args.tag = next;
      i += 1;
    } else if (key === '--out' && next) {
      args.out = next;
      i += 1;
    } else if (key === '--base' && next) {
      args.base = next;
      i += 1;
    } else if (key === '--notes' && next) {
      args.notes = next;
      i += 1;
    } else if (key === '--entry' && next) {
      args.entries.push(next);
      i += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.tag || !args.out) {
  console.error('缺少必填参数：--tag 与 --out');
  process.exit(1);
}

const version = args.tag.replace(/^v/i, '').trim();
if (!version) {
  console.error(`无效的版本号标签：${args.tag}`);
  process.exit(1);
}

let platforms = {};
let existingNotes = '';

if (args.base && existsSync(args.base)) {
  try {
    const parsed = JSON.parse(readFileSync(args.base, 'utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      String(parsed.version || '').replace(/^v/i, '').trim() === version &&
      parsed.platforms &&
      typeof parsed.platforms === 'object'
    ) {
      platforms = { ...parsed.platforms };
      if (typeof parsed.notes === 'string') {
        existingNotes = parsed.notes;
      }
      console.log(
        `ℹ️ 已加载同版本 (${version}) 既有清单平台：${Object.keys(platforms).join(', ') || '无'}`
      );
    }
  } catch (err) {
    console.warn(`⚠️ 读取既有清单失败，将重新生成：${err instanceof Error ? err.message : String(err)}`);
  }
}

let addedCount = 0;

for (const raw of args.entries) {
  const eqIdx = raw.indexOf('=');
  const sepIdx = raw.lastIndexOf('::');
  if (eqIdx <= 0 || sepIdx <= eqIdx) {
    console.warn(`⚠️ 跳过格式不合法的 entry：${raw}`);
    continue;
  }

  const platform = raw.slice(0, eqIdx).trim();
  const url = raw.slice(eqIdx + 1, sepIdx).trim();
  const sigPath = raw.slice(sepIdx + 2).trim();

  if (!platform || !url || !sigPath) {
    continue;
  }
  if (!existsSync(sigPath)) {
    console.log(`ℹ️ 未找到签名文件 ${sigPath}，跳过平台 ${platform}`);
    continue;
  }

  const signature = readFileSync(sigPath, 'utf8').trim();
  if (!signature) {
    console.warn(`⚠️ 签名文件为空 ${sigPath}，跳过平台 ${platform}`);
    continue;
  }

  platforms[platform] = { signature, url };
  addedCount += 1;
  console.log(`✅ 写入平台 ${platform} -> ${url}`);
}

if (Object.keys(platforms).length === 0) {
  console.log('⚠️ 未找到任何已签名的更新包（可能尚未配置 TAURI_SIGNING_PRIVATE_KEY），跳过生成 latest.json');
  process.exit(0);
}

const manifest = {
  version,
  notes: args.notes.trim() || existingNotes || `NewMind v${version} 桌面端更新`,
  pub_date: new Date().toISOString(),
  platforms,
};

mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
writeFileSync(args.out, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(
  `✅ 已生成 ${args.out}（version=${version}，本次更新 ${addedCount} 项，总计平台：${Object.keys(platforms).join(', ')}）`
);
