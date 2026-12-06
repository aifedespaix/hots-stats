import { db, matchPlayers, matches, talentPicks } from "@hots-stats/db";
import {
  TALENT_TIERS,
  type GameMode,
  type TalentAnalyzerPin,
  type TalentAnalyzerResponse,
  type TalentAnalyzerTier,
  type TalentTier,
} from "@hots-stats/shared-types";
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Scope, scopeConditions } from "../lib/account-selection";
import { type PlayedPath, habitualPicks, rankCompleteBuilds, recommendBuild } from "../lib/talent-builds";
import { wilsonLowerBound } from "../lib/wilson";

export interface TalentAnalyzerParams {
  heroId: string;
  mapId?: string;
  /** Personal (BattleTag set) or global -- see lib/account-selection.ts. */
  scope: Scope;
  /** The player's own accounts (the active account selection), for `yourPicks` whatever `scope` is. */
  personalScope: Scope;
  mode?: GameMode[];
  pins: TalentAnalyzerPin[];
  minGames: number;
  /** Only games of this HotS build or later (last segment of `matches.game_version`); games without a version are then left out. */
  minBuild?: number;
}

/**
 * The `matchPlayers.id`s matching the hero/map/scope filters *and* every
 * currently pinned talent -- the population every tier's stats (and the
 * build leaderboard) are computed against. Each pin joins a differently
 * aliased copy of `talent_picks`, so pinning tier 1 and tier 4 requires both
 * a tier-1 row and a tier-4 row to exist for the same match player, not
 * just any two talent_picks rows.
 */
interface PopulationRow {
  id: string;
  playedAt: Date;
  gameVersion: string | null;
}

async function getPopulation(
  params: TalentAnalyzerParams,
  overrides: { scope?: Scope; mapId?: string | undefined; pins?: TalentAnalyzerPin[] } = {},
): Promise<PopulationRow[]> {
  const scope = overrides.scope ?? params.scope;
  const mapId = "mapId" in overrides ? overrides.mapId : params.mapId;
  const pins = overrides.pins ?? params.pins;
  const conditions = scopeConditions([eq(matchPlayers.heroId, params.heroId)], scope, matchPlayers.battletag);
  if (mapId) conditions.push(eq(matches.mapId, mapId));
  if (params.mode && params.mode.length > 0) conditions.push(inArray(matches.gameMode, params.mode));
  if (params.minBuild !== undefined) {
    conditions.push(sql`nullif(split_part(${matches.gameVersion}, '.', 4), '')::int >= ${params.minBuild}`);
  }

  let query = db
    .select({ id: matchPlayers.id, playedAt: matches.playedAt, gameVersion: matches.gameVersion })
    .from(matchPlayers)
    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
    .$dynamic();

  for (const pin of pins) {
    const pinnedPick = alias(talentPicks, `pin_tier_${pin.tier}`);
    query = query.innerJoin(
      pinnedPick,
      and(eq(pinnedPick.matchPlayerId, matchPlayers.id), eq(pinnedPick.tier, pin.tier), eq(pinnedPick.talentId, pin.talentId)),
    );
  }

  return query.where(and(...conditions));
}

async function getTiers(matchPlayerIds: string[], minGames: number): Promise<TalentAnalyzerTier[]> {
  if (matchPlayerIds.length === 0) {
    return TALENT_TIERS.map((tier) => ({ tier, options: [] }));
  }

  const rows = await db
    .select({
      tier: talentPicks.tier,
      talentId: talentPicks.talentId,
      talentName: talentPicks.talentName,
      picks: sql<number>`count(*)::int`,
      wins: sql<number>`count(*) filter (where ${matchPlayers.winner})::int`,
    })
    .from(talentPicks)
    .innerJoin(matchPlayers, eq(matchPlayers.id, talentPicks.matchPlayerId))
    .where(inArray(talentPicks.matchPlayerId, matchPlayerIds))
    .groupBy(talentPicks.tier, talentPicks.talentId, talentPicks.talentName);

  const tierTotals = new Map<number, number>();
  for (const row of rows) {
    tierTotals.set(row.tier, (tierTotals.get(row.tier) ?? 0) + row.picks);
  }

  const byTier = new Map<number, TalentAnalyzerTier["options"]>();
  for (const row of rows) {
    const tierTotal = tierTotals.get(row.tier) ?? 0;
    const list = byTier.get(row.tier) ?? [];
    list.push({
      talentId: row.talentId,
      talentName: row.talentName,
      picks: row.picks,
      pickRate: tierTotal > 0 ? row.picks / tierTotal : 0,
      winrate: row.picks > 0 ? row.wins / row.picks : 0,
      wilsonLowerBound: wilsonLowerBound(row.wins, row.picks),
      reliable: row.picks >= minGames,
    });
    byTier.set(row.tier, list);
  }

  return TALENT_TIERS.map((tier) => ({
    tier,
    options: (byTier.get(tier) ?? []).sort((a, b) => b.wilsonLowerBound - a.wilsonLowerBound),
  }));
}

