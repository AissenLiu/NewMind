import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { getDb, getWeKnoraDataDir } from '@/lib/db';
import { resolveModelForScene } from '@/lib/models/registry';
import { getKbSettings } from '@/lib/weknora/settings';
import type { EngineRuntimeStatus } from '@/lib/weknora/types';

type EngineSecrets = {
  aesKey: string;
  signingKey: string;
  jwtSecret: string;
  adminUsername: string;
  adminEmail: string;
  adminPassword: string;
};

type EngineManifest = {
  version?: string;
  anydoc?: boolean;
  binary?: string;
};

type RuntimeState = {
  child: ChildProcess | null;
  startPromise: Promise<string> | null;
  lastError: string | null;
  port: number;
  cleanupBound: boolean;
  recentLogs: string[];
  ssrfWhitelist: string;
  // 短期健康缓存，避免每次 WeKnora API 调用都重复 /health + DB 查询
  healthCache: {
    mode: 'embedded' | 'external';
    baseUrl: string;
    apiKey: string;
    ssrfWhitelist: string;
    ownedByProcess: boolean;
    checkedAt: number;
  } | null;
  // 空闲自动休眠状态（仅内嵌引擎）
  lastActivityAt: number;
  inFlightRequests: number;
  idleTimer: ReturnType<typeof setInterval> | null;
};

const HEALTH_CACHE_TTL_MS = 10_000;
const IDLE_SLEEP_MS = (() => {
  const raw = Number(process.env.WEKNORA_IDLE_TIMEOUT_MINUTES ?? 30);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.max(5, raw) * 60 * 1000;
})();

const globalForWeKnora = globalThis as unknown as {
  __newmindWeKnoraState?: RuntimeState;
};

function getState(): RuntimeState {
  if (!globalForWeKnora.__newmindWeKnoraState) {
    const port = Number(process.env.WEKNORA_PORT || 38750) || 38750;
    globalForWeKnora.__newmindWeKnoraState = {
      child: null,
      startPromise: null,
      lastError: null,
      port,
      cleanupBound: false,
      recentLogs: [],
      ssrfWhitelist: '',
      healthCache: null,
      lastActivityAt: Date.now(),
      inFlightRequests: 0,
      idleTimer: null,
    };
  }
  return globalForWeKnora.__newmindWeKnoraState;
}

export function invalidateEngineHealthCache(): void {
  const state = getState();
  state.healthCache = null;
}

/**
 * 极速无阻塞检测引擎是否已处于热态（不触发冷启动）。
 */
export function isEngineWarm(): boolean {
  const state = getState();
  const cached = state.healthCache;
  if (!cached) return false;
  if (Date.now() - cached.checkedAt >= HEALTH_CACHE_TTL_MS * 3) return false;
  if (cached.mode === 'external') return true;
  return Boolean(state.child && !state.child.killed);
}

/**
 * 非阻塞异步预热 WeKnora 引擎（用于 Stale-While-Waking 竞速降级）。
 */
export function warmEngineInBackground(): void {
  const state = getState();
  if (state.startPromise || isEngineWarm()) return;
  void ensureEngineRunning().catch(() => {
    // 后台预热失败静默吞掉，由 getEngineStatus 暴露 lastError
  });
}

async function isPortFree(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function findAvailableWeKnoraPort(preferred: number): Promise<number> {
  for (let p = preferred; p <= preferred + 10; p++) {
    if (await isPortFree(p)) return p;
  }
  return preferred;
}

export function beginEngineRequest(): void {
  const state = getState();
  state.inFlightRequests += 1;
  state.lastActivityAt = Date.now();
}

export function endEngineRequest(): void {
  const state = getState();
  state.inFlightRequests = Math.max(0, state.inFlightRequests - 1);
  state.lastActivityAt = Date.now();
}

function ensureIdleWatcher(): void {
  if (IDLE_SLEEP_MS <= 0) return;
  const state = getState();
  if (state.idleTimer) return;
  const timer = setInterval(() => {
    if (!state.child || state.child.killed) return;
    if (state.inFlightRequests > 0) return;
    if (Date.now() - state.lastActivityAt >= IDLE_SLEEP_MS) {
      void stopEmbeddedEngine();
    }
  }, 60_000);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  state.idleTimer = timer;
}

function extractHostFromUrl(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.hostname ? u.hostname.replace(/^\[|\]$/g, '') : null;
  } catch {
    return null;
  }
}

