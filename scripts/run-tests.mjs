import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEARCH_ROOTS = ['lib', 'app', 'components', 'hooks'];
const IGNORED_DIRS = new Set(['node_modules', '.next', '.git', 'dist', 'build', 'src-tauri']);

function collectTestFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        collectTestFiles(path.join(dir, entry.name), out);
      }
    } else if (entry.isFile() && /\.(test|spec)\.(ts|mts|js|mjs)$/.test(entry.name)) {
      out.push(path.relative(REPO_ROOT, path.join(dir, entry.name)));
    }
  }
  return out;
}

const explicitArgs = process.argv.slice(2);
const testFiles =
  explicitArgs.length > 0
    ? explicitArgs
    : SEARCH_ROOTS.flatMap((root) => collectTestFiles(path.join(REPO_ROOT, root))).sort();

if (testFiles.length === 0) {
  console.error('No test files found.');
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--import', './scripts/test-loader.mjs', '--test', ...testFiles],
  {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  }
);

process.exit(result.status ?? 1);
