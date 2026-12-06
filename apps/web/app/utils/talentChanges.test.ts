import { describe, expect, test } from "vitest";
import type { HeroTalentFile, TalentDetail } from "~/types/talents";
import { buildTalentChanges } from "./talentChanges";

const text = (s: string) => ({ en: s, fr: s });
function talent(id: string, changedIn: string | null): TalentDetail {
  return {
    id, sort: 1, ability: "Q", quest: false, icon: null, name: text(id), short: text(id), full: text(id),
    cooldown: { en: null, fr: null }, cost: { en: null, fr: null }, changedIn,
  };
}
function file(key: string, frName: string, tiers: { tier: number; talents: TalentDetail[] }[]): HeroTalentFile {
  return { version: "2.57.1.98785", trackedSince: "2.51.0.80333", hero: { key, hyperlinkId: key, name: { en: key, fr: frName } }, tiers };
}

describe("buildTalentChanges", () => {
  const out = buildTalentChanges(
    [
      file("Zeratul", "Zeratul", [{ tier: 4, talents: [talent("Z4", "2.57.0.98285"), talent("Zx", null)] }]),
      file("Abathur", "Abathur", [
        { tier: 7, talents: [talent("A7", "2.57.1.98746")] },
        { tier: 1, talents: [talent("A1", "2.57.1.98700")] },
      ]),
    ],
    (f) => f.hero.key.toLowerCase(),
  );

  test("groups by patch label, newest first, skips unchanged talents", () => {
    expect(out.patches.map((p) => [p.patch, p.build, p.talentCount])).toEqual([
      ["2.57.1", 98746, 2],
      ["2.57.0", 98285, 1],
    ]);
  });

  test("heroes sorted by French name, talents by tier, with their slug", () => {
    const hero = out.patches[0]!.heroes[0]!;
    expect(hero.heroSlug).toBe("abathur");
    expect(hero.talents.map((t) => t.id)).toEqual(["A1", "A7"]);
    expect(out.version).toBe("2.57.1.98785");
  });
});
