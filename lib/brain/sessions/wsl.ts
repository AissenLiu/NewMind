import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Windows WSL 会话目录发现（对齐 yetone/magpie 的 internal/agent/wsl.go + internal/sessions/wsl.go）。
 *
 * 关键安全原则（与 Magpie 一致）：
 * 1. 仅探测正在运行中的发行版（`wsl.exe --list --running --quiet`），绝不触碰已停止的发行版，
 *    避免访问 `\\wsl.localhost\<stopped>` 意外唤醒用户关闭的 WSL；
 * 2. 进程内缓存 60 秒，避免高频扫盘重复调用 `wsl.exe`；
 * 3. 提供 `isOnWslShare()` 供 SQLite 只读打开器识别 `\\wsl.localhost\` 共享路径（WSL 共享上 WAL 锁会返回 SQLITE_BUSY，
 *    需先复制到本机临时目录再读，与 Magpie `openAppStore` / `OpenUntouched` 一致）。
 */

export interface WslHomeEntry {
  distro: string;
  linuxHome: string;
  windowsHome: string;
}

const WSL_CACHE_TTL_MS = 60_000;

const globalForWsl = globalThis as unknown as {
  __newmindWslHomesCache?: { at: number; homes: WslHomeEntry[] };
  __newmindWslHomesPromise?: Promise<WslHomeEntry[]> | null;
};

export function isOnWslShare(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  return normalized.startsWith('//wsl.localhost/') || normalized.startsWith('//wsl$/');
}

/**
 * 解码 wsl.exe 输出：Windows 下 wsl.exe --list 默认输出 UTF-16LE（带或不带 BOM），
 * 部分配置（WSL_UTF8=1）下输出 UTF-8，这里统一兼容解析。
 */
export function decodeWslCommandOutput(buf: Buffer): string {
  if (!buf || buf.length === 0) return '';
  // UTF-16LE BOM (FF FE) 或每隔一字节出现 \0
  if (
    (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) ||
    (buf.length >= 4 && buf[1] === 0x00 && buf[3] === 0x00)
  ) {
    return buf
      .toString('utf16le')
      .replace(/^\uFEFF/, '')
      .replace(/\0/g, '');
  }
  return buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\0/g, '');
}

export function buildWslUncHomePath(distro: string, linuxHome: string): string {
  const cleanDistro = distro.trim();
  const cleanHome = linuxHome.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleanDistro || !cleanHome) return '';
  return `\\\\wsl.localhost\\${cleanDistro}\\${cleanHome.replace(/\//g, '\\')}`;
}

async function runWslBytes(args: string[], timeoutMs = 2000): Promise<Buffer | null> {
  try {
    const res = await execFileAsync('wsl.exe', args, {
      encoding: 'buffer',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 256 * 1024,
    });
    return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(String(res.stdout || ''));
  } catch {
    return null;
  }
}

async function discoverRunningWslHomesUncached(): Promise<WslHomeEntry[]> {
  if (process.platform !== 'win32') return [];

  const listBuf = await runWslBytes(['--list', '--running', '--quiet'], 2000);
  if (!listBuf) return [];

  const distros = decodeWslCommandOutput(listBuf)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((name) => name.length > 0 && !name.startsWith('docker-desktop'));

  if (distros.length === 0) return [];

  const entries = await Promise.all(
    distros.map(async (distro): Promise<WslHomeEntry | null> => {
      const homeBuf = await runWslBytes(['-d', distro, '--', 'sh', '-lc', 'printf %s "$HOME"'], 2500);
      if (!homeBuf) return null;
      const linuxHome = decodeWslCommandOutput(homeBuf).trim();
      if (!linuxHome.startsWith('/')) return null;

      const windowsHome = buildWslUncHomePath(distro, linuxHome);
      if (!windowsHome) return null;
      try {
        const st = await fs.stat(windowsHome);
        if (!st.isDirectory()) return null;
      } catch {
        return null;
      }
      return { distro, linuxHome, windowsHome };
    })
  );

  return entries.filter((e): e is WslHomeEntry => Boolean(e));
}

/**
 * 获取当前 Windows 上正在运行的 WSL 发行版用户主目录列表（非 Windows 平台恒返回空数组）。
 * 使用 Single-Flight 合并并发探测，避免多适配器同时触发多个 wsl.exe 子进程。
 */
export async function getRunningWslHomes(): Promise<WslHomeEntry[]> {
  if (process.platform !== 'win32') return [];
  const cached = globalForWsl.__newmindWslHomesCache;
  if (cached && Date.now() - cached.at < WSL_CACHE_TTL_MS) {
    return cached.homes;
  }
  if (globalForWsl.__newmindWslHomesPromise) {
    return globalForWsl.__newmindWslHomesPromise;
  }
  const inflight = discoverRunningWslHomesUncached()
    .then((homes) => {
      globalForWsl.__newmindWslHomesCache = { at: Date.now(), homes };
      return homes;
    })
    .finally(() => {
      if (globalForWsl.__newmindWslHomesPromise === inflight) {
        globalForWsl.__newmindWslHomesPromise = null;
      }
    });
  globalForWsl.__newmindWslHomesPromise = inflight;
  return inflight;
}

/**
 * 拼接 WSL 发行版主目录下的相对子路径（例如 ['.claude', 'projects']）。
 */
export function joinWslPath(windowsHome: string, ...segments: string[]): string {
  const base = windowsHome.replace(/[\\/]+$/, '');
  const rel = segments
    .map((s) => s.replace(/^[\\/]+|[\\/]+$/g, '').replace(/\//g, '\\'))
    .filter(Boolean)
    .join('\\');
  return rel ? `${base}\\${rel}` : base;
}
