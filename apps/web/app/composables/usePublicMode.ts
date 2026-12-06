import { PUBLIC_META_MODE_KEYS, type PublicMetaMode } from "@hots-stats/shared-types";

export const PUBLIC_MODE_LABELS: Record<PublicMetaMode, string> = {
  all: "Tous modes",
  ranked: "Classé",
  quickmatch: "Partie rapide",
  aram: "ARAM",
};

/** The public pages' `?mode=` filter (default "all"); an unknown value falls back to "all". */
export function usePublicMode() {
  const route = useRoute();
  return computed<PublicMetaMode>(() => {
    const raw = route.query.mode;
    return typeof raw === "string" && (PUBLIC_META_MODE_KEYS as string[]).includes(raw)
      ? (raw as PublicMetaMode)
      : "all";
  });
}
