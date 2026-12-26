'use client';

/**
 * 客户端轻量级 SWR + 并发请求合并缓存（纯浏览器模块，零外部依赖）：
 * - 消除多组件（Sidebar / ContextGate / ContextOverview 等）并发重复请求同一 API；
 * - 支持同步 peek，让路由切换实现 0ms 瞬开（零 Loading 闪烁）。
 */

interface ClientCacheEntry<T> {
  value: T;
  fetchedAt: number;
  expiresAt: number;
}

const cacheStore = new Map<string, ClientCacheEntry<unknown>>();
const inflightStore = new Map<string, Promise<unknown>>();

export function peekClientCache<T>(key: string): T | null {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) return null;
  return entry.value as T;
}

export function setClientCache<T>(key: string, value: T, ttlMs: number): void {
  const now = Date.now();
  cacheStore.set(key, { value, fetchedAt: now, expiresAt: now + ttlMs });
}

export function invalidateClientCache(prefixOrKey: string): void {
  if (cacheStore.has(prefixOrKey)) {
    cacheStore.delete(prefixOrKey);
  }
  for (const k of cacheStore.keys()) {
    if (k.startsWith(prefixOrKey)) cacheStore.delete(k);
  }
}

export async function fetchJsonCached<T>(
  url: string,
  ttlMs = 10_000,
  options?: { force?: boolean }
): Promise<T | null> {
  if (!options?.force) {
    const cached = peekClientCache<T>(url);
    if (cached !== null) return cached;
  }

  const existingFlight = inflightStore.get(url);
  if (existingFlight) {
    return existingFlight as Promise<T | null>;
  }

  const promise = (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = (await res.json()) as T;
      setClientCache(url, data, ttlMs);
      return data;
    } catch {
      return null;
    } finally {
      inflightStore.delete(url);
    }
  })();

  inflightStore.set(url, promise);
  return promise;
}
