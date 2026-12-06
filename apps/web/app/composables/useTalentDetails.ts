import { computed, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import talentIndexJson from "~/data/talent-index.json";
import type { HeroTalentFile, TalentIndex, TalentLanguage } from "~/types/talents";

/**
 * Talent details (descriptions FR/EN, positions in each tier, last change)
 * from scripts/sync-talent-details.ts. The bundled index maps a hero name to
 * its file; each hero's file (public/data/talents/<hero>.json, ~20 KB) is
 * only fetched when a component needs it, once per page load, client-side.
 */

export const TALENT_INDEX = talentIndexJson as TalentIndex;

/** The /data/talents/ file of a hero, from its name in any language ("The Butcher", "Le Boucher", "Butcher"). */
export function heroTalentFileName(heroName: string | null | undefined): string | null {
  if (!heroName) return null;
  return TALENT_INDEX.heroes[normalizeHeroKey(heroName)] ?? null;
}

// Module-level: populated client-side only (the composable never fetches on
// the server), so nothing leaks between SSR requests.
const files = ref<Record<string, HeroTalentFile | null>>({});
const inflight = new Map<string, Promise<void>>();

async function loadHeroFile(name: string): Promise<void> {
  if (name in files.value) return;
  let pending = inflight.get(name);
  if (!pending) {
    pending = $fetch<HeroTalentFile>(`/data/talents/${name}.json`, { query: { v: TALENT_INDEX.version } })
      .then((file) => {
        files.value = { ...files.value, [name]: file };
      })
      .catch(() => {
        files.value = { ...files.value, [name]: null };
      })
      .finally(() => inflight.delete(name));
    inflight.set(name, pending);
  }
  await pending;
}

/** Reactive talent file of one hero (null while loading, or when the hero is unknown). */
export function useHeroTalents(heroName: MaybeRefOrGetter<string | null | undefined>) {
  const fileName = computed(() => heroTalentFileName(toValue(heroName)));
  const file = computed(() => (fileName.value ? (files.value[fileName.value] ?? null) : null));
  const loaded = computed(() => (fileName.value ? fileName.value in files.value : true));
  if (import.meta.client) {
    watch(
      fileName,
      (name) => {
        if (name) void loadHeroFile(name);
      },
      { immediate: true },
    );
  }
  return { file, loaded, fileName };
}

/** Explicit load (e.g. before decoding a pasted build code). */
export async function ensureHeroTalents(heroName: string): Promise<HeroTalentFile | null> {
  const name = heroTalentFileName(heroName);
  if (!name) return null;
  await loadHeroFile(name);
  return files.value[name] ?? null;
}

/**
 * Which language talent names/descriptions are shown in: "fr", "en", or
 * "both" (French first, English beside it). Kept in a cookie so SSR renders
 * the same names as the client.
 */
export function useTalentLanguage() {
  const cookie = useCookie<TalentLanguage>("talent-lang", {
    default: () => "fr",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  const language = useState<TalentLanguage>("talent-lang", () =>
    cookie.value === "en" || cookie.value === "both" ? cookie.value : "fr",
  );
  /** Language of the main label. */
  const primary = computed<"fr" | "en">(() => (language.value === "en" ? "en" : "fr"));
  /** Language shown next to it, if any. */
  const secondary = computed<"fr" | "en" | null>(() => (language.value === "both" ? "en" : null));
  function setLanguage(value: TalentLanguage) {
    language.value = value;
    cookie.value = value;
  }
  /** Talent display name in the main language (falls back to English, then to the spaced-out key). */
  function talentName(talentId: string, heroName: string): string {
    return formatTalentName(talentId, heroName, primary.value);
  }
  return { language, primary, secondary, setLanguage, talentName };
}