/** Every game of the population as a talent path + result, for the build rankings (lib/talent-builds.ts). */
async function getPlayedPaths(matchPlayerIds: string[]): Promise<PlayedPath[]> {
  if (matchPlayerIds.length === 0) return [];

  const [picks, winners] = await Promise.all([
    db
      .select({
        matchPlayerId: talentPicks.matchPlayerId,
        tier: talentPicks.tier,
        talentId: talentPicks.talentId,
        talentName: talentPicks.talentName,
      })
      .from(talentPicks)
      .where(inArray(talentPicks.matchPlayerId, matchPlayerIds)),
    db
      .select({ id: matchPlayers.id, winner: matchPlayers.winner })
      .from(matchPlayers)
      .where(inArray(matchPlayers.id, matchPlayerIds)),
  ]);

  const picksByMatchPlayer = new Map<string, PlayedPath["picks"]>();
  for (const pick of picks) {
    const list = picksByMatchPlayer.get(pick.matchPlayerId) ?? [];
    list.push({ tier: pick.tier as TalentTier, talentId: pick.talentId, talentName: pick.talentName });
    picksByMatchPlayer.set(pick.matchPlayerId, list);
  }

  return winners.map((row) => ({ picks: picksByMatchPlayer.get(row.id) ?? [], won: row.winner }));
}

function newestGame(rows: readonly PopulationRow[]): PopulationRow | null {
  return rows.reduce<PopulationRow | null>((newest, row) => (!newest || row.playedAt > newest.playedAt ? row : newest), null);
}

/** Hero + map: each option's winrate on every map (same pins and filters), attached as `winrateAllMaps`. */
async function attachAllMapsWinrates(params: TalentAnalyzerParams, tiers: TalentAnalyzerTier[]): Promise<TalentAnalyzerTier[]> {
  const allMaps = await getPopulation(params, { mapId: undefined });
  const allMapsTiers = await getTiers(
    allMaps.map((row) => row.id),
    params.minGames,
  );
  const byKey = new Map(allMapsTiers.flatMap((tier) => tier.options.map((option) => [`${tier.tier}:${option.talentId}`, option] as const)));
  return tiers.map((tier) => ({
    ...tier,
    options: tier.options.map((option) => {
      const everywhere = byKey.get(`${tier.tier}:${option.talentId}`);
      return everywhere ? { ...option, winrateAllMaps: everywhere.winrate, picksAllMaps: everywhere.picks } : option;
    }),
  }));
}

export async function getTalentAnalysis(params: TalentAnalyzerParams): Promise<TalentAnalyzerResponse> {
  const population = await getPopulation(params);
  const matchPlayerIds = population.map((row) => row.id);
  const [baseTiers, paths, yourPaths] = await Promise.all([
    getTiers(matchPlayerIds, params.minGames),
    getPlayedPaths(matchPlayerIds),
    // The player's own games: same hero/map/mode/version, no pins.
    getPopulation(params, { scope: params.personalScope, pins: [] }).then((rows) => getPlayedPaths(rows.map((row) => row.id))),
  ]);
  const tiers = params.mapId ? await attachAllMapsWinrates(params, baseTiers) : baseTiers;
  const wins = paths.filter((path) => path.won).length;
  const newest = newestGame(population);

  return {
    gamesPlayed: matchPlayerIds.length,
    winrate: paths.length > 0 ? wins / paths.length : 0,
    tiers,
    recommendedBuild: recommendBuild(paths, params.minGames),
    topBuilds: rankCompleteBuilds(paths, params.minGames),
    yourPicks: yourPaths.length > 0 ? habitualPicks(yourPaths) : null,
    lastPlayedAt: newest ? newest.playedAt.toISOString() : null,
    latestGameVersion: newest?.gameVersion ?? null,
  };
}
