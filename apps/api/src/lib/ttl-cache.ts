/**
 * Tiny per-process TTL cache for the unauthenticated `/public/meta/*` reads:
 * crawlers and anonymous visitors hit the same handful of community-wide
 * aggregates over and over, and those numbers only move when a replay is
 * ingested. Caching the *promise* also collapses concurrent misses into one
 * query. Bounded (oldest entry evicted first) because keys include
 * caller-supplied ids. Approximate behind several API replicas, which is fine:
 * the worst case is each replica computing its own copy once per TTL.
 */
export interface TtlCache {
  /** @param now injectable so tests do not depend on the wall clock. */
  get<T>(key: string, compute: () => Promise<T>, now?: number): Promise<T>;
  clear(): void;
  readonly size: number;
}

export function createTtlCache(opts: { ttlMs: number; maxEntries: number }): TtlCache {
  const entries = new Map<string, { expiresAt: number; value: Promise<unknown> }>();
  return {
    get<T>(key: string, compute: () => Promise<T>, now = Date.now()): Promise<T> {
      const hit = entries.get(key);
      if (hit && hit.expiresAt > now) return hit.value as Promise<T>;
      if (hit) entries.delete(key);

      const value = compute();
      entries.set(key, { expiresAt: now + opts.ttlMs, value });
      // A failed computation must not be served for a whole TTL.
      value.catch(() => {
        if (entries.get(key)?.value === value) entries.delete(key);
      });
      while (entries.size > opts.maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return value;
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}
