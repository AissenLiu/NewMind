import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ENGINE_VERSION = process.env.DRAWIO_VERSION || '33.0.2';
const BUNDLE_TAG = `${ENGINE_VERSION}-nm-wl2`;
const OUT_DIR = path.join(process.cwd(), 'public', 'diagram-engine');
const CACHE_DIR = path.join(process.cwd(), '.drawio-cache');
const VERSION_FILE = path.join(OUT_DIR, '.version');
const SKETCH_FONTS_SRC = path.join(
  process.cwd(),
  'node_modules',
  '@excalidraw',
  'excalidraw',
  'dist',
  'prod',
  'fonts'
);
const SKETCH_FONTS_DEST = path.join(process.cwd(), 'public', 'sketch-assets', 'fonts');

const UNUSED_TOP_LEVEL_ENTRIES = [
  'WEB-INF',
  'META-INF',
  'dropbox.html',
  'onedrive3.html',
  'onedrive.html',
  'google.html',
  'github.html',
  'gitlab.html',
  'notion.html',
  'trello.html',
  'confluence.html',
  'jira.html',
  'export3.html',
  'open.html',
  'clear.html',
  'service-worker.js',
  'sw.js',
];

const KEPT_DIA_LOCALES = new Set([
  'dia.txt',
  'dia_zh.txt',
  'dia_zh-tw.txt',
  'dia_en.txt',
]);

const WHITE_LABEL_CSS = [
  '.geStatusAlert,',
  '.geFooterContainer,',
  '.geAppIcon,',
  '.geSmallAppIcon,',
  '.geHelpIcon,',
  '.geMenubar a.geItem[title*="Help"],',
  '.geMenubar a.geItem[title*="帮助"],',
  '[title*="drawio.com"],',
  '[title*="diagrams.net"],',
  '[title*="draw.io"],',
  '[title*="jgraph"],',
  'a[href*="drawio.com"],',
  'a[href*="diagrams.net"],',
  'a[href*="draw.io"],',
  'a[href*="drawio"],',
  'a[href*="jgraph"] {',
  '  display: none !important;',
  '}',
].join('\n');

function copySketchFonts() {
  if (!fs.existsSync(SKETCH_FONTS_SRC)) {
    console.warn(`[ideas-assets] Sketch fonts not found at ${SKETCH_FONTS_SRC}, skipping.`);
    return;
  }
  fs.rmSync(SKETCH_FONTS_DEST, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(SKETCH_FONTS_DEST), { recursive: true });
  fs.cpSync(SKETCH_FONTS_SRC, SKETCH_FONTS_DEST, { recursive: true, force: true });
  console.log(`[ideas-assets] Copied local sketch fonts -> ${SKETCH_FONTS_DEST}`);
}

function hasValidLocalBundle() {
  if (!fs.existsSync(path.join(OUT_DIR, 'index.html'))) return false;
  if (!fs.existsSync(VERSION_FILE)) return false;
  const installed = fs.readFileSync(VERSION_FILE, 'utf8').trim();
  return installed === BUNDLE_TAG;
}

async function downloadFile(url, dest) {
  console.log(`[ideas-assets] Downloading diagram engine v${ENGINE_VERSION} ...`);
  const tmpDest = `${dest}.part`;
  fs.rmSync(tmpDest, { force: true });

  // 优先使用 curl（原生尊重 HTTP_PROXY/HTTPS_PROXY，且在 CI 与本地网络下更稳定）
  try {
    execFileSync(
      'curl',
      ['-fsSL', '--retry', '3', '--retry-delay', '2', '-o', tmpDest, url],
      { stdio: 'inherit' }
    );
    fs.renameSync(tmpDest, dest);
    const stat = fs.statSync(dest);
    console.log(`[ideas-assets] Downloaded ${(stat.size / 1024 / 1024).toFixed(1)} MB`);
    return;
  } catch {
    fs.rmSync(tmpDest, { force: true });
    console.warn('[ideas-assets] curl unavailable or failed, falling back to fetch() ...');
  }

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download diagram engine archive: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  console.log(`[ideas-assets] Downloaded ${(buf.byteLength / 1024 / 1024).toFixed(1)} MB`);
}

