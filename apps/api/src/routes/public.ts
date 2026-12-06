import { db, users } from "@hots-stats/db";
import { PUBLIC_META_MODE_KEYS, type PublicMetaMode } from "@hots-stats/shared-types";
import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { type Scope, linkedBattletags } from "../lib/account-scope";
import { createTtlCache } from "../lib/ttl-cache";
import {
  getPublicHero,
  getPublicHeroVersus,
  getPublicHeroes,
  getPublicMap,
  getPublicMaps,
  getPublicOverview,
  getPublicSitemap,
} from "../services/public-meta.service";
import { getStatsSummary } from "../services/stats.service";
import { getHeroSummaries } from "../services/talents.service";

/** Community aggregates only move when a replay is ingested: 5 minutes of
 * staleness is invisible, and it keeps crawlers off the database. */
const META_TTL_MS = 5 * 60 * 1000;
const metaCache = createTtlCache({ ttlMs: META_TTL_MS, maxEntries: 1000 });

/** Exported for tests (a fresh cache per test). */
export function clearPublicMetaCache() {
  metaCache.clear();
}

const modeQuerySchema = z.object({
  mode: z.enum(PUBLIC_META_MODE_KEYS as [PublicMetaMode, ...PublicMetaMode[]]).default("all"),
});

/** Ids are slugs ("li-ming", "cursed-hollow"): anything else is a 404 without
 * a query, and can't grow the cache with junk keys. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

function cacheable(c: Context) {
  // Browsers/CDNs may reuse a response for the cache TTL; the SSR web server
  // fetches server-side, so this mostly matters for a CDN in front of the API.
  c.header("Cache-Control", `public, max-age=${META_TTL_MS / 1000}, stale-while-revalidate=600`);
}

function parseMode(c: Context): PublicMetaMode | null {
  const parsed = modeQuerySchema.safeParse(c.req.query());
  return parsed.success ? parsed.data.mode : null;
}

/**
 * Unauthenticated routes: the shareable profile page (`/u/:handle`) and the
 * community-wide stats behind the web app's public pages (`/meta/*`). Never
 * return a BattleTag or a match id from `/meta/*` (public-meta.service.ts).
 */
export const publicRoute = new Hono()
  .get("/u/:handle", async (c) => {
    const handle = c.req.param("handle");

    const [user] = await db.select().from(users).where(eq(users.publicHandle, handle)).limit(1);
    if (!user) {
      return c.json({ error: "Profile not found" }, 404);
    }

    // A public profile shows every account the owner has linked, merged.
    const profileScope: Scope = { mode: "personal", battletags: await linkedBattletags(user.id) };
    const [summary, heroes] = await Promise.all([
      getStatsSummary(profileScope),
      getHeroSummaries(profileScope),
    ]);

    const topHeroes = [...heroes].sort((a, b) => b.gamesPlayed - a.gamesPlayed).slice(0, 5);

    return c.json({
      profile: {
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        battletag: user.battletag,
        publicHandle: user.publicHandle,
      },
      summary,
      topHeroes,
    });
  })
  .get("/meta/overview", async (c) => {
    const mode = parseMode(c);
    if (!mode) return c.json({ error: "Invalid mode" }, 400);
    cacheable(c);
    return c.json(await metaCache.get(`overview:${mode}`, () => getPublicOverview(mode)));
  })
  .get("/meta/heroes", async (c) => {
    const mode = parseMode(c);
    if (!mode) return c.json({ error: "Invalid mode" }, 400);
    cacheable(c);
    return c.json(await metaCache.get(`heroes:${mode}`, () => getPublicHeroes(mode)));
  })
  .get("/meta/heroes/:heroId", async (c) => {
    const mode = parseMode(c);
    if (!mode) return c.json({ error: "Invalid mode" }, 400);
    const heroId = c.req.param("heroId");
    if (!SLUG.test(heroId)) return c.json({ error: "Hero not found" }, 404);
    const hero = await metaCache.get(`hero:${mode}:${heroId}`, () => getPublicHero(mode, heroId));
    if (!hero) return c.json({ error: "Hero not found" }, 404);
    cacheable(c);
    return c.json(hero);
  })
  .get("/meta/heroes/:heroId/vs/:opponentId", async (c) => {
    const mode = parseMode(c);
    if (!mode) return c.json({ error: "Invalid mode" }, 400);
    const { heroId, opponentId } = c.req.param();
    if (!SLUG.test(heroId) || !SLUG.test(opponentId)) return c.json({ error: "Hero not found" }, 404);
    const versus = await metaCache.get(`vs:${mode}:${heroId}:${opponentId}`, () =>
      getPublicHeroVersus(mode, heroId, opponentId),
    );
    if (!versus) return c.json({ error: "Hero not found" }, 404);
    cacheable(c);
    return c.json(versus);
  })
  .get("/meta/maps", async (c) => {
    const mode = parseMode(c);
    if (!mode) return c.json({ error: "Invalid mode" }, 400);
    cacheable(c);
    return c.json(await metaCache.get(`maps:${mode}`, () => getPublicMaps(mode)));
  })
  .get("/meta/maps/:mapId", async (c) => {
    const mapId = c.req.param("mapId");
    if (!SLUG.test(mapId)) return c.json({ error: "Map not found" }, 404);
    const map = await metaCache.get(`map:${mapId}`, () => getPublicMap(mapId));
    if (!map) return c.json({ error: "Map not found" }, 404);
    cacheable(c);
    return c.json(map);
  })
  .get("/meta/sitemap", async (c) => {
    cacheable(c);
    return c.json(await metaCache.get("sitemap", () => getPublicSitemap()));
  });
