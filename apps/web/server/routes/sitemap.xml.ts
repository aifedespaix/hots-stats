import type { PublicSitemapResponse } from "@hots-stats/shared-types";
import { PUBLIC_ROLE_PAGES } from "~/utils/publicRoles";
import { type SitemapEntry, publicPaths, sitemapXml } from "~/utils/seo";

/**
 * /sitemap.xml: the public pages only (landing + /meta section). Hero and map
 * ids come from the API, so a hero added by a patch shows up without a deploy.
 * Shared profiles (/u/:handle) are deliberately left out: they stay reachable
 * by link, but the site doesn't advertise its users.
 */
export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const siteUrl = config.public.siteUrl as string;

  let data: PublicSitemapResponse | null = null;
  try {
    data = await $fetch<PublicSitemapResponse>("/public/meta/sitemap", { baseURL: config.public.apiBase as string });
  } catch {
    // API down: still serve the static part rather than a 500 crawlers would cache.
  }

  const last = data?.lastMatchAt ?? null;
  const entries: SitemapEntry[] = [
    { path: publicPaths.home, lastmod: last, changefreq: "daily", priority: 1 },
    { path: publicPaths.meta, lastmod: last, changefreq: "daily", priority: 0.9 },
    { path: publicPaths.heroes, lastmod: last, changefreq: "daily", priority: 0.9 },
    { path: publicPaths.maps, lastmod: last, changefreq: "weekly", priority: 0.7 },
    ...PUBLIC_ROLE_PAGES.map((page) => ({
      path: publicPaths.role(page.slug),
      lastmod: last,
      changefreq: "daily" as const,
      priority: 0.8,
    })),
    ...(data?.heroes ?? []).map((hero) => ({
      path: publicPaths.hero(hero.heroId),
      lastmod: hero.lastPlayedAt,
      changefreq: "weekly" as const,
      priority: 0.8,
    })),
    // Only pairs with enough games: the others are noindex (thin page).
    ...(data?.matchups ?? []).map((pair) => ({
      path: publicPaths.versus(pair.heroId, pair.opponentId),
      lastmod: last,
      changefreq: "weekly" as const,
      priority: 0.5,
    })),
    // Unplayed maps are noindex (thin page): not listed.
    ...(data?.maps ?? [])
      .filter((map) => map.lastPlayedAt !== null)
      .map((map) => ({
        path: publicPaths.map(map.mapId),
        lastmod: map.lastPlayedAt,
        changefreq: "weekly" as const,
        priority: 0.6,
      })),
  ];

  setHeader(event, "Content-Type", "application/xml; charset=utf-8");
  setHeader(event, "Cache-Control", "public, max-age=3600");
  return sitemapXml(siteUrl, entries);
});
