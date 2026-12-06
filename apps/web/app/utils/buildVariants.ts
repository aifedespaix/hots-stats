/**
 * "Carte des builds": the recommended build, then every ranked build
 * expressed as its differences from it, tier by tier. A build that only swaps
 * the level-20 talent reads as one changed cell instead of a whole new path.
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
  /** 1-based rank in the leaderboard order. */
  rank: number;
  build: B;
  cells: VariantCell[];
  /** Number of tiers that differ from the recommended build. */
  changes: number;
  /** build winrate - baseline (the hero's winrate with the same filters), as a fraction (0.03 = +3 points). */
  winrateDelta: number;
}

export interface BuildVariantsView<B extends RankedBuild = RankedBuild> {
  /** Every tier the recommended build or any variant picks at, ascending. */
  tiers: number[];
  /** The recommended build's picks, one per tier of `tiers` (null when it has none there). */
  referencePicks: (BuildPick | null)[];
  variants: BuildVariant<B>[];
}

function pickByTier(picks: readonly BuildPick[]): Map<number, BuildPick> {
  return new Map(picks.map((pick) => [pick.tier, pick]));
}

/**
 * `builds` must already be ranked (the API sorts them by Wilson lower bound).
 * A build identical to the reference is left out: it *is* the recommended
 * build, whose own numbers are shown with it.
 */
export function buildVariants<B extends RankedBuild>(
  reference: readonly BuildPick[],
  builds: readonly B[],
  baseline: number,
): BuildVariantsView<B> {
  const tiers = [...new Set([...reference, ...builds.flatMap((build) => build.picks)].map((pick) => pick.tier))].sort((a, b) => a - b);
  const referenceByTier = pickByTier(reference);

  const variants = builds
    .map((build, index): BuildVariant<B> => {
      const byTier = pickByTier(build.picks);
      const cells = tiers.map((tier): VariantCell => {
        const pick = byTier.get(tier);
        const referencePick = referenceByTier.get(tier);
        if (!pick) return referencePick ? { tier, kind: "missing" } : { tier, kind: "same" };
        if (referencePick?.talentId === pick.talentId) return { tier, kind: "same" };
        return { tier, kind: "changed", pick };
      });
      return {
        rank: index + 1,
        build,
        cells,
        changes: cells.filter((cell) => cell.kind !== "same").length,
        winrateDelta: build.winrate - baseline,
      };
    })
    .filter((variant) => variant.changes > 0);

  return { tiers, referencePicks: tiers.map((tier) => referenceByTier.get(tier) ?? null), variants };
}

/** "+3 pts" / "−4 pts" / "= 0 pt", rounded to the point. */
export function formatWinrateDelta(delta: number): string {
  const points = Math.round(delta * 100);
  if (points === 0) return "= 0 pt";
  return `${points > 0 ? "+" : "−"}${Math.abs(points)} pt${Math.abs(points) > 1 ? "s" : ""}`;
}
