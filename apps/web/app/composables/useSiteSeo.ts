import { localeOfPath } from "~/utils/publicI18n";
import { SITE_NAME, absoluteUrl, clampDescription, hreflangAlternates } from "~/utils/seo";

export interface SiteSeoInput {
  /** Page title (the "- HotS Analytics" suffix comes from the title template). */
  title: MaybeRefOrGetter<string>;
  description: MaybeRefOrGetter<string>;
  /** Canonical path, without query string: filtered variants (?mode=...) all
   * point to the unfiltered page so they never compete in search results. */
  path: MaybeRefOrGetter<string>;
  /** Path or absolute URL of a 1200x630 image. */
  image?: MaybeRefOrGetter<string>;
  type?: "website" | "profile" | "article";
  /** false = noindex (private pages, empty states). */
  index?: MaybeRefOrGetter<boolean>;
}

/**
 * One call per public page: title/description, canonical, absolute og:url and
 * og:image (crawlers and link unfurlers ignore relative ones), Twitter card and
 * robots. Pages behind a login keep plain `useSeoMeta({ robots: "noindex" })`.
 */
export function useSiteSeo(input: SiteSeoInput) {
  const config = useRuntimeConfig();
  const siteUrl = config.public.siteUrl as string;
  const indexableSite = config.public.siteIndexable !== false;

  const url = computed(() => absoluteUrl(siteUrl, toValue(input.path)));
  const imagePath = computed(() => toValue(input.image) ?? "/og/index.png");
  const image = computed(() => absoluteUrl(siteUrl, imagePath.value));
  // Only the generated /og/ cards are known to be 1200x630 (an avatar is not).
  const isOgCard = computed(() => imagePath.value.startsWith("/og/"));
  const description = computed(() => clampDescription(toValue(input.description)));
  const fullTitle = computed(() => `${toValue(input.title)} - ${SITE_NAME}`);
  const robots = computed(() =>
    indexableSite && (toValue(input.index) ?? true)
      ? "index, follow, max-image-preview:large, max-snippet:-1"
      : "noindex, follow",
  );

  useSeoMeta({
    title: () => toValue(input.title),
    description: () => description.value,
    ogTitle: () => fullTitle.value,
    ogDescription: () => description.value,
    ogUrl: () => url.value,
    ogType: input.type ?? "website",
    ogImage: () => image.value,
    ogImageWidth: () => (isOgCard.value ? 1200 : undefined),
    ogImageHeight: () => (isOgCard.value ? 630 : undefined),
    ogImageAlt: () => fullTitle.value,
    twitterCard: () => (isOgCard.value ? "summary_large_image" : "summary"),
    twitterTitle: () => fullTitle.value,
    twitterDescription: () => description.value,
    twitterImage: () => image.value,
    robots: () => robots.value,
    ogLocale: () => (localeOfPath(toValue(input.path)) === "en" ? "en_GB" : "fr_FR"),
    ogLocaleAlternate: () => {
      const alternates = hreflangAlternates(toValue(input.path));
      if (!alternates.en) return undefined;
      return localeOfPath(toValue(input.path)) === "en" ? "fr_FR" : "en_GB";
    },
  });
  // Pages of the /meta section exist in French and English: each language
  // version lists both (and x-default = French), as Google expects.
  const alternates = computed(() =>
    Object.entries(hreflangAlternates(toValue(input.path))).map(([hreflang, path]) => ({
      rel: "alternate" as const,
      hreflang,
      href: absoluteUrl(siteUrl, path!),
    })),
  );
  useHead({ link: () => [{ rel: "canonical" as const, href: url.value }, ...alternates.value] });
}

/** Injects schema.org JSON-LD (one script tag per call). */
export function useJsonLd(data: MaybeRefOrGetter<object | object[]>) {
  useHead({
    script: [
      {
        type: "application/ld+json",
        // JSON.stringify escapes quotes; "<" is escaped too so a name can never close the script tag.
        innerHTML: () => JSON.stringify(toValue(data)).replace(/</g, "\\u003c"),
      },
    ],
  });
}
