import {
  TALENT_TIERS,
  type TalentAnalyzerBuild,
  type TalentAnalyzerHabit,
  type TalentAnalyzerRecommendedBuild,
  type TalentAnalyzerRecommendedPick,
  type TalentTier,
} from "@hots-stats/shared-types";
import { wilsonLowerBound } from "./wilson";

/** One game of the analyzed population: its talent picks and whether it was won. */
export interface PlayedPath {
  picks: { tier: TalentTier; talentId: string; talentName: string }[];
  won: boolean;
}

/** How many builds the leaderboard returns. */
export const TOP_BUILDS_LIMIT = 10;

const pathKey = (picks: PlayedPath["picks"]) => picks.map((pick) => `${pick.tier}:${pick.talentId}`).join("|");

const sortedPicks = (path: PlayedPath) => [...path.picks].sort((a, b) => a.tier - b.tier);

/**
 * Exact talent paths ranked by Wilson lower bound. Only *complete* paths (a
 * pick at every tier) compete: a game that ended at level 16 has no level-20
 * pick, and such games are mostly stomps, so letting their 6-talent "builds"
 * rank next to complete ones mixed two different things. A path needs 2 games
 * at least (one game is noise, whatever the reliability setting).
 */
export function rankCompleteBuilds(paths: readonly PlayedPath[], minGames: number): TalentAnalyzerBuild[] {
  const builds = new Map<string, { picks: PlayedPath["picks"]; gamesPlayed: number; wins: number }>();
  for (const path of paths) {
    const picks = sortedPicks(path);
    if (picks.length !== TALENT_TIERS.length) continue;
    const key = pathKey(picks);
    const entry = builds.get(key) ?? { picks, gamesPlayed: 0, wins: 0 };
    entry.gamesPlayed += 1;
    if (path.won) entry.wins += 1;
    builds.set(key, entry);
  }

  return [...builds.values()]
    .filter((build) => build.gamesPlayed >= Math.min(minGames, 2))
    .map((build) => ({
      picks: build.picks,
      gamesPlayed: build.gamesPlayed,
      winrate: build.wins / build.gamesPlayed,
      wilsonLowerBound: wilsonLowerBound(build.wins, build.gamesPlayed),
    }))
    .sort((a, b) => b.wilsonLowerBound - a.wilsonLowerBound || b.gamesPlayed - a.gamesPlayed)
    .slice(0, TOP_BUILDS_LIMIT);
}

interface OptionTally {
  talentId: string;
  talentName: string;
  games: number;
  wins: number;
}

/** The best option at `tier` among `paths` (Wilson lower bound, options with `minGames` first); null when nobody picked at that tier. */
function bestOption(paths: readonly PlayedPath[], tier: TalentTier, minGames: number): OptionTally | null {
  const tallies = new Map<string, OptionTally>();
  for (const path of paths) {
    const pick = path.picks.find((p) => p.tier === tier);
    if (!pick) continue;
    const tally = tallies.get(pick.talentId) ?? { talentId: pick.talentId, talentName: pick.talentName, games: 0, wins: 0 };
    tally.games += 1;
    if (path.won) tally.wins += 1;
    tallies.set(pick.talentId, tally);
  }
  const options = [...tallies.values()];
  if (options.length === 0) return null;
  const reliable = options.filter((option) => option.games >= minGames);
  const pool = reliable.length > 0 ? reliable : options;
  return pool.reduce((best, option) => {
    const diff = wilsonLowerBound(option.wins, option.games) - wilsonLowerBound(best.wins, best.games);
    return diff > 0 || (diff === 0 && option.games > best.games) ? option : best;
  });
}

/**
 * The recommended build, chosen tier by tier: at each tier the best talent
 * among the games that took every earlier recommended talent -- the same
 * "what wins once I've taken these" question the player asks by pinning
 * talents. Robust where exact 7-talent paths are too sparse to rank.
 *
 * Each choice narrows the games the next tier is judged on. Once no talent of
 * a tier has `minGames` games left among them, the narrowing stops: that tier
 * and the following ones are judged on every game (`conditional: false`)
 * rather than on a handful that would make a 2-game fluke the
 * "recommendation".
 */
export function recommendBuild(paths: readonly PlayedPath[], minGames: number): TalentAnalyzerRecommendedBuild | null {
  let population: readonly PlayedPath[] | null = paths;
  const picks: TalentAnalyzerRecommendedPick[] = [];
  const hasReliableOption = (games: readonly PlayedPath[], tier: TalentTier) => {
    const counts = new Map<string, number>();
    for (const path of games) {
      const pick = path.picks.find((p) => p.tier === tier);
      if (pick) counts.set(pick.talentId, (counts.get(pick.talentId) ?? 0) + 1);
    }
    return [...counts.values()].some((count) => count >= minGames);
  };

  for (const tier of TALENT_TIERS) {
    if (population && population !== paths && !hasReliableOption(population, tier)) population = null;
    const conditional = population !== null;
    const best = bestOption(population ?? paths, tier, minGames);
    if (!best) continue;
    picks.push({
      tier,
      talentId: best.talentId,
      talentName: best.talentName,
      games: best.games,
      winrate: best.wins / best.games,
      conditional,
    });
    if (population) {
      const chosen = best.talentId;
      population = population.filter((path) => path.picks.some((p) => p.tier === tier && p.talentId === chosen));
    }
  }

  if (picks.length === 0) return null;

  const key = pathKey(picks);
  const exactGames = paths.filter((path) => pathKey(sortedPicks(path)) === key);
  const exactWins = exactGames.filter((path) => path.won).length;
  return {
    picks,
    exact: exactGames.length > 0 ? { gamesPlayed: exactGames.length, winrate: exactWins / exactGames.length } : null,
  };
}

/** The most-picked talent at each tier (ties: the better winrate), with its share of the games picking at that tier. */
export function habitualPicks(paths: readonly PlayedPath[]): TalentAnalyzerHabit[] {
  const habits: TalentAnalyzerHabit[] = [];
  for (const tier of TALENT_TIERS) {
    const tallies = new Map<string, OptionTally>();
    let total = 0;
    for (const path of paths) {
      const pick = path.picks.find((p) => p.tier === tier);
      if (!pick) continue;
      total += 1;
      const tally = tallies.get(pick.talentId) ?? { talentId: pick.talentId, talentName: pick.talentName, games: 0, wins: 0 };
      tally.games += 1;
      if (path.won) tally.wins += 1;
      tallies.set(pick.talentId, tally);
    }
    const top = [...tallies.values()].sort((a, b) => b.games - a.games || b.wins / b.games - a.wins / a.games)[0];
    if (!top) continue;
    habits.push({
      tier,
      talentId: top.talentId,
      talentName: top.talentName,
      games: top.games,
      share: top.games / total,
      winrate: top.wins / top.games,
    });
  }
  return habits;
}
