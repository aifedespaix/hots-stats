import type { TalentChangesFile } from "~/utils/talentChanges";

/**
 * public/data/talent-changes.json, loaded during SSR (the patch pages' content
 * must be in the HTML crawlers get). `pick` keeps the hydration payload to what
 * the page shows: the file is ~300 KB, one patch is a few KB.
 */
export function useTalentChanges<T>(key: string, pick: (file: TalentChangesFile) => T) {
  return useAsyncData(`talent-changes:${key}`, async () => {
    const file = await $fetch<TalentChangesFile>("/data/talent-changes.json", { query: { v: TALENT_INDEX.version } });
    return pick(file);
  });
}
