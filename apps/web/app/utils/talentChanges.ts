import type { HeroTalentFile, LocalizedText } from "~/types/talents";
import { buildOfVersion, patchLabel } from "~/utils/talentData";

/**
 * "Changements de talents par patch" (public/data/talent-changes.json, built by
 * scripts/build-talent-changes.ts from the per-hero talent files). Each talent
 * only records the live build it *last* changed in (`changedIn`), so a patch
 * lists the talents whose latest change it is -- an older patch loses the
 * talents changed again since. The pages say so.
 *
 * No Nuxt imports: used by the build script and unit-tested directly.
 */

export interface TalentChange {
  id: string;
  tier: number;
  name: LocalizedText;
  /** Today's short description (safe HTML, see TalentDetail.short). */
  short: LocalizedText;
  /** Exact live build, e.g. "2.57.1.98746". */
  changedIn: string;
}

export interface TalentChangeHero {
  /** /meta/heros/:slug of the hero, null when the hero isn't in the catalog. */
  heroSlug: string | null;
  heroName: LocalizedText;
  talents: TalentChange[];
}

export interface TalentChangePatch {
  /** "2.57.1" (what players call the patch; several builds may share it). */
  patch: string;
  /** Highest build of the patch, for ordering. */
  build: number;
  talentCount: number;
  heroes: TalentChangeHero[];
}

export interface TalentChangesFile {
  /** Talent data version these changes were computed from. */
  version: string;
  trackedSince: string;
  patches: TalentChangePatch[];
}

export function buildTalentChanges(
  files: HeroTalentFile[],
  heroSlugOf: (file: HeroTalentFile) => string | null,
): TalentChangesFile {
  const patches = new Map<string, { build: number; heroes: Map<string, TalentChangeHero> }>();
  for (const file of files) {
    for (const tier of file.tiers) {
      for (const talent of tier.talents) {
        if (!talent.changedIn) continue;
        const patch = patchLabel(talent.changedIn);
        const build = buildOfVersion(talent.changedIn) ?? 0;
        const entry = patches.get(patch) ?? { build: 0, heroes: new Map() };
        entry.build = Math.max(entry.build, build);
        const hero = entry.heroes.get(file.hero.key) ?? {
          heroSlug: heroSlugOf(file),
          heroName: file.hero.name,
          talents: [],
        };
        hero.talents.push({
          id: talent.id,
          tier: tier.tier,
          name: talent.name,
          short: talent.short,
          changedIn: talent.changedIn,
        });
        entry.heroes.set(file.hero.key, hero);
        patches.set(patch, entry);
      }
    }
  }
  const first = files[0];
  return {
    version: first?.version ?? "",
    trackedSince: first?.trackedSince ?? "",
    patches: [...patches.entries()]
      .map(([patch, entry]) => {
        const heroes = [...entry.heroes.values()]
          .map((hero) => ({ ...hero, talents: hero.talents.sort((a, b) => a.tier - b.tier || a.id.localeCompare(b.id)) }))
          .sort((a, b) => a.heroName.fr.localeCompare(b.heroName.fr));
        return {
          patch,
          build: entry.build,
          talentCount: heroes.reduce((sum, hero) => sum + hero.talents.length, 0),
          heroes,
        };
      })
      .sort((a, b) => b.build - a.build),
  };
}
