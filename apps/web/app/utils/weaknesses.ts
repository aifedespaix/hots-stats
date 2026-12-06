import { type Tr, identityTr } from "~/utils/uiEn";
import type {
  MapWeaknessStats,
  MatchupWeaknessStats,
  OverperformingTalentStats,
  UnderperformingTalentStats,
} from "@hots-stats/shared-types";
import { DRAFT_MIN_RANKED_GAMES_FOR_RANKING } from "@hots-stats/shared-types";
import { formatPercent } from "../composables/useFormat";

export interface WeaknessLeak {
  key: string;
  label: string;
  detail: string;
  /** Higher = more notable within this list (worse for a leak, better for a strength) -- only meaningful for ranking, not as an absolute score. */
  severity: number;
}

export interface WeaknessTrend {
  recentWinrate: number;
  recentGames: number;
  allTimeWinrate: number;
}

/**
 * Picks the single worst map, worst matchup, worst talent habit (and,
 * optionally, a cooling-off recent-form trend) into one ranked list --
 * shared by the Dashboard teaser (map/matchup/talent only) and the full
 * Diagnostic page (adds `trend`), so both agree on what counts as "your
 * biggest leak right now" instead of two separate ad hoc rankings.
 *
 * Maps/matchups apply the same minimum-games floor and "actually losing"
 * (< 50%) bar the rest of the app uses before a stat is trusted; talents
 * need no extra filtering here since the API only ever returns talents that
 * already cleared its own habit/underperformance thresholds.
 */
export function getTopWeaknesses(
  data: { maps: MapWeaknessStats[]; matchups: MatchupWeaknessStats[]; talents: UnderperformingTalentStats[] },
  options: { limit?: number; trend?: WeaknessTrend; tr?: Tr } = {},
): WeaknessLeak[] {
  const { limit = 3, trend, tr = identityTr } = options;
  const leaks: WeaknessLeak[] = [];

  for (const map of data.maps) {
    if (map.gamesPlayed < DRAFT_MIN_RANKED_GAMES_FOR_RANKING || map.winrate >= 0.5) continue;
    leaks.push({
      key: `map:${map.mapId}`,
      label: map.mapName,
      detail: tr("{rate} de victoires sur {n} parties classées", { rate: formatPercent(map.winrate), n: map.gamesPlayed }),
      severity: 0.5 - map.winrate,
    });
  }

  for (const matchup of data.matchups) {
    if (matchup.gamesPlayed < DRAFT_MIN_RANKED_GAMES_FOR_RANKING || matchup.winrate >= 0.5) continue;
    leaks.push({
      key: `matchup:${matchup.heroId}`,
      label: tr("Face à {hero}", { hero: matchup.heroName }),
      detail: tr("{rate} de victoires sur {n} parties classées", { rate: formatPercent(matchup.winrate), n: matchup.gamesPlayed }),
      severity: 0.5 - matchup.winrate,
    });
  }

  for (const talent of data.talents) {
    leaks.push({
      key: `talent:${talent.heroId}:${talent.tier}:${talent.talentId}`,
      label: tr("{hero} - palier {tier}", { hero: talent.heroName, tier: talent.tier }),
      detail: tr("Ton choix habituel ({pick} des picks) gagne {won}, contre {avg} en moyenne sur ce héros", { pick: formatPercent(talent.pickRate), won: formatPercent(talent.talentWinrate), avg: formatPercent(talent.heroWinrate) }),
      severity: talent.heroWinrate - talent.talentWinrate,
    });
  }

  if (trend && trend.recentGames >= DRAFT_MIN_RANKED_GAMES_FOR_RANKING) {
    const delta = trend.allTimeWinrate - trend.recentWinrate;
    if (delta >= 0.1) {
      leaks.push({
        key: "trend",
        label: tr("Forme récente en baisse"),
        detail: tr("{recent} sur tes {n} dernières parties classées, contre {all} habituellement", { recent: formatPercent(trend.recentWinrate), n: trend.recentGames, all: formatPercent(trend.allTimeWinrate) }),
        severity: delta,
      });
    }
  }

  return leaks.sort((a, b) => b.severity - a.severity).slice(0, limit);
}

/**
 * Mirror of `getTopWeaknesses`: the single best map, best matchup, best
 * talent habit (and, optionally, a warming-up recent-form trend) into one
 * ranked list -- the "keep doing this" counterpart shown next to the leaks
 * list on the Diagnostic page.
 */
export function getTopStrengths(
  data: { maps: MapWeaknessStats[]; matchups: MatchupWeaknessStats[]; talentStrengths: OverperformingTalentStats[] },
  options: { limit?: number; trend?: WeaknessTrend; tr?: Tr } = {},
): WeaknessLeak[] {
  const { limit = 3, trend, tr = identityTr } = options;
  const strengths: WeaknessLeak[] = [];

  for (const map of data.maps) {
    if (map.gamesPlayed < DRAFT_MIN_RANKED_GAMES_FOR_RANKING || map.winrate <= 0.5) continue;
    strengths.push({
      key: `map:${map.mapId}`,
      label: map.mapName,
      detail: tr("{rate} de victoires sur {n} parties classées", { rate: formatPercent(map.winrate), n: map.gamesPlayed }),
      severity: map.winrate - 0.5,
    });
  }

  for (const matchup of data.matchups) {
    if (matchup.gamesPlayed < DRAFT_MIN_RANKED_GAMES_FOR_RANKING || matchup.winrate <= 0.5) continue;
    strengths.push({
      key: `matchup:${matchup.heroId}`,
      label: tr("Face à {hero}", { hero: matchup.heroName }),
      detail: tr("{rate} de victoires sur {n} parties classées", { rate: formatPercent(matchup.winrate), n: matchup.gamesPlayed }),
      severity: matchup.winrate - 0.5,
    });
  }

  for (const talent of data.talentStrengths) {
    strengths.push({
      key: `talent:${talent.heroId}:${talent.tier}:${talent.talentId}`,
      label: tr("{hero} - palier {tier}", { hero: talent.heroName, tier: talent.tier }),
      detail: tr("Ton choix habituel ({pick} des picks) gagne {won}, contre {avg} en moyenne sur ce héros", { pick: formatPercent(talent.pickRate), won: formatPercent(talent.talentWinrate), avg: formatPercent(talent.heroWinrate) }),
      severity: talent.talentWinrate - talent.heroWinrate,
    });
  }

  if (trend && trend.recentGames >= DRAFT_MIN_RANKED_GAMES_FOR_RANKING) {
    const delta = trend.recentWinrate - trend.allTimeWinrate;
    if (delta >= 0.1) {
      strengths.push({
        key: "trend",
        label: tr("Forme récente en hausse"),
        detail: tr("{recent} sur tes {n} dernières parties classées, contre {all} habituellement", { recent: formatPercent(trend.recentWinrate), n: trend.recentGames, all: formatPercent(trend.allTimeWinrate) }),
        severity: delta,
      });
    }
  }

  return strengths.sort((a, b) => b.severity - a.severity).slice(0, limit);
}
