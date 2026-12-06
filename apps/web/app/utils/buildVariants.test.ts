import { describe, expect, test } from "vitest";
import { buildVariants, formatWinrateDelta, type RankedBuild } from "./buildVariants";

function build(ids: (string | null)[], winrate: number, gamesPlayed = 10): RankedBuild {
  const tiers = [1, 4, 7, 10, 13, 16, 20];
  return {
    picks: ids.flatMap((id, i) => (id ? [{ tier: tiers[i]!, talentId: id, talentName: id }] : [])),
    gamesPlayed,
    winrate,
  };
}

describe("buildVariants", () => {
  test("returns null without builds", () => {
    expect(buildVariants([])).toBeNull();
  });

  test("expresses each variant as its differences from the best build", () => {
    const best = build(["A1", "A4", "A7", "A10", "A13", "A16", "A20"], 0.58, 33);
    const swap20 = build(["A1", "A4", "A7", "A10", "A13", "A16", "B20"], 0.61, 22);
    const swap1and13 = build(["B1", "A4", "A7", "A10", "B13", "A16", "A20"], 0.54, 15);
    const view = buildVariants([best, swap20, swap1and13])!;

    expect(view.tiers).toEqual([1, 4, 7, 10, 13, 16, 20]);
    expect(view.best).toBe(best);
    expect(view.bestPicks.map((p) => p?.talentId)).toEqual(["A1", "A4", "A7", "A10", "A13", "A16", "A20"]);

    const [first, second] = view.variants;
    expect(first!.rank).toBe(2);
    expect(first!.changes).toBe(1);
    expect(first!.cells.map((c) => c.kind)).toEqual(["same", "same", "same", "same", "same", "same", "changed"]);
    expect(first!.cells[6]).toMatchObject({ kind: "changed", pick: { talentId: "B20" } });
    expect(first!.winrateDelta).toBeCloseTo(0.03);

    expect(second!.rank).toBe(3);
    expect(second!.changes).toBe(2);
    expect(second!.cells.filter((c) => c.kind === "changed").map((c) => c.tier)).toEqual([1, 13]);
    expect(second!.winrateDelta).toBeCloseTo(-0.04);
  });

  test("flags a tier the variant skips, and keeps tiers only a variant reaches", () => {
    const best = build(["A1", "A4", "A7", "A10", "A13", "A16", null], 0.5);
    const shorter = build(["A1", "A4", "A7", "A10", "A13", null, null], 0.5);
    const longer = build(["A1", "A4", "A7", "A10", "A13", "A16", "B20"], 0.5);
    const view = buildVariants([best, shorter, longer])!;

    expect(view.tiers).toEqual([1, 4, 7, 10, 13, 16, 20]);
    expect(view.bestPicks[6]).toBeNull();
    expect(view.variants[0]!.cells.slice(5).map((c) => c.kind)).toEqual(["missing", "same"]);
    expect(view.variants[1]!.cells[6]).toMatchObject({ kind: "changed", pick: { talentId: "B20" } });
  });
});

describe("formatWinrateDelta", () => {
  test("signs and rounds to the point", () => {
    expect(formatWinrateDelta(0.031)).toBe("+3 pts");
    expect(formatWinrateDelta(-0.04)).toBe("−4 pts");
    expect(formatWinrateDelta(0.01)).toBe("+1 pt");
    expect(formatWinrateDelta(0.002)).toBe("= 0 pt");
  });
});
