/**
 * Pure SEO helpers (no Nuxt imports: unit-tested directly, also used by the
 * sitemap/robots server routes). See composables/useSiteSeo.ts for the page
 * side and server/routes/sitemap.xml.ts for the sitemap.
 */

import ogEntities from "~/data/og-entities.json";
import { type PublicLocale, publicPathsFor, translatePublicPath } from "./publicI18n";

export const SITE_NAME = "HotS Analytics";

/** Share card of a hero/map page (scripts/generate-og-entities.ts), or the section's generic one. */
export function heroOgImage(heroId: string): string {
  return ogEntities.heroes.includes(heroId) ? `/og/heros/${heroId}.jpg` : "/og/meta-heros-index.png";
}
export function mapOgImage(mapId: string): string {
  return ogEntities.maps.includes(mapId) ? `/og/cartes/${mapId}.jpg` : "/og/meta-cartes-index.png";
}

/** "https://x.com/" + "/meta" -> "https://x.com/meta"; absolute inputs are kept. */
export function absoluteUrl(siteUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = siteUrl.replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return suffix === "/" ? `${base}/` : `${base}${suffix}`;
}

/** Search-result descriptions are cut around 155-160 characters: trim on a word boundary. */
export function clampDescription(text: string, max = 158): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

export interface BreadcrumbItem {
  name: string;
  path: string;
}

/** schema.org BreadcrumbList (rich result "fil d'Ariane" in search results). */
export function breadcrumbJsonLd(siteUrl: string, items: BreadcrumbItem[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: absoluteUrl(siteUrl, item.path),
    })),
  };
}

/** schema.org WebSite + Organization for the home page (site name in results, knowledge panel). */
export function websiteJsonLd(siteUrl: string, description: string) {
  const url = absoluteUrl(siteUrl, "/");
  return [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      url,
      inLanguage: "fr-FR",
      description,
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: SITE_NAME,
      url,
      logo: absoluteUrl(siteUrl, "/favicon.svg"),
    },
  ];
}

/** Paths a crawler should never fetch: everything behind a login, plus the
 * dashboard's own (private) hero/map pages -- their public, indexable
 * counterparts live under /meta. Order is what robots.txt prints. */
export const PRIVATE_PATH_PREFIXES = [
  "/admin",
  "/analysis",
  "/dashboard",
  "/daemon",
  "/draft",
  "/face-a-face",
  "/friends",
  "/heroes",
  "/maps",
  "/matches",
  "/objectifs",
  "/players",
  "/progress",
  "/session",
  "/settings",
  "/talents",
  "/upload",
] as const;

export function robotsTxt(siteUrl: string, indexable: boolean): string {
  if (!indexable) return "User-agent: *\nDisallow: /\n";
  return [
    "User-agent: *",
    "Allow: /",
    ...PRIVATE_PATH_PREFIXES.map((prefix) => `Disallow: ${prefix}`),
    "",
    `Sitemap: ${absoluteUrl(siteUrl, "/sitemap.xml")}`,
    "",
  ].join("\n");
}

export interface SitemapEntry {
  path: string;
  lastmod?: string | null;
  changefreq?: "daily" | "weekly" | "monthly";
  priority?: number;
  /** hreflang -> path of the same page in each language (x-default included). */
  alternates?: Partial<Record<PublicLocale | "x-default", string>>;
}

/**
 * hreflang alternates of a public page: French, English and x-default (the
 * French page). Empty for a page that only exists in French.
 */
export function hreflangAlternates(path: string): Partial<Record<PublicLocale | "x-default", string>> {
  const fr = translatePublicPath(path, "fr");
  const en = translatePublicPath(path, "en");
  if (!fr || !en) return {};
  return { fr, en, "x-default": fr };
}

/** Adds the English twin of every bilingual entry, both carrying their hreflang alternates. */
export function withEnglishTwins(entries: SitemapEntry[]): SitemapEntry[] {
  return entries.flatMap((entry) => {
    const alternates = hreflangAlternates(entry.path);
    if (!alternates.en) return [entry];
    return [
      { ...entry, alternates },
      { ...entry, path: alternates.en, alternates },
    ];
  });
}

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}

export function sitemapXml(siteUrl: string, entries: SitemapEntry[]): string {
  const urls = entries.map((entry) => {
    const parts = [`    <loc>${escapeXml(absoluteUrl(siteUrl, entry.path))}</loc>`];
    if (entry.lastmod) parts.push(`    <lastmod>${entry.lastmod.slice(0, 10)}</lastmod>`);
    if (entry.changefreq) parts.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    if (entry.priority !== undefined) parts.push(`    <priority>${entry.priority.toFixed(1)}</priority>`);
    for (const [lang, path] of Object.entries(entry.alternates ?? {})) {
      parts.push(`    <xhtml:link rel="alternate" hreflang="${lang}" href="${escapeXml(absoluteUrl(siteUrl, path!))}"/>`);
    }
    return `  <url>\n${parts.join("\n")}\n  </url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}

/** Public, indexable routes, French (the landing is French-only). English ones: `publicPathsFor("en")`. */
export const publicPaths = { ...publicPathsFor("fr"), home: "/" };
