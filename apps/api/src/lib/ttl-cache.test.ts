import { describe, expect, test } from "bun:test";
import { createTtlCache } from "./ttl-cache";

describe("createTtlCache", () => {
  test("serves a hit until the TTL expires, then recomputes", async () => {
    const cache = createTtlCache({ ttlMs: 1000, maxEntries: 10 });
    let calls = 0;
    const compute = async () => ++calls;
    expect(await cache.get("k", compute, 0)).toBe(1);
    expect(await cache.get("k", compute, 999)).toBe(1);
    expect(await cache.get("k", compute, 1000)).toBe(2);
  });

  test("collapses concurrent misses into one computation", async () => {
    const cache = createTtlCache({ ttlMs: 1000, maxEntries: 10 });
    let calls = 0;
    const compute = () => new Promise<number>((resolve) => setTimeout(() => resolve(++calls), 5));
    const [a, b] = await Promise.all([cache.get("k", compute, 0), cache.get("k", compute, 0)]);
    expect([a, b, calls]).toEqual([1, 1, 1]);
  });

  test("does not keep a rejected computation", async () => {
    const cache = createTtlCache({ ttlMs: 1000, maxEntries: 10 });
    await expect(cache.get("k", () => Promise.reject(new Error("db down")), 0)).rejects.toThrow("db down");
    await Promise.resolve();
    expect(await cache.get("k", async () => "ok", 1)).toBe("ok");
  });

  test("evicts the oldest entry past maxEntries", async () => {
    const cache = createTtlCache({ ttlMs: 1000, maxEntries: 2 });
    await cache.get("a", async () => 1, 0);
    await cache.get("b", async () => 2, 0);
    await cache.get("c", async () => 3, 0);
    expect(cache.size).toBe(2);
    expect(await cache.get("a", async () => 10, 0)).toBe(10);
  });
});