async function buildSsrfWhitelist(): Promise<string> {
  const hosts = new Set<string>([
    '127.0.0.1',
    'localhost',
    '::1',
    'host.docker.internal',
  ]);

  const envExtra = [process.env.SSRF_WHITELIST, process.env.SSRF_WHITELIST_EXTRA]
    .filter(Boolean)
    .join(',');
  for (const item of envExtra.split(',')) {
    const trimmed = item.trim();
    if (trimmed) hosts.add(trimmed);
  }

  try {
    const [kbSettings, db] = await Promise.all([getKbSettings(), getDb()]);
    const providers = (await db
      .all('SELECT api_base FROM ai_providers')
      .catch(() => [])) as Array<{ api_base?: string }>;

    const urls = [
      kbSettings.ollamaBaseUrl,
      kbSettings.embeddingApiBase,
      kbSettings.rerankApiBase,
      kbSettings.vlmApiBase,
      ...providers.map((p) => p.api_base),
    ];
    for (const u of urls) {
      const host = extractHostFromUrl(u);
      if (host) hosts.add(host);
    }
  } catch {}

  return Array.from(hosts).sort().join(',');
}

const IS_WIN = process.platform === 'win32';
const BINARY_FILENAME = IS_WIN ? 'weknora-lite.exe' : 'weknora-lite';

export function resolveWeKnoraRuntimeDir(): string | null {
  const candidates = [
    process.env.WEKNORA_RUNTIME_DIR,
    path.join(process.cwd(), '.weknora-runtime'),
    path.resolve(process.cwd(), '..', 'weknora'),
    path.resolve(process.cwd(), 'weknora'),
  ].filter((v): v is string => Boolean(v && v.trim()));

  for (const dir of candidates) {
    const binPath = path.join(dir, BINARY_FILENAME);
    if (existsSync(binPath)) {
      return dir;
    }
  }
  return null;
}

export function readWeKnoraManifest(runtimeDir: string | null): EngineManifest {
  if (!runtimeDir) return {};
  const manifestPath = path.join(runtimeDir, 'manifest.json');
  if (!existsSync(manifestPath)) return {};
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8')) as EngineManifest;
  } catch {
    return {};
  }
}

export function loadOrCreateEngineSecrets(): EngineSecrets {
  const dataDir = getWeKnoraDataDir();
  mkdirSync(dataDir, { recursive: true });
  const secretsPath = path.join(dataDir, '.engine-secrets.json');

  if (existsSync(secretsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(secretsPath, 'utf8')) as Partial<EngineSecrets>;
      if (
        parsed.aesKey &&
        parsed.aesKey.length === 32 &&
        parsed.signingKey &&
        parsed.jwtSecret &&
        parsed.adminEmail &&
        parsed.adminPassword
      ) {
        return {
          aesKey: parsed.aesKey,
          signingKey: parsed.signingKey,
          jwtSecret: parsed.jwtSecret,
          adminUsername: parsed.adminUsername || 'newmind',
          adminEmail: parsed.adminEmail,
          adminPassword: parsed.adminPassword,
        };
      }
    } catch {
      // Fall through and regenerate
    }
  }

  const secrets: EngineSecrets = {
    // WeKnora 要求 SYSTEM_AES_KEY 必须为精确 32 字节（16 bytes hex = 32 ASCII chars）
    aesKey: randomBytes(16).toString('hex'),
    signingKey: randomBytes(32).toString('hex'),
    jwtSecret: randomBytes(32).toString('hex'),
    adminUsername: 'newmind',
    adminEmail: 'admin@newmind.local',
    adminPassword: `Nm_${randomBytes(18).toString('base64url')}9!`,
  };

  writeFileSync(secretsPath, JSON.stringify(secrets, null, 2), { encoding: 'utf8', mode: 0o600 });
  return secrets;
}

