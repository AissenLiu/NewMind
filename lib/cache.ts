/**
 * 进程级超轻量级缓存引擎（版本失效 + TTL + LRU + Single-Flight 并发合并）。
 * - 零外部依赖，挂在 globalThis 上跨 Next.js HMR / 路由模块实例共享；
 * - 写操作调用 bumpDomainVersion(domain) 即可立即失效全部相关缓存，保证 100% Read-Your-Writes 强一致。
 */

export type CacheDomain =
  | 'license'
  | 'settings'
  | 'brain_settings'
  | 'kb_settings'
  | 'kb'
  | 'tasks'
  | 'notes'
  | 'ideas'
  | 'brain'
  | 'sessions'
  | 'mcp';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  versionStamp: string;
}

interface CacheStoreState {
  versions: Record<CacheDomain, number>;
  entries: Map<string, CacheEntry<unknown>>;
  inflight: Map<string, Promise<unknown>>;
}

const MAX_CACHE_ENTRIES = 512;

const globalForCache = globalThis as unknown as {
  __newmindServerCache?: CacheStoreState;
};

function getStore(): CacheStoreState {
  if (!globalForCache.__newmindServerCache) {
    globalForCache.__newmindServerCache = {
      versions: {
        license: 1,
        settings: 1,
        brain_settings: 1,
        kb_settings: 1,
        kb: 1,
        tasks: 1,
        notes: 1,
        ideas: 1,
        brain: 1,
        sessions: 1,
        mcp: 1,
      },
      entries: new Map(),
      inflight: new Map(),
    };
  }
  return globalForCache.__newmindServerCache;
}

export function getDomainVersionStamp(domains: CacheDomain[]): string {
  if (domains.length === 0) return '0';
  const versions = getStore().versions;
  if (domains.length === 1) return String(versions[domains[0]] ?? 1);
  let out = '';
  for (let i = 0; i < domains.length; i++) {
    if (i > 0) out += ':';
    out += String(versions[domains[i]] ?? 1);
  }
  return out;
}

export function bumpDomainVersion(...domains: CacheDomain[]): void {
  const store = getStore();
  for (const d of domains) {
    store.versions[d] = (store.versions[d] ?? 1) + 1;
  }
}

export function deleteCacheKey(key: string): void {
  const store = getStore();
  store.entries.delete(key);
}

export function clearCacheByPrefix(prefix: string): void {
  const store = getStore();
  for (const k of store.entries.keys()) {
    if (k.startsWith(prefix)) {
      store.entries.delete(k);
    }
  }
}

/**
 * 读取/计算带版本校验与并发合并（Single-Flight）的缓存值。
 * 若同一 key 在未命中时并发到达 10 个请求，仅执行 1 次 loader。
 */
export async function getOrComputeCached<T>(options: {
  key: string;
  ttlMs: number;
  domains?: CacheDomain[];
  loader: () => Promise<T>;
}): Promise<T> {
  const store = getStore();
  const now = Date.now();
  const stamp = options.domains ? getDomainVersionStamp(options.domains) : 'static';

  const hit = store.entries.get(options.key);
  if (hit && hit.expiresAt > now && hit.versionStamp === stamp) {
    // 刷新 LRU 热度，确保高频键不会被先淘汰
    store.entries.delete(options.key);
    store.entries.set(options.key, hit);
    return hit.value as T;
  }

  const flightKey = `${options.key}|${stamp}`;
  const pending = store.inflight.get(flightKey);
  if (pending) {
    return pending as Promise<T>;
  }

  const promise = (async () => {
    try {
      const value = await options.loader();
      // 再次检查写入期间版本是否被修改，若未被修改才入缓存，杜绝脏写覆盖
      const postStamp = options.domains ? getDomainVersionStamp(options.domains) : 'static';
      if (postStamp === stamp) {
        store.entries.delete(options.key);
        if (store.entries.size >= MAX_CACHE_ENTRIES) {
          const oldest = store.entries.keys().next().value;
          if (oldest !== undefined) store.entries.delete(oldest);
        }
        store.entries.set(options.key, {
          value,
          expiresAt: Date.now() + options.ttlMs,
          versionStamp: stamp,
        });
      }
      return value;
    } finally {
      store.inflight.delete(flightKey);
    }
  })();

  store.inflight.set(flightKey, promise);
  return promise;
}