function extractArchive(archivePath, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    // 避免在 pwsh 环境中调用 Windows PowerShell 5.1 的 Expand-Archive 加载到 PS7 模块触发
    // ExtractToDirectory(3) 重载错误且静默返回退出码 0：优先使用系统自带 bsdtar (System32\tar.exe)，
    // 回退到 .NET 2 参数 ZipFile.ExtractToDirectory 并开启 $ErrorActionPreference = 'Stop'。
    const winTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(winTar)) {
      execFileSync(winTar, ['-xf', archivePath, '-C', destDir], { stdio: 'inherit' });
    } else {
      const psQuote = (p) => `'${String(p).replace(/'/g, "''")}'`;
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${psQuote(archivePath)}, ${psQuote(destDir)})`,
        ],
        { stdio: 'inherit' }
      );
    }
  } else {
    execFileSync('unzip', ['-q', '-o', archivePath, '-d', destDir], { stdio: 'inherit' });
  }

  const extractedIndex = path.join(destDir, 'index.html');
  if (!fs.existsSync(extractedIndex)) {
    fs.rmSync(destDir, { recursive: true, force: true });
    throw new Error(`解压完成但未找到 ${extractedIndex}，请检查归档文件: ${archivePath}`);
  }
}

function slimDiagramBundle(dir) {
  let removedCount = 0;

  for (const name of UNUSED_TOP_LEVEL_ENTRIES) {
    const target = path.join(dir, name);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removedCount++;
    }
  }

  for (const entry of fs.readdirSync(dir)) {
    if (entry.toLowerCase().endsWith('.jsp')) {
      fs.rmSync(path.join(dir, entry), { force: true });
      removedCount++;
    }
  }

  const resourcesDir = path.join(dir, 'resources');
  if (fs.existsSync(resourcesDir) && fs.statSync(resourcesDir).isDirectory()) {
    for (const file of fs.readdirSync(resourcesDir)) {
      if (/^dia_.+\.txt$/i.test(file) && !KEPT_DIA_LOCALES.has(file.toLowerCase())) {
        fs.rmSync(path.join(resourcesDir, file), { force: true });
        removedCount++;
      }
    }
  }

  console.log(`[ideas-assets] Slimmed diagram bundle (removed ${removedCount} unused entries).`);
}

function whiteLabelDiagramBundle(dir) {
  const indexPath = path.join(dir, 'index.html');
  if (fs.existsSync(indexPath)) {
    let html = fs.readFileSync(indexPath, 'utf8');
    html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>思维图表</title>');
    html = html.replace(/<meta\s+name=["']Description["'][^>]*>\s*/gi, '');
    html = html.replace(/<meta\s+name=["']Keywords["'][^>]*>\s*/gi, '');
    html = html.replace(/<meta\s+itemprop=["'][^"']*["'][^>]*>\s*/gi, '');
    html = html.replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, '');
    html = html.replace(/var\s+name\s*=\s*['"]diagrams\.net['"];/gi, "var name = 'NewMind';");
    html = html.replace(
      /<div id=["']geInfo["']>[\s\S]*?<\/div>\s*<\/div>/i,
      '<div id="geInfo"><div class="geBlock"><h2 id="geStatus">思维图表加载中...</h2></div></div>'
    );
    html = html.replace(/<style\s+id=["']nm-wl-style["']>[\s\S]*?<\/style>/i, '');
    const styleTag = `<style id="nm-wl-style">\n${WHITE_LABEL_CSS}\n</style>`;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${styleTag}\n</head>`);
    } else {
      html = `${styleTag}\n${html}`;
    }
    fs.writeFileSync(indexPath, html, 'utf8');
  }

  const resourcesDir = path.join(dir, 'resources');
  for (const file of ['dia_zh.txt', 'dia.txt']) {
    const filePath = path.join(resourcesDir, file);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    const patched = raw
      .split(/\r?\n/)
      .map((line) => {
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1 || line.startsWith('#')) return line;
        const key = line.slice(0, eqIdx);
        let val = line.slice(eqIdx + 1);
        if (key === 'untitledDiagram') {
          return `${key}=NewMind`;
        }
        val = val
          .replace(/https?:\/\/(?:www\.)?drawio\.com[^\s"'<>]*/gi, '')
          .replace(/www\.drawio\.com/gi, 'NewMind')
          .replace(/drawio\.com/gi, 'NewMind')
          .replace(/app\.diagrams\.net/gi, 'NewMind')
          .replace(/embed\.diagrams\.net/gi, 'NewMind')
          .replace(/diagrams\.net/gi, 'NewMind')
          .replace(/draw\.io/gi, '思维图表');
        return `${key}=${val}`;
      })
      .join('\n');
    fs.writeFileSync(filePath, patched, 'utf8');
  }

  console.log('[ideas-assets] Applied white-label patches to diagram bundle.');
}

async function prepareDiagramEngine() {
  const force = process.argv.includes('--force');
  if (hasValidLocalBundle() && !force) {
    console.log(`[ideas-assets] Diagram engine already ready (${BUNDLE_TAG}).`);
    return;
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  // 使用 .zip 后缀，确保 Windows PowerShell Expand-Archive 原生兼容
  const zipPath = path.join(CACHE_DIR, `diagram-engine-${ENGINE_VERSION}.zip`);
  const legacyWarPath = path.join(CACHE_DIR, `draw-${ENGINE_VERSION}.war`);
  const archivePath = fs.existsSync(zipPath)
    ? zipPath
    : fs.existsSync(legacyWarPath)
    ? legacyWarPath
    : zipPath;

  const url = `https://github.com/jgraph/drawio/releases/download/v${ENGINE_VERSION}/draw.war`;

  if (!fs.existsSync(archivePath)) {
    await downloadFile(url, zipPath);
  } else if (archivePath !== zipPath) {
    fs.copyFileSync(archivePath, zipPath);
  }

  extractArchive(zipPath, OUT_DIR);
  slimDiagramBundle(OUT_DIR);
  whiteLabelDiagramBundle(OUT_DIR);
  fs.writeFileSync(VERSION_FILE, `${BUNDLE_TAG}\n`, 'utf8');
  console.log(`[ideas-assets] Offline diagram engine ready at ${OUT_DIR} (${BUNDLE_TAG}).`);
}

async function main() {
  copySketchFonts();
  try {
    await prepareDiagramEngine();
  } catch (err) {
    console.error('[ideas-assets] Failed to prepare offline diagram engine:', err);
    process.exitCode = 1;
  }
}

main();
