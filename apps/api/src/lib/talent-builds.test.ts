import { describe, expect, test } from "bun:test";
import type { TalentTier } from "@hots-stats/shared-types";
import { type PlayedPath, habitualPicks, rankCompleteBuilds, recommendBuild } from "./talent-builds";

const TIERS: TalentTier[] = [1, 4, 7, 10, 13, 16, 20];

/** "AAAAAAB" -> talent A at tiers 1..16, B at 20; "-" = no pick (game ended earlier). */
function game(code: string, won: boolean): PlayedPath {
  return {
    picks: [...code].flatMap((c, i) => (c === "-" ? [] : [{ tier: TIERS[i]!, talentId: `${c}${TIERS[i]}`, talentName: `${c}${TIERS[i]}` }])),
    won,
  };
}
const games = (code: string, wins: number, losses: number) => [
  ...Array.from({ length: wins }, () => game(code, true)),
  ...Array.from({ length: losses }, () => game(code, false)),
];

describe("rankCompleteBuilds", () => {
  test("ignores incomplete paths and 1-game paths", () => {
    const builds = rankCompleteBuilds([...games("AAAAAA-", 5, 0), ...games("BBBBBBB", 1, 0), ...games("AAAAAAA", 3, 1)], 10);
    expect(builds).toHaveLength(1);
    expect(builds[0]!.picks.map((p) => p.talentId)).toEqual(["A1", "A4", "A7", "A10", "A13", "A16", "A20"]);
    expect(builds[0]!.gamesPlayed).toBe(4);
    expect(builds[0]!.winrate).toBe(0.75);
  });
});

describe("recommendBuild", () => {
  test("returns null without picks", () => {
    expect(recommendBuild([], 10)).toBeNull();
  });

  test("prefers a well-sampled talent over a 2-game 100% one, tier by tier", () => {
    const paths = [
      // B at tier 1: 2 games, 2 wins. A at tier 1: 30 games, 20 wins.
      ...games("BAAAAAA", 2, 0),
      ...games("AAAAAAA", 12, 6),
      ...games("AAAAAAC", 8, 4),
    ];
    const build = recommendBuild(paths, 10)!;
    expect(build.picks[0]).toMatchObject({ tier: 1, talentId: "A1", games: 30, conditional: true });
    expect(build.picks.map((p) => p.talentId)).toEqual(["A1", "A4", "A7", "A10", "A13", "A16", "A20"]);
    // Tier 20 is measured among the games that took A at every earlier tier.
    expect(build.picks[6]).toMatchObject({ games: 18, winrate: 12 / 18 });
    expect(build.exact).toEqual({ gamesPlayed: 18, winrate: 12 / 18 });
  });

  test("conditions later tiers on earlier choices", () => {
    // With A at tier 1, C wins at tier 4; overall, B is the better tier-4 talent.
    const paths = [
      ...games("AC-----", 9, 1),
      ...games("AB-----", 3, 7),
      ...games("DB-----", 30, 2),
      ...games("A------", 0, 0),
    ];
    const build = recommendBuild(paths, 5)!;
    expect(build.picks[0]!.talentId).toBe("D1");
    const onlyA = recommendBuild(paths.filter((p) => p.picks[0]?.talentId === "A1"), 5)!;
    expect(onlyA.picks[1]).toMatchObject({ talentId: "C4", games: 10 });
  });

  test("falls back to the whole population when the narrowed one never reaches a tier", () => {
    const paths = [...games("AAAAAA-", 10, 2), ...games("BBBBBBB", 3, 3)];
    const build = recommendBuild(paths, 5)!;
    expect(build.picks[6]).toMatchObject({ tier: 20, talentId: "B20", conditional: false, games: 6 });
    expect(build.exact).toBeNull();
  });

  test("stops narrowing once too few games remain, judging later tiers on every game", () => {
    const paths = [...games("AAAAAAA", 7, 3), ...games("BBBBBBB", 5, 5), ...games("BBBBBBA", 1, 0)];
    const build = recommendBuild(paths, 12)!;
    // Tier 1 on all 21 games -> A (10 games). Only 10 games left: below 12, so tier 4 on is judged on every game.
    expect(build.picks[0]).toMatchObject({ talentId: "A1", conditional: true, games: 10 });
    expect(build.picks[1]).toMatchObject({ conditional: false });
    expect(build.picks[6]).toMatchObject({ talentId: "A20", games: 11, conditional: false });
  });
});

describe("habitualPicks", () => {
  test("most-picked talent per tier with its share and winrate", () => {
    const habits = habitualPicks([...games("AAAAAA-", 6, 2), ...games("BBBBBBB", 1, 1)]);
    expect(habits[0]).toEqual({ tier: 1, talentId: "A1", talentName: "A1", games: 8, share: 0.8, winrate: 0.75 });
    expect(habits[6]).toMatchObject({ tier: 20, talentId: "B20", games: 2, share: 1 });
    expect(habitualPicks([])).toEqual([]);
  });
});
