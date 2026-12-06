import { describe, expect, test } from "vitest";
import {
  PRIVATE_PATH_PREFIXES,
  absoluteUrl,
  breadcrumbJsonLd,
  clampDescription,
  publicPaths,
  robotsTxt,
  sitemapXml,
} from "./seo";

describe("absoluteUrl", () => {
  test("joins without double slashes and keeps absolute URLs", () => {
    expect(absoluteUrl("https://hots.example/", "/meta")).toBe("https://hots.example/meta");
    expect(absoluteUrl("https://hots.example", "meta")).toBe("https://hots.example/meta");
    expect(absoluteUrl("https://hots.example", "/")).toBe("https://hots.example/");
    expect(absoluteUrl("https://hots.example", "https://cdn.example/a.png")).toBe("https://cdn.example/a.png");
  });
});

describe("clampDescription", () => {
  test("leaves short text alone and normalizes whitespace", () => {
    expect(clampDescription("  a \n b  ")).toBe("a b");
  });
  test("cuts long text on a word boundary under the limit", () => {
    const out = clampDescription("mot ".repeat(80), 50);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith("mot…")).toBe(true);
  });
});

describe("robotsTxt", () => {
  test("disallows every private section and points to the sitemap", () => {
    const txt = robotsTxt("https://hots.example", true);
    for (const prefix of PRIVATE_PATH_PREFIXES) expect(txt).toContain(`Disallow: ${prefix}\n`);
    expect(txt).toContain("Sitemap: https://hots.example/sitemap.xml");
    expect(txt).not.toMatch(/Disallow: \/meta/);
  });
  test("disallows everything on a non-indexable deployment", () => {
    expect(robotsTxt("https://staging.example", false)).toBe("User-agent: *\nDisallow: /\n");
  });
  test("public /meta paths never fall under a private prefix", () => {
    const paths = [publicPaths.meta, publicPaths.heroes, publicPaths.hero("li-ming"), publicPaths.maps, publicPaths.map("sky-temple")];
    for (const path of paths) {
      expect(PRIVATE_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))).toBe(false);
    }
  });
});

describe("sitemapXml", () => {
  test("absolute, escaped locs with day-precision lastmod", () => {
    const xml = sitemapXml("https://hots.example", [
      { path: "/meta/heros/li-ming", lastmod: "2026-11-30T20:00:00.000Z", priority: 0.8 },
      { path: "/a&b" },
    ]);
    expect(xml).toContain("<loc>https://hots.example/meta/heros/li-ming</loc>");
    expect(xml).toContain("<lastmod>2026-11-30</lastmod>");
    expect(xml).toContain("<priority>0.8</priority>");
    expect(xml).toContain("<loc>https://hots.example/a&amp;b</loc>");
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  });
});

describe("breadcrumbJsonLd", () => {
  test("numbers items from 1 with absolute URLs", () => {
    const ld = breadcrumbJsonLd("https://hots.example", [
      { name: "Accueil", path: "/" },
      { name: "Héros", path: "/meta/heros" },
    ]);
    expect(ld.itemListElement[1]).toEqual({
      "@type": "ListItem",
      position: 2,
      name: "Héros",
      item: "https://hots.example/meta/heros",
    });
  });
});

describe("entity share cards", () => {
  test("a catalog hero/map gets its own card, an unknown one the generic image", async () => {
    const { heroOgImage, mapOgImage } = await import("./seo");
    expect(heroOgImage("alarak")).toBe("/og/heros/alarak.jpg");
    expect(heroOgImage("new-hero-2027")).toBe("/og/meta-heros-index.png");
    expect(mapOgImage("sky-temple")).toBe("/og/cartes/sky-temple.jpg");
  });
});

describe("role pages", () => {
  test("one page per hero role, unique slugs", async () => {
    const { PUBLIC_ROLE_PAGES } = await import("./publicRoles");
    expect(new Set(PUBLIC_ROLE_PAGES.map((p) => p.role)).size).toBe(6);
    expect(new Set(PUBLIC_ROLE_PAGES.map((p) => p.slug)).size).toBe(6);
  });
});
