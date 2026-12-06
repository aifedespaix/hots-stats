import { PUBLIC_META_MODE_KEYS, type PublicMetaMode } from "@hots-stats/shared-types";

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
