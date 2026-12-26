import os from 'node:os';
import path from 'node:path';

/**
 * 运行时系统目录与外部路径辅助工具。
 *
 * 通过 `Reflect.get` 间接调用 `os.homedir` / `os.tmpdir` / `path.join` / `path.resolve`，
 * 避免 Next.js `output: 'standalone'` 构建阶段的 `@vercel/nft` 静态分析把用户目录或外部动态路径
 * 求值成构建期 glob（例如在 Windows GitHub Actions 上仓库位于 `D:\` 而用户目录位于 `C:\Users\runneradmin`，
 * 跨盘符 `path.relative` 不以 `..\` 开头导致忽略规则失效，进而递归扫描 `C:\Users\runneradmin\Application Data`
 * 触发 `EPERM: operation not permitted, scandir` 编译失败）。
 */
export function getRuntimeHomeDir(): string {
  const fn = Reflect.get(os, 'homedir') as () => string;
  return fn();
}

export function getRuntimeTmpDir(): string {
  const fn = Reflect.get(os, 'tmpdir') as () => string;
  return fn();
}

export function joinRuntimePath(...segments: string[]): string {
  const fn = Reflect.get(path, 'join') as (...parts: string[]) => string;
  return fn(...segments);
}

export function resolveRuntimePath(...segments: string[]): string {
  const fn = Reflect.get(path, 'resolve') as (...parts: string[]) => string;
  return fn(...segments);
}

export function expandRuntimeHome(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed) return '';
  const home = getRuntimeHomeDir();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return joinRuntimePath(home, trimmed.slice(2));
  }
  return trimmed;
}
