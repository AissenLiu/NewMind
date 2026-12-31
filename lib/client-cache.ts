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

const MAX_CLIENT_CACHE_ENTRIES = 200;

const cacheStore = new Map<string, ClientCacheEntry<unknown>>();
const inflightStore = new Map<string, Promise<unknown>>();
const genStore = new Map<string, number>();

function bumpGen(key: string): number {
  const next = (genStore.get(key) ?? 0) + 1;
  genStore.set(key, next);
  return next;
}

export function peekClientCache<T>(key: string): T | null {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cacheStore.delete(key);
    return null;
  }
  cacheStore.delete(key);
  cacheStore.set(key, entry);
  return entry.value as T;
}

export function setClientCache<T>(key: string, value: T, ttlMs: number): void {
  const now = Date.now();
  cacheStore.delete(key);
  while (cacheStore.size >= MAX_CLIENT_CACHE_ENTRIES) {
    const oldest = cacheStore.keys().next().value;
    if (oldest === undefined) break;
    cacheStore.delete(oldest);
  }
  cacheStore.set(key, { value, fetchedAt: now, expiresAt: now + ttlMs });
}

export function invalidateClientCache(prefixOrKey: string): void {
  const touched = new Set<string>([prefixOrKey]);
  for (const k of cacheStore.keys()) {
    if (k === prefixOrKey || k.startsWith(prefixOrKey)) {
      cacheStore.delete(k);
      touched.add(k);
    }
  }
  for (const k of inflightStore.keys()) {
    if (k === prefixOrKey || k.startsWith(prefixOrKey)) {
      inflightStore.delete(k);
      touched.add(k);
    }
  }
  for (const k of touched) {
    bumpGen(k);
  }
}

export async function fetchJsonCached<T>(
  url: string,
  ttlMs = 10_000,
  options?: { force?: boolean }
): Promise<T | null> {
  let requestGen = genStore.get(url) ?? 0;

  if (options?.force) {
    cacheStore.delete(url);
    inflightStore.delete(url);
    requestGen = bumpGen(url);
  } else {
    const cached = peekClientCache<T>(url);
    if (cached !== null) return cached;

    const existingFlight = inflightStore.get(url);
    if (existingFlight) {
      return existingFlight as Promise<T | null>;
    }
  }

  const run = async (): Promise<T | null> => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = (await res.json()) as T;
      if ((genStore.get(url) ?? 0) === requestGen) {
        setClientCache(url, data, ttlMs);
      }
      return data;
    } catch {
      return null;
    } finally {
      if (inflightStore.get(url) === promise) {
        inflightStore.delete(url);
      }
    }
  };

  const promise = run();
  inflightStore.set(url, promise);
  return promise;
}
