import type { PublicMetaMode } from "@hots-stats/shared-types";
import {
  PUBLIC_COPY,
  type PublicLocale,
  gameModeLabel,
  localeOfPath,
  publicPathsFor,
  roleLabel,
  translatePublicPath,
} from "~/utils/publicI18n";

const INTL_LOCALE: Record<PublicLocale, string> = { fr: "fr-FR", en: "en-GB" };

/**
 * Language of the public pages, from the URL (/en/... = English): the copy
 * (`t`), the paths in that language, and the few formatters whose output
 * differs between languages. Every page under /meta uses it, so the same page
 * file renders /meta/heros/abathur and /en/meta/heroes/abathur.
 */
export function usePublicI18n() {
  const route = useRoute();
  const locale = computed<PublicLocale>(() => localeOfPath(route.path));
  const t = computed(() => PUBLIC_COPY[locale.value]);
  const paths = computed(() => publicPathsFor(locale.value));

  return {
    locale,
    t,
    paths,
    /** The current page in the other language, or null when it only exists in French. */
    alternatePath: (to: PublicLocale) => translatePublicPath(route.path, to),
    role: (role: string | null | undefined) => roleLabel(role, locale.value),
    mode: (mode: PublicMetaMode) => t.value.modes[mode],
    gameMode: (mode: string) => gameModeLabel(mode, locale.value),
    number: (value: number) => value.toLocaleString(INTL_LOCALE[locale.value]),
    date: (iso: string) =>
      new Date(iso).toLocaleDateString(INTL_LOCALE[locale.value], { day: "numeric", month: "long", year: "numeric" }),
    /** Breadcrumb trail (JSON-LD) from the language's root: the landing in French, /en/meta in English. */
    crumbs: (items: { name: string; path: string }[]) => [
      ...(paths.value.home ? [{ name: t.value.crumbs.home, path: paths.value.home }] : []),
      ...items,
    ],
    kda: (kda: number | null) => (kda === null ? (locale.value === "en" ? "Perfect" : "Parfait") : kda.toFixed(2)),
  };
}