export function getEmbeddedBaseUrl(): string {
  const state = getState();
  return `http://127.0.0.1:${state.port}`;
}

async function checkHealth(baseUrl: string, timeoutMs = 2000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function bindProcessCleanup() {
  const state = getState();
  if (state.cleanupBound) return;
  state.cleanupBound = true;

  const cleanup = () => {
    if (state.child && !state.child.killed) {
      try {
        state.child.kill('SIGTERM');
      } catch {}
      state.child = null;
    }
  };

  process.once('exit', cleanup);
  process.once('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
}

export async function stopEmbeddedEngine(): Promise<void> {
  const state = getState();
  const child = state.child;
  state.child = null;
  state.startPromise = null;
  state.ssrfWhitelist = '';
  state.healthCache = null;
  (globalThis as unknown as { __newmindWeKnoraAuth?: unknown }).__newmindWeKnoraAuth = undefined;

  if (child && !child.killed) {
    await new Promise<void>((resolve) => {
      let settled = false;
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = null;
        }
        resolve();
      };
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
        return;
      }
      killTimer = setTimeout(() => {
        if (!settled) {
          try {
            child.kill('SIGKILL');
          } catch {}
          done();
        }
      }, 3000);
      killTimer.unref?.();
    });
  }
}

export async function ensureEngineRunning(): Promise<{
  mode: 'embedded' | 'external';
  baseUrl: string;
  apiKey: string;
}> {
  const state = getState();
  const now = Date.now();
  state.lastActivityAt = now;

  // 10 秒内快速命中健康缓存，省去每次 API 调用的 DB 查询与 /health 探活
  const cached = state.healthCache;
  if (
    cached &&
    now - cached.checkedAt < HEALTH_CACHE_TTL_MS &&
    (cached.mode === 'external' ||
      !cached.ownedByProcess ||
      (Boolean(state.child) && !state.child.killed))
  ) {
    return {
      mode: cached.mode,
      baseUrl: cached.baseUrl,
      apiKey: cached.apiKey,
    };
  }

  const kbSettings = await getKbSettings();

  if (kbSettings.engineMode === 'external') {
    if (!kbSettings.externalBaseUrl) {
      throw new Error('请先在「设置 → AI 模型」中填写外部知识库地址');
    }
    const ok = await checkHealth(kbSettings.externalBaseUrl, 3000);
    if (!ok) {
      state.healthCache = null;
      throw new Error(
        '无法连接外部知识库服务，请检查服务是否已启动或地址是否正确'
      );
    }
    state.healthCache = {
      mode: 'external',
      baseUrl: kbSettings.externalBaseUrl,
      apiKey: kbSettings.externalApiKey,
      ssrfWhitelist: '',
      ownedByProcess: false,
      checkedAt: Date.now(),
    };
    return {
      mode: 'external',
      baseUrl: kbSettings.externalBaseUrl,
      apiKey: kbSettings.externalApiKey,
    };
  }

  const baseUrl = getEmbeddedBaseUrl();
  const desiredSsrfWhitelist = await buildSsrfWhitelist();

  // 如果已有健康实例在监听：若是由本进程拉起且 SSRF 白名单未变化，则直接复用；
  // 若白名单已变更（如新增了本机/局域网模型地址），等待其他在途请求短暂排空后重启使其生效
  if (await checkHealth(baseUrl, 1200)) {
    if (!state.child || state.ssrfWhitelist === desiredSsrfWhitelist) {
      state.lastError = null;
      state.healthCache = {
        mode: 'embedded',
        baseUrl,
        apiKey: '',
        ssrfWhitelist: desiredSsrfWhitelist,
        ownedByProcess: Boolean(state.child),
        checkedAt: Date.now(),
      };
      ensureIdleWatcher();
      return { mode: 'embedded', baseUrl, apiKey: '' };
    }
    // 等待其他并发请求自然排空（最多 3 秒），避免热重启瞬间直接 SIGTERM 掐断在途请求
    const drainDeadline = Date.now() + 3000;
    while (state.inFlightRequests > 1 && Date.now() < drainDeadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    await stopEmbeddedEngine();
    await new Promise((r) => setTimeout(r, 300));
  }

  if (state.startPromise) {
    const resolvedUrl = await state.startPromise;
    return { mode: 'embedded', baseUrl: resolvedUrl, apiKey: '' };
  }

  const runtimeDir = resolveWeKnoraRuntimeDir();
  if (!runtimeDir) {
    console.error('[weknora] runtime binary not found (run `npm run kb:build-engine` in dev)');
    const errMsg =
      '缺少本地知识库运行组件，请重新安装应用，或在设置中改用外部知识库服务。';
    state.lastError = errMsg;
    throw new Error(errMsg);
  }

  state.startPromise = (async () => {
    try {
      bindProcessCleanup();

      // 内部端口 38750 若被其他非 WeKnora 进程占用，顺延探测 38751~38760（主 MCP 端口 38749 永远固定不变）
      const preferredPort = Number(process.env.WEKNORA_PORT || 38750) || 38750;
      const pickedPort = await findAvailableWeKnoraPort(preferredPort);
      state.port = pickedPort;
      const activeBaseUrl = `http://127.0.0.1:${pickedPort}`;

      const secrets = loadOrCreateEngineSecrets();
      const dataDir = getWeKnoraDataDir();
      const filesDir = path.join(dataDir, 'files');
      const dbPath = path.join(dataDir, 'weknora.db');
      mkdirSync(filesDir, { recursive: true });

      const binPath = path.join(runtimeDir, BINARY_FILENAME);
      const bundledDictDir = path.join(runtimeDir, 'dict');
      const hasBundledDict = existsSync(path.join(bundledDictDir, 'jieba.dict.utf8'));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        // 避免 CI 构建的 gojieba 回退读取构建机 GOPATH 路径而启动崩溃；
        // Windows 下使用相对路径 'dict'（cwd=runtimeDir），规避 MinGW C++ ifstream 对非 ASCII 路径的编码问题。
        ...(hasBundledDict && !process.env.JIEBA_DICT_DIR
          ? { JIEBA_DICT_DIR: IS_WIN ? 'dict' : bundledDictDir }
          : {}),
        GIN_MODE: 'release',
        LOG_LEVEL: process.env.WEKNORA_LOG_LEVEL || 'warn',
        SERVER_HOST: '127.0.0.1',
        SERVER_PORT: String(state.port),
        DB_DRIVER: 'sqlite',
        DB_PATH: dbPath,
        AUTO_MIGRATE: 'true',
        RETRIEVE_DRIVER: 'sqlite',
        STORAGE_TYPE: 'local',
        LOCAL_STORAGE_BASE_DIR: filesDir,
        STREAM_MANAGER_TYPE: 'memory',
        OLLAMA_BASE_URL: kbSettings.ollamaBaseUrl || 'http://127.0.0.1:11434',
        SSRF_WHITELIST: desiredSsrfWhitelist,
        SSRF_WHITELIST_EXTRA: desiredSsrfWhitelist,
        SYSTEM_AES_KEY: secrets.aesKey,
        SYSTEM_SIGNING_KEY: secrets.signingKey,
        JWT_SECRET: secrets.jwtSecret,
        NEO4J_ENABLE: 'false',
        WEKNORA_SANDBOX_MODE: 'disabled',
        ENABLE_GRAPH_RAG: 'false',
        DISABLE_REGISTRATION: 'false',
        CONCURRENCY_POOL_SIZE: '3',
      };

      state.recentLogs = [];
      state.lastError = null;

      const child = spawn(binPath, [], {
        cwd: runtimeDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      state.child = child;

      const pushLog = (chunk: Buffer) => {
        const lines = chunk
          .toString('utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          state.recentLogs.push(line);
          if (state.recentLogs.length > 40) state.recentLogs.shift();
        }
      };

      child.stdout?.on('data', pushLog);
      child.stderr?.on('data', pushLog);

      let exitedEarly: string | null = null;
      child.once('exit', (code, signal) => {
        if (state.child === child) {
          state.child = null;
          state.healthCache = null;
        }
        console.error(`[weknora] process exited early (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
        exitedEarly = '本地知识库服务意外中断，请尝试重新启动';
      });

      child.once('error', (err) => {
        if (state.child === child) {
          state.child = null;
          state.healthCache = null;
        }
        console.error('[weknora] failed to spawn process:', err);
        exitedEarly = '本地知识库服务启动失败，请重试';
      });

      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        if (exitedEarly) {
          const tail = state.recentLogs.slice(-6).join(' | ');
          if (tail) console.error('[weknora] recent stderr/stdout:', tail);
          state.lastError = exitedEarly;
          throw new Error(exitedEarly);
        }
        if (await checkHealth(activeBaseUrl, 800)) {
          state.lastError = null;
          state.ssrfWhitelist = desiredSsrfWhitelist;
          state.healthCache = {
            mode: 'embedded',
            baseUrl: activeBaseUrl,
            apiKey: '',
            ssrfWhitelist: desiredSsrfWhitelist,
            ownedByProcess: true,
            checkedAt: Date.now(),
          };
          state.lastActivityAt = Date.now();
          ensureIdleWatcher();
          return activeBaseUrl;
        }
        await new Promise((r) => setTimeout(r, 350));
      }

      const tail = state.recentLogs.slice(-6).join(' | ');
      if (tail) console.error('[weknora] startup timed out, recent logs:', tail);
      const timeoutMsg = '本地知识库服务启动超时，请稍后重试';
      state.lastError = timeoutMsg;
      await stopEmbeddedEngine();
      throw new Error(timeoutMsg);
    } finally {
      state.startPromise = null;
    }
  })();

  const resolvedUrl = await state.startPromise;
  return { mode: 'embedded', baseUrl: resolvedUrl, apiKey: '' };
}

export async function getEngineStatus(): Promise<EngineRuntimeStatus> {
  const [kbSettings, chatSpec, embedSpec, rerankSpec] = await Promise.all([
    getKbSettings(),
    resolveModelForScene('chat_main'),
    resolveModelForScene('embedding'),
    resolveModelForScene('rerank'),
  ]);

  const runtimeDir = resolveWeKnoraRuntimeDir();
  const manifest = readWeKnoraManifest(runtimeDir);
  const state = getState();

  const isExternal = kbSettings.engineMode === 'external';
  const baseUrl = isExternal ? kbSettings.externalBaseUrl : getEmbeddedBaseUrl();
  const healthy = baseUrl ? await checkHealth(baseUrl, 1200) : false;

  const embeddingConfigured = Boolean(embedSpec?.model);
  const rerankConfigured = Boolean(rerankSpec?.model);
  const chatConfigured = Boolean(chatSpec?.model);

  return {
    mode: kbSettings.engineMode,
    running: isExternal ? healthy : Boolean(state.child) || healthy,
    healthy,
    baseUrl,
    binaryFound: Boolean(runtimeDir),
    binaryPath: runtimeDir ? path.join(runtimeDir, BINARY_FILENAME) : null,
    version: manifest.version ?? null,
    anydocEnabled: Boolean(manifest.anydoc),
    embeddingConfigured,
    rerankConfigured,
    chatConfigured,
    lastError: state.lastError,
  };
}
