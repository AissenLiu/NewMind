#!/usr/bin/env node
/**
 * 构建锁定版本的 WeKnora Lite 无头引擎（SKIP_FRONTEND=1，默认编入 anydoc）。
 *
 * 产出目录默认位于项目根目录 `.weknora-runtime/`：
 *   - weknora-lite(.exe)
 *   - config/
 *   - dict/
 *   - migrations/sqlite/
 *   - manifest.json
 *
 * 环境变量（均可选）：
 *   WEKNORA_VERSION      默认 v0.9.1
 *   WEKNORA_REPO         默认 https://github.com/Tencent/WeKnora.git
 *   WEKNORA_OUT_DIR      默认 <repo>/.weknora-runtime
 *   WEKNORA_CACHE_DIR    默认 <repo>/.weknora-cache
 *   WEKNORA_WITH_ANYDOC  默认 1（设为 0 跳过 Rust anydoc）
 *   WEKNORA_GO_VERSION   本机无 Go>=1.26 时自动下载的 Go 版本，默认 1.26.12
 *   WEKNORA_FORCE        设为 1 强制重新编译
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

const WEKNORA_VERSION = process.env.WEKNORA_VERSION || 'v0.9.1';
const WEKNORA_REPO = process.env.WEKNORA_REPO || 'https://github.com/Tencent/WeKnora.git';
const CACHE_DIR = path.resolve(
  process.env.WEKNORA_CACHE_DIR || path.join(PROJECT_ROOT, '.weknora-cache')
);
const OUT_DIR = path.resolve(
  process.env.WEKNORA_OUT_DIR || path.join(PROJECT_ROOT, '.weknora-runtime')
);
const GO_DOWNLOAD_VERSION = process.env.WEKNORA_GO_VERSION || '1.26.12';
const WANT_ANYDOC = process.env.WEKNORA_WITH_ANYDOC !== '0';
const FORCE_REBUILD = process.env.WEKNORA_FORCE === '1';

const IS_WIN = process.platform === 'win32';
const BINARY_NAME = IS_WIN ? 'weknora-lite.exe' : 'weknora-lite';
const JIEBA_DICT_FILES = [
  'jieba.dict.utf8',
  'hmm_model.utf8',
  'user.dict.utf8',
  'idf.utf8',
  'stop_words.utf8',
];

function log(msg) {
  console.log(`[kb:build-engine] ${msg}`);
}

function run(cmd, args, options = {}) {
  log(`$ ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    ...options,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`命令执行失败 (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function parseGoVersion(output) {
  const m = /go(\d+)\.(\d+)/.exec(output || '');
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

function isGoSufficient(goBin) {
  try {
    const out = execFileSync(goBin, ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const ver = parseGoVersion(out);
    if (ver && (ver.major > 1 || (ver.major === 1 && ver.minor >= 26))) {
      log(`检测到可用 Go: ${out.trim()} (${goBin})`);
      return true;
    }
    log(`跳过旧版 Go: ${out.trim()}（WeKnora 需要 Go 1.26+）`);
    return false;
  } catch {
    return false;
  }
}

async function downloadFile(url, destPath) {
  log(`正在下载 ${url} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`下载失败 (${res.status}): ${url}`);
  }
  mkdirSync(path.dirname(destPath), { recursive: true });
  const fileStream = createWriteStream(destPath);
  await pipeline(Readable.fromWeb(res.body), fileStream);
}

async function ensureGoBinary() {
  const candidates = [
    process.env.GO_BIN,
    'go',
    '/opt/homebrew/bin/go',
    '/usr/local/go/bin/go',
    path.join(CACHE_DIR, 'toolchains', `go-${GO_DOWNLOAD_VERSION}`, 'go', 'bin', IS_WIN ? 'go.exe' : 'go'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (isGoSufficient(candidate)) {
      return candidate;
    }
  }

  const goOs = IS_WIN ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const goArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const ext = IS_WIN ? 'zip' : 'tar.gz';
  const filename = `go${GO_DOWNLOAD_VERSION}.${goOs}-${goArch}.${ext}`;
  const url = `https://go.dev/dl/${filename}`;
  const toolchainDir = path.join(CACHE_DIR, 'toolchains', `go-${GO_DOWNLOAD_VERSION}`);
  const archivePath = path.join(CACHE_DIR, 'toolchains', filename);

  mkdirSync(toolchainDir, { recursive: true });
  if (!existsSync(archivePath)) {
    await downloadFile(url, archivePath);
  }

  log(`正在解压 ${filename} 到 ${toolchainDir} ...`);
  if (IS_WIN) {
    run('powershell', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -Path '${archivePath}' -DestinationPath '${toolchainDir}' -Force`,
    ]);
  } else {
    run('tar', ['-xzf', archivePath, '-C', toolchainDir]);
  }

  const goBin = path.join(toolchainDir, 'go', 'bin', IS_WIN ? 'go.exe' : 'go');
  if (!isGoSufficient(goBin)) {
    throw new Error(`自动安装的 Go 无法运行: ${goBin}`);
  }
  return goBin;
}

function ensureWeKnoraSource() {
  const srcDir = path.join(CACHE_DIR, `WeKnora-${WEKNORA_VERSION}`);
  if (existsSync(path.join(srcDir, 'go.mod'))) {
    log(`复用已缓存的 WeKnora 源码: ${srcDir}`);
    return srcDir;
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  const tmpDir = `${srcDir}.tmp`;
  rmSync(tmpDir, { recursive: true, force: true });

  log(`克隆 Tencent/WeKnora (${WEKNORA_VERSION}) ...`);
  run('git', [
    'clone',
    '--depth',
    '1',
    '--branch',
    WEKNORA_VERSION,
    WEKNORA_REPO,
    tmpDir,
  ]);
  rmSync(srcDir, { recursive: true, force: true });
  cpSync(tmpDir, srcDir, { recursive: true });
  rmSync(tmpDir, { recursive: true, force: true });
  return srcDir;
}

function hasCargo() {
  const res = spawnSync('cargo', ['--version'], { stdio: 'ignore' });
  return res.status === 0;
}

function resolveRustTarget() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (IS_WIN) {
    return 'x86_64-pc-windows-msvc';
  }
  return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
}

function tryBuildAnydoc(srcDir) {
  if (!WANT_ANYDOC) {
    log('WEKNORA_WITH_ANYDOC=0，跳过 Rust anydoc 构建');
    return false;
  }
  if (IS_WIN && process.env.WEKNORA_FORCE_WIN_ANYDOC !== '1') {
    log('Windows CGO 使用 MinGW，跳过 MSVC anydoc 静态库以避免链接器冲突（可设 WEKNORA_FORCE_WIN_ANYDOC=1 强制启用）');
    return false;
  }
  if (!hasCargo()) {
    log('未检测到 cargo，将回退为纯 Go Simple 解析构建（不含 anydoc）');
    return false;
  }

  const scriptPath = path.join(srcDir, 'scripts', 'build-anydoc-lib.sh');
  if (!existsSync(scriptPath)) {
    log('WeKnora 源码中未找到 build-anydoc-lib.sh，跳过 anydoc');
    return false;
  }

  try {
    log('开始构建 Rust anydoc 进程内解析引擎静态库...');
    run('bash', [scriptPath], {
      cwd: srcDir,
      env: {
        ...process.env,
        TARGET: resolveRustTarget(),
      },
    });
    return true;
  } catch (err) {
    log(`警告：anydoc 构建失败（${err instanceof Error ? err.message : String(err)}），回退为不含 anydoc 的 Lite 构建`);
    return false;
  }
}

function ensureSqlite3HeaderDir(goBin, srcDir, baseEnv) {
  const raw = execFileSync(goBin, ['mod', 'download', '-json', 'github.com/mattn/go-sqlite3'], {
    cwd: srcDir,
    env: baseEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const modInfo = JSON.parse(raw);
  const bindingHeader = modInfo?.Dir ? path.join(modInfo.Dir, 'sqlite3-binding.h') : '';
  if (!bindingHeader || !existsSync(bindingHeader)) {
    throw new Error(`未在 github.com/mattn/go-sqlite3 模块中找到 sqlite3-binding.h: ${modInfo?.Dir || 'unknown'}`);
  }

  const includeDir = path.join(CACHE_DIR, 'sqlite3-include');
  mkdirSync(includeDir, { recursive: true });
  // 使用 readFileSync + writeFileSync 写入可写副本，避免 Windows 下复写只读 Go 模块缓存文件触发 EPERM
  writeFileSync(path.join(includeDir, 'sqlite3.h'), readFileSync(bindingHeader));
  const extHeader = path.join(modInfo.Dir, 'sqlite3ext.h');
  if (existsSync(extHeader)) {
    writeFileSync(path.join(includeDir, 'sqlite3ext.h'), readFileSync(extHeader));
  }
  log(`已从 github.com/mattn/go-sqlite3 (${modInfo.Version || 'unknown'}) 准备 sqlite3.h: ${includeDir}`);
  return includeDir;
}

function copyJiebaDictFiles(goBin, srcDir, baseEnv, destDir) {
  const raw = execFileSync(goBin, ['mod', 'download', '-json', 'github.com/yanyiwu/gojieba'], {
    cwd: srcDir,
    env: baseEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const modInfo = JSON.parse(raw);
  const srcDictDir = modInfo?.Dir ? path.join(modInfo.Dir, 'deps', 'cppjieba', 'dict') : '';
  if (!srcDictDir || !existsSync(srcDictDir)) {
    throw new Error(`未在 github.com/yanyiwu/gojieba 模块中找到 dict 目录: ${modInfo?.Dir || 'unknown'}`);
  }

  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });

  for (const filename of JIEBA_DICT_FILES) {
    const srcFile = path.join(srcDictDir, filename);
    if (!existsSync(srcFile)) {
      throw new Error(`缺少 gojieba 必需词典文件: ${srcFile}`);
    }
    // 使用 readFileSync + writeFileSync 写入可写副本，避免 Go 模块只读缓存权限在跨平台打包/重编时触发 EPERM
    writeFileSync(path.join(destDir, filename), readFileSync(srcFile));
  }

  log(`已从 github.com/yanyiwu/gojieba (${modInfo.Version || 'unknown'}) 复制分词词典到: ${destDir}`);
}

function getBuildLdflags(srcDir) {
  const versionPkg = 'github.com/Tencent/WeKnora/internal/handler';
  const buildTime = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  let commitId = 'release';
  try {
    commitId = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: srcDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {}

  const cleanVersion = WEKNORA_VERSION.replace(/^v/, '');
  return [
    '-w',
    '-s',
    `-X '${versionPkg}.Version=${cleanVersion}'`,
    `-X '${versionPkg}.Edition=lite'`,
    `-X '${versionPkg}.CommitID=${commitId}'`,
    `-X '${versionPkg}.BuildTime=${buildTime}'`,
    `-X 'google.golang.org/protobuf/reflect/protoregistry.conflictPolicy=warn'`,
  ].join(' ');
}

function isAlreadyBuilt() {
  if (FORCE_REBUILD) return false;
  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  const binPath = path.join(OUT_DIR, BINARY_NAME);
  if (!existsSync(manifestPath) || !existsSync(binPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return (
      manifest.version === WEKNORA_VERSION &&
      manifest.platform === process.platform &&
      manifest.arch === process.arch &&
      existsSync(path.join(OUT_DIR, 'config', 'config.yaml')) &&
      JIEBA_DICT_FILES.every((file) => existsSync(path.join(OUT_DIR, 'dict', file)))
    );
  } catch {
    return false;
  }
}

async function main() {
  if (isAlreadyBuilt()) {
    log(`已存在匹配当前平台的构建产物，跳过重编（如需强制重建请设置 WEKNORA_FORCE=1）：${OUT_DIR}`);
    return;
  }

  const goBin = await ensureGoBinary();
  const srcDir = ensureWeKnoraSource();
  const withAnydoc = tryBuildAnydoc(srcDir);

  const tags = withAnydoc ? 'sqlite_fts5 anydoc' : 'sqlite_fts5';
  const ldflags = getBuildLdflags(srcDir);
  const binOutPath = path.join(OUT_DIR, BINARY_NAME);

  mkdirSync(OUT_DIR, { recursive: true });

  const goDir = path.dirname(goBin);
  const sep = IS_WIN ? ';' : ':';
  const cgoFlags = [];
  if (process.env.CGO_CFLAGS) cgoFlags.push(process.env.CGO_CFLAGS);
  cgoFlags.push('-Wno-deprecated-declarations');
  if (IS_WIN) {
    cgoFlags.push('-DSQLITE_VEC_STATIC');
  }

  const buildEnv = {
    ...process.env,
    PATH: `${goDir}${sep}${process.env.PATH || ''}`,
    EDITION: 'lite',
    CGO_ENABLED: '1',
    CGO_CFLAGS: cgoFlags.join(' '),
  };

  // Windows (MinGW) 及部分最小化 Linux 环境无系统 sqlite3.h，
  // 复用 go-sqlite3 内置的 sqlite3-binding.h 供 sqlite-vec-go-bindings/cgo 编译。
  if (IS_WIN || process.platform === 'linux') {
    const sqliteIncludeDir = ensureSqlite3HeaderDir(goBin, srcDir, buildEnv);
    const posixIncludeDir = sqliteIncludeDir.replace(/\\/g, '/');
    buildEnv.C_INCLUDE_PATH = buildEnv.C_INCLUDE_PATH
      ? `${posixIncludeDir}${sep}${buildEnv.C_INCLUDE_PATH}`
      : posixIncludeDir;
    if (!posixIncludeDir.includes(' ')) {
      buildEnv.CGO_CFLAGS = `${buildEnv.CGO_CFLAGS} -I${posixIncludeDir}`;
    }
  }

  if (process.platform === 'darwin') {
    buildEnv.CGO_LDFLAGS = `${process.env.CGO_LDFLAGS ? process.env.CGO_LDFLAGS + ' ' : ''}-Wl,-no_warn_duplicate_libraries`;
    if (!buildEnv.SDKROOT) {
      const xcodeSdk = '/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk';
      if (existsSync(xcodeSdk)) {
        buildEnv.SDKROOT = xcodeSdk;
        log(`检测到 Xcode，自动设置匹配 SDKROOT=${xcodeSdk}`);
      }
    }
  }

  log(`正在编译 WeKnora Lite 无头引擎 (tags="${tags}")...`);
  try {
    run(
      goBin,
      ['build', '-tags', tags, `-ldflags=${ldflags}`, '-o', binOutPath, './cmd/server'],
      { cwd: srcDir, env: buildEnv }
    );
  } catch (err) {
    if (withAnydoc) {
      log(`带 anydoc 编译失败，自动回退为 sqlite_fts5 重试...`);
      run(
        goBin,
        ['build', '-tags', 'sqlite_fts5', `-ldflags=${ldflags}`, '-o', binOutPath, './cmd/server'],
        { cwd: srcDir, env: buildEnv }
      );
    } else {
      throw err;
    }
  }

  if (!IS_WIN) {
    chmodSync(binOutPath, 0o755);
  }

  // 复制运行时必需的 config/ 与 migrations/sqlite/
  const destConfig = path.join(OUT_DIR, 'config');
  rmSync(destConfig, { recursive: true, force: true });
  cpSync(path.join(srcDir, 'config'), destConfig, { recursive: true });

  // 将 config.yaml 中硬编码的 server.port / server.host 改为环境变量占位符，确保绑定 127.0.0.1:SERVER_PORT
  const destConfigYaml = path.join(destConfig, 'config.yaml');
  if (existsSync(destConfigYaml)) {
    const rawYaml = readFileSync(destConfigYaml, 'utf8');
    const patchedYaml = rawYaml
      .replace(/^(\s*port:\s*)8080(\s*)$/m, '$1${SERVER_PORT}$2')
      .replace(/^(\s*host:\s*)"0\.0\.0\.0"(\s*)$/m, '$1"${SERVER_HOST}"$2');
    writeFileSync(destConfigYaml, patchedYaml, 'utf8');
  }

  const srcMigrations = path.join(srcDir, 'migrations', 'sqlite');
  if (existsSync(srcMigrations)) {
    const destMigrations = path.join(OUT_DIR, 'migrations', 'sqlite');
    rmSync(destMigrations, { recursive: true, force: true });
    mkdirSync(path.dirname(destMigrations), { recursive: true });
    cpSync(srcMigrations, destMigrations, { recursive: true });
  }

  // 复制 gojieba 分词词典，避免跨机器运行时回退读取构建机 GOPATH 缓存路径导致 panic
  copyJiebaDictFiles(goBin, srcDir, buildEnv, path.join(OUT_DIR, 'dict'));

  const manifest = {
    version: WEKNORA_VERSION,
    edition: 'lite',
    headless: true,
    anydoc: withAnydoc,
    jiebaDict: true,
    platform: process.platform,
    arch: process.arch,
    binary: BINARY_NAME,
    builtAt: new Date().toISOString(),
  };
  writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  log(`构建完成！产物目录: ${OUT_DIR}`);
  log(`Manifest: ${JSON.stringify(manifest)}`);
}

main().catch((err) => {
  console.error('[kb:build-engine] 构建失败:', err);
  process.exit(1);
});
