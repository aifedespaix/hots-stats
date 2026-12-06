import type { NuxtPage } from "nuxt/schema";
import { englishRoutePath } from "./app/utils/publicI18n";

/** English twin of a French /meta page (same component, translated path, "en-" name). */
function englishPage(page: NuxtPage): NuxtPage {
  return {
    ...page,
    path: page.path.startsWith("/") ? englishRoutePath(page.path) : page.path,
    name: page.name ? `en-${page.name}` : undefined,
    children: page.children?.map(englishPage),
  };
}

export default defineNuxtConfig({
  compatibilityDate: "2026-08-15",
  devtools: { enabled: true },
  modules: ["@nuxt/ui", "@nuxt/fonts", "@pinia/nuxt"],
  css: ["~/assets/css/globals.css"],
  ssr: true,
  // The public landing page is generated at build time (SSG, for SEO and speed). Every
  // other route stays server-rendered: they depend on the visitor's session cookie.
  routeRules: {
    "/": { prerender: true },
    // English has no landing: its home is the /meta section.
    "/en": { redirect: { to: "/en/meta", statusCode: 301 } },
    // Static files with stable names (not content-hashed like /_nuxt): cached a
    // week by browsers, revalidated after that.
    "/fonts/**": { headers: { "cache-control": "public, max-age=604800, stale-while-revalidate=86400" } },
    "/images/**": { headers: { "cache-control": "public, max-age=604800, stale-while-revalidate=86400" } },
    "/og/**": { headers: { "cache-control": "public, max-age=604800, stale-while-revalidate=86400" } },
    "/screens/**": { headers: { "cache-control": "public, max-age=604800, stale-while-revalidate=86400" } },
  },
  hooks: {
    // The public /meta section also exists in English, at /en/meta/... with
    // translated segments (/meta/heros/:slug -> /en/meta/heroes/:slug): same page
    // files, the language comes from the URL (usePublicI18n).
    "pages:extend"(pages) {
      pages.push(...pages.filter((page) => page.path === "/meta" || page.path.startsWith("/meta/")).map(englishPage));
    },
  },
  nitro: {
    // Only "/" is prerendered. Crawling its links would also prerender /login and friends,
    // whose SSR reads the session from the API at build time.
    prerender: { crawlLinks: false, routes: ["/"] },
    // Pre-compressed .br/.gz copies of the JS/CSS/JSON, served to browsers that accept
    // them (the CSS alone goes from ~260 KB to ~35 KB) -- whatever sits in front.
    compressPublicAssets: { gzip: true, brotli: true },
  },
  // Type safety is enforced by the separate `bun run typecheck` (nuxt typecheck)
  // command, not in-process here: `typeCheck: true` spawns vue-tsc as a live
  // build-time checker, which is memory-hungry enough to abort the build on
  // resource-constrained targets (e.g. the arm64/Raspberry Pi Docker build).
  typescript: {
    strict: true,
  },
  app: {
    head: {
      htmlAttrs: { lang: "fr" },
      titleTemplate: "%s - HotS Analytics",
      link: [{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }],
      meta: [
        { name: "theme-color", content: "#5500ff" },
        { name: "format-detection", content: "telephone=no" },
      ],
    },
  },
  colorMode: {
    preference: "dark",
    fallback: "dark",
    classSuffix: "",
    dataValue: "theme",
  },
  fonts: {
    families: [
      { name: "Outfit", provider: "google", weights: [400, 500, 600] },
      { name: "JetBrains Mono", provider: "google", weights: [400, 500, 600] },
    ],
    // `throwOnError` defaults to false: a fonts.gstatic.com hiccup during the
    // Docker build now logs a warning and falls back instead of failing the build.
  },
  icon: {
    // Collections are installed locally (@iconify-json/*), so SSR renders
    // icons without calling the Iconify API at runtime (it failed or flashed
    // on every page when that host was unreachable), and the icons actually
    // used in the app are inlined in the client bundle.
    clientBundle: { scan: true },
  },
  runtimeConfig: {
    public: {
      apiBase: process.env.NUXT_PUBLIC_API_BASE || "http://localhost:3001",
      // Absolute origin of the web app, without trailing slash: canonical
      // URLs, og:url/og:image (crawlers ignore relative ones), sitemap.xml
      // and robots.txt are built from it. Set NUXT_PUBLIC_SITE_URL in prod.
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL || "http://localhost:3000",
      // "false" on a staging/preview deployment: robots.txt then disallows
      // everything and every page is noindex, so only production is indexed.
      siteIndexable: process.env.NUXT_PUBLIC_SITE_INDEXABLE !== "false",
    },
  },
});
