import { describe, expect, test } from "vitest";
import { buildVariants, formatWinrateDelta, type BuildPick, type RankedBuild } from "./buildVariants";

const TIERS = [1, 4, 7, 10, 13, 16, 20];

function picks(ids: (string | null)[]): BuildPick[] {
  return ids.flatMap((id, i) => (id ? [{ tier: TIERS[i]!, talentId: id, talentName: id }] : []));
}
function build(ids: (string | null)[], winrate: number, gamesPlayed = 10): RankedBuild {
  return { picks: picks(ids), gamesPlayed, winrate };
}

const REFERENCE = picks(["A1", "A4", "A7", "A10", "A13", "A16", "A20"]);

describe("buildVariants", () => {
  test("expresses each build as its differences from the reference, delta vs the baseline", () => {
    const swap20 = build(["A1", "A4", "A7", "A10", "A13", "A16", "B20"], 0.61, 22);
    const swap1and13 = build(["B1", "A4", "A7", "A10", "B13", "A16", "A20"], 0.54, 15);
    const view = buildVariants(REFERENCE, [swap20, swap1and13], 0.55);

    expect(view.tiers).toEqual(TIERS);
    expect(view.referencePicks.map((p) => p?.talentId)).toEqual(["A1", "A4", "A7", "A10", "A13", "A16", "A20"]);

    const [first, second] = view.variants;
    expect(first!.rank).toBe(1);
    expect(first!.changes).toBe(1);
    expect(first!.cells.map((c) => c.kind)).toEqual(["same", "same", "same", "same", "same", "same", "changed"]);
    expect(first!.cells[6]).toMatchObject({ kind: "changed", pick: { talentId: "B20" } });
    expect(first!.winrateDelta).toBeCloseTo(0.06);

    expect(second!.rank).toBe(2);
    expect(second!.cells.filter((c) => c.kind === "changed").map((c) => c.tier)).toEqual([1, 13]);
    expect(second!.winrateDelta).toBeCloseTo(-0.01);
  });

  test("leaves out a build identical to the reference, keeping leaderboard ranks", () => {
    const same = build(["A1", "A4", "A7", "A10", "A13", "A16", "A20"], 0.6);
    const other = build(["A1", "A4", "A7", "A10", "A13", "A16", "B20"], 0.5);
    const view = buildVariants(REFERENCE, [same, other], 0.5);
    expect(view.variants.map((v) => v.rank)).toEqual([2]);
  });

  test("flags a tier the variant skips, and keeps tiers only a variant reaches", () => {
    const shortReference = picks(["A1", "A4", "A7", "A10", "A13", "A16", null]);
    const shorter = build(["A1", "A4", "A7", "A10", "A13", null, null], 0.5);
    const longer = build(["A1", "A4", "A7", "A10", "A13", "A16", "B20"], 0.5);
    const view = buildVariants(shortReference, [shorter, longer], 0.5);

    expect(view.referencePicks[6]).toBeNull();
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
