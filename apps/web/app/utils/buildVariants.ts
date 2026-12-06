/**
 * "Carte des builds": the best-ranked build, then every other build expressed
 * as its differences from it, tier by tier. A variant that only swaps the
 * level-20 talent reads as one changed cell instead of a whole new path.
 */
export interface BuildPick {
  tier: number;
  talentId: string;
  talentName: string;
}

export interface RankedBuild {
  picks: BuildPick[];
  gamesPlayed: number;
  winrate: number;
}

export type VariantCell =
  | { tier: number; kind: "same" }
  | { tier: number; kind: "changed"; pick: BuildPick }
  /** The recommended build has a talent at this tier, the variant none. */
  | { tier: number; kind: "missing" };

export interface BuildVariant<B extends RankedBuild = RankedBuild> {
  /** 1-based rank in the input order (the recommended build is #1). */
  rank: number;
  build: B;
  cells: VariantCell[];
  /** Number of tiers that differ from the recommended build. */
  changes: number;
  /** variant winrate - recommended winrate, as a fraction (0.03 = +3 points). */
  winrateDelta: number;
}

export interface BuildVariantsView<B extends RankedBuild = RankedBuild> {
  /** Every tier any build picks at, ascending. */
  tiers: number[];
  best: B;
  /** The recommended build's picks, one per tier of `tiers` (null when it has none there). */
  bestPicks: (BuildPick | null)[];
  variants: BuildVariant<B>[];
}

function pickByTier(build: RankedBuild): Map<number, BuildPick> {
  return new Map(build.picks.map((pick) => [pick.tier, pick]));
}

/** `builds` must already be ranked (the API sorts them by Wilson lower bound); null when empty. */
export function buildVariants<B extends RankedBuild>(builds: readonly B[]): BuildVariantsView<B> | null {
  const best = builds[0];
  if (!best) return null;

  const tiers = [...new Set(builds.flatMap((build) => build.picks.map((pick) => pick.tier)))].sort((a, b) => a - b);
  const bestByTier = pickByTier(best);

  const variants = builds.slice(1).map((build, index): BuildVariant<B> => {
    const byTier = pickByTier(build);
    const cells = tiers.map((tier): VariantCell => {
      const pick = byTier.get(tier);
      const bestPick = bestByTier.get(tier);
      if (!pick) return bestPick ? { tier, kind: "missing" } : { tier, kind: "same" };
      if (bestPick?.talentId === pick.talentId) return { tier, kind: "same" };
      return { tier, kind: "changed", pick };
    });
    return {
      rank: index + 2,
      build,
      cells,
      changes: cells.filter((cell) => cell.kind !== "same").length,
      winrateDelta: build.winrate - best.winrate,
    };
  });

  return { tiers, best, bestPicks: tiers.map((tier) => bestByTier.get(tier) ?? null), variants };
}

/** "+3 pts" / "−4 pts" / "= 0 pt", rounded to the point. */
export function formatWinrateDelta(delta: number): string {
  const points = Math.round(delta * 100);
  if (points === 0) return "= 0 pt";
  return `${points > 0 ? "+" : "−"}${Math.abs(points)} pt${Math.abs(points) > 1 ? "s" : ""}`;
}
