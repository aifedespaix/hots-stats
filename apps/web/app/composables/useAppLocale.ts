import { type AppLocale } from "~/utils/gameNames";
import { isPublicMetaPath, localeOfPath, publicPathsFor, translatePublicPath } from "~/utils/publicI18n";

/**
 * The site's language, one for everything: the interface copy, the names of
 * heroes, maps, roles and talents. The /meta pages take it from their URL
 * (/en/meta/... = English: one URL per language, for search engines);
 * everywhere else it is the `lang` cookie, which the /meta pages keep in step
 * so the visitor stays in their language when they enter the dashboard.
 */
export function useAppLocale() {
  const route = useRoute();
  const cookie = useCookie<AppLocale>("lang", {
    default: () => "fr",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });

  const onPublicMeta = computed(() => isPublicMetaPath(route.path));
  const locale = computed<AppLocale>(() =>
    onPublicMeta.value ? localeOfPath(route.path) : cookie.value === "en" ? "en" : "fr",
  );

  // Client only: a Set-Cookie on a crawlable /meta response would make it uncacheable.
  if (import.meta.client) {
    watch(
      [onPublicMeta, locale],
      ([isMeta, value]) => {
        if (isMeta) cookie.value = value;
      },
      { immediate: true },
    );
  }

  async function setLocale(next: AppLocale) {
    cookie.value = next;
    if (!onPublicMeta.value) return;
    // A /meta page is its language's URL: go to its twin (the /meta home for a page that has none).
    const target = translatePublicPath(route.path, next) ?? publicPathsFor(next).meta;
    const mode = route.query.mode ? `?mode=${encodeURIComponent(String(route.query.mode))}` : "";
    await navigateTo(`${target}${mode}`);
  }

  return { locale, setLocale };
}
