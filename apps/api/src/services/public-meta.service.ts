import { db, heroes, matchPlayers, matches, maps } from "@hots-stats/db";
import {
  DRAFT_RANKED_MODES,
  PUBLIC_META_MIN_GAMES,
  PUBLIC_META_MODES,
  type GameMode,
  type PublicHeroDetailResponse,
  type PublicHeroListResponse,
  type PublicHeroStats,
  type PublicHeroVersusResponse,
  type PublicMapDetailResponse,
  type PublicMapListResponse,
  type PublicMapStats,
  type PublicMetaMode,
  type PublicMetaOverview,
  type PublicSitemapResponse,
} from "@hots-stats/shared-types";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Scope } from "../lib/account-selection";
import { wilsonLowerBound } from "../lib/wilson";
import { getHeroMatchupTable, selectBestWorstMatchups } from "./hero-matchups.service";
import { getMapHub, getMapMetaHeroes } from "./maps.service";
import { type HeroStatsRow, getHeroSummaries, getHeroSummary, getTalentTierStats } from "./talents.service";

/**
 * Community-wide aggregates for the public (unauthenticated, indexable) pages.
 * Built on the same global-scope queries the dashboard's "Communauté" toggle
 * uses, but every shape returned here is stripped to aggregates: no BattleTag,
 * user id or match id ever leaves this module (see shared-types'
 * public-meta.ts). Callers cache the results (routes/public.ts).
 */

const GLOBAL: Scope = { mode: "global" };

function modesOf(mode: PublicMetaMode): GameMode[] {
  return [...PUBLIC_META_MODES[mode]];
}

function toPublicHero(row: HeroStatsRow, totalMatches: number): PublicHeroStats {
  return {
    heroId: row.heroId,
    heroName: row.heroName,
    heroRole: row.heroRole,
    gamesPlayed: row.gamesPlayed,
    wins: row.wins,
    winrate: row.winrate,
    pickRate: totalMatches > 0 ? row.gamesPlayed / totalMatches : 0,
    avgKills: row.avgKills,
    avgDeaths: row.avgDeaths,
    avgAssists: row.avgAssists,
    avgKillParticipation: row.avgKillParticipation,
  };
}

function emptyHero(hero: { id: string; name: string; role: string | null }): PublicHeroStats {
  return {
    heroId: hero.id,
    heroName: hero.name,
    heroRole: hero.role,
    gamesPlayed: 0,
    wins: 0,
    winrate: 0,
    pickRate: 0,
    avgKills: 0,
    avgDeaths: 0,
    avgAssists: 0,
    avgKillParticipation: 0,
  };
}

async function matchTotals(modes: GameMode[]) {
  const [row] = await db
    .select({
      totalMatches: sql<number>`count(*)::int`,
      avgDurationSeconds: sql<number>`coalesce(avg(${matches.durationSeconds}), 0)::float`,
      lastMatchAt: sql<Date | null>`max(${matches.playedAt})`,
    })
    .from(matches)
    .where(inArray(matches.gameMode, modes));
  return {
    totalMatches: row?.totalMatches ?? 0,
    avgDurationSeconds: row?.avgDurationSeconds ?? 0,
    lastMatchAt: row?.lastMatchAt ? new Date(row.lastMatchAt).toISOString() : null,
  };
}

/** Every hero the app knows (seeded list + any auto-created one), merged with
 * its stats in `modes` -- unplayed heroes stay listed at 0 games, so every
 * hero gets a public page and a sitemap entry. */
async function allHeroesWithStats(modes: GameMode[], totalMatches: number): Promise<PublicHeroStats[]> {
  const [known, rows] = await Promise.all([
    db.select({ id: heroes.id, name: heroes.name, role: heroes.role }).from(heroes),
    getHeroSummaries(GLOBAL, modes),
  ]);
  const byId = new Map(rows.map((row) => [row.heroId, toPublicHero(row, totalMatches)]));
  return known
    .map((hero) => byId.get(hero.id) ?? emptyHero(hero))
    .sort((a, b) => a.heroName.localeCompare(b.heroName));
}

export async function getPublicOverview(mode: PublicMetaMode): Promise<PublicMetaOverview> {
  const modes = modesOf(mode);
  const totals = await matchTotals(modes);
  const [heroList, players, modeRows, [latest]] = await Promise.all([
    allHeroesWithStats(modes, totals.totalMatches),
    db
      .select({ count: sql<number>`count(distinct ${matchPlayers.battletag})::int` })
      .from(matchPlayers)
      .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
      .where(inArray(matches.gameMode, modes)),
    db
      .select({ mode: matches.gameMode, matches: sql<number>`count(*)::int` })
      .from(matches)
      .groupBy(matches.gameMode),
    db
      .select({ gameVersion: matches.gameVersion })
      .from(matches)
      .where(sql`${matches.gameVersion} is not null`)
      .orderBy(desc(matches.playedAt))
      .limit(1),
  ]);

  const played = heroList.filter((hero) => hero.gamesPlayed > 0);
  return {
    mode,
    totalMatches: totals.totalMatches,
    totalPlayers: players[0]?.count ?? 0,
    heroesPlayed: played.length,
    avgDurationSeconds: totals.avgDurationSeconds,
    lastMatchAt: totals.lastMatchAt,
    latestGameVersion: latest?.gameVersion ?? null,
    modes: modeRows.sort((a, b) => b.matches - a.matches),
    mostPlayed: [...played].sort((a, b) => b.gamesPlayed - a.gamesPlayed).slice(0, 5),
    bestWinrates: rankByWinrate(played).slice(0, 5),
  };
}

/** Heroes with a real sample, best confident winrate first. */
export function rankByWinrate(list: PublicHeroStats[]): PublicHeroStats[] {
  return list
    .filter((hero) => hero.gamesPlayed >= PUBLIC_META_MIN_GAMES)
    .sort((a, b) => wilsonLowerBound(b.wins, b.gamesPlayed) - wilsonLowerBound(a.wins, a.gamesPlayed));
}

export async function getPublicHeroes(mode: PublicMetaMode): Promise<PublicHeroListResponse> {
  const modes = modesOf(mode);
  const { totalMatches } = await matchTotals(modes);
  return { mode, totalMatches, heroes: await allHeroesWithStats(modes, totalMatches) };
}

export async function getPublicHero(mode: PublicMetaMode, heroId: string): Promise<PublicHeroDetailResponse | null> {
  const hero = await heroRow(heroId);
  if (!hero) return null;

  const modes = modesOf(mode);
  const [{ totalMatches }, summary, talents, mapRows, table] = await Promise.all([
    matchTotals(modes),
    getHeroSummary(GLOBAL, heroId, modes),
    getTalentTierStats(GLOBAL, heroId, modes),
    getMapHub(GLOBAL, modes, heroId),
    getHeroMatchupTable(GLOBAL, heroId, modes),
  ]);

  return {
    mode,
    hero: summary ? toPublicHero(summary, totalMatches) : emptyHero(hero),
    talents,
    matchups: {
      baselineWinrate: table.baselineWinrate,
      baselineGamesPlayed: table.baselineGamesPlayed,
      ...selectBestWorstMatchups(table.entries),
    },
    // `recentForm` is a per-user notion: dropped, along with unplayed maps.
    maps: mapRows
      .filter((row) => row.gamesPlayed > 0)
      .map(({ mapId, mapName, gamesPlayed, wins, winrate }) => ({ mapId, mapName, gamesPlayed, wins, winrate }))
      .sort((a, b) => b.gamesPlayed - a.gamesPlayed),
    opponents: table.entries
      .filter((entry) => entry.gamesPlayed >= PUBLIC_META_MIN_GAMES)
      .sort((a, b) => b.deltaWinrate - a.deltaWinrate),
  };
}

async function heroRow(heroId: string) {
  const [hero] = await db
    .select({ id: heroes.id, name: heroes.name, role: heroes.role })
    .from(heroes)
    .where(eq(heroes.id, heroId))
    .limit(1);
  return hero ?? null;
}

/** One hero against one enemy hero ("Alarak contre Anduin"). Null when either hero is unknown. */
export async function getPublicHeroVersus(
  mode: PublicMetaMode,
  heroId: string,
  opponentId: string,
): Promise<PublicHeroVersusResponse | null> {
  if (heroId === opponentId) return null;
  const [hero, opponent] = await Promise.all([heroRow(heroId), heroRow(opponentId)]);
  if (!hero || !opponent) return null;

  const modes = modesOf(mode);
  const [{ totalMatches }, heroSummary, opponentSummary, table] = await Promise.all([
    matchTotals(modes),
    getHeroSummary(GLOBAL, heroId, modes),
    getHeroSummary(GLOBAL, opponentId, modes),
    getHeroMatchupTable(GLOBAL, heroId, modes),
  ]);
  return {
    mode,
    hero: heroSummary ? toPublicHero(heroSummary, totalMatches) : emptyHero(hero),
    opponent: opponentSummary ? toPublicHero(opponentSummary, totalMatches) : emptyHero(opponent),
    matchup: table.entries.find((entry) => entry.heroId === opponentId) ?? null,
    baselineWinrate: table.baselineWinrate,
  };
}

/** Hero pairs that met often enough for an indexable "X contre Y" page. */
async function frequentMatchups(): Promise<{ heroId: string; opponentId: string }[]> {
  const a = alias(matchPlayers, "a");
  const b = alias(matchPlayers, "b");
  return db
    .select({ heroId: a.heroId, opponentId: b.heroId })
    .from(a)
    .innerJoin(b, and(eq(b.matchId, a.matchId), ne(b.team, a.team)))
    .innerJoin(matches, eq(matches.id, a.matchId))
    .where(and(inArray(matches.gameMode, modesOf("all")), ne(a.heroId, b.heroId)))
    .groupBy(a.heroId, b.heroId)
    .having(sql`count(*) >= ${PUBLIC_META_MIN_GAMES}`)
    .orderBy(a.heroId, b.heroId)
    // A sitemap file holds 50,000 URLs; this keeps the whole sitemap well under it.
    .limit(20_000);
}

async function mapStats(modes: GameMode[], mapId?: string): Promise<PublicMapStats[]> {
  const conditions = [inArray(matches.gameMode, modes)];
  if (mapId) conditions.push(eq(matches.mapId, mapId));
  const scoped = db.$with("public_map_stats").as(
    db
      .select({
        mapId: matches.mapId,
        totalMatches: sql<number>`count(*)::int`.as("total_matches"),
        avgDurationSeconds: sql<number>`avg(${matches.durationSeconds})::float`.as("avg_duration_seconds"),
      })
      .from(matches)
      .where(and(...conditions))
      .groupBy(matches.mapId),
  );
  const rows = await db
    .with(scoped)
    .select({
      mapId: maps.id,
      mapName: maps.name,
      totalMatches: sql<number>`coalesce(${scoped.totalMatches}, 0)::int`,
      avgDurationSeconds: sql<number>`coalesce(${scoped.avgDurationSeconds}, 0)::float`,
    })
    .from(maps)
    .leftJoin(scoped, eq(scoped.mapId, maps.id))
    .where(mapId ? eq(maps.id, mapId) : undefined);
  return rows.sort((a, b) => a.mapName.localeCompare(b.mapName));
}

export async function getPublicMaps(mode: PublicMetaMode): Promise<PublicMapListResponse> {
  return { mode, maps: await mapStats(modesOf(mode)) };
}

export async function getPublicMap(mapId: string): Promise<PublicMapDetailResponse | null> {
  const [[map], [ranked], metaHeroes] = await Promise.all([
    mapStats(modesOf("all"), mapId),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(matches)
      .where(and(eq(matches.mapId, mapId), inArray(matches.gameMode, [...DRAFT_RANKED_MODES]))),
    getMapMetaHeroes(mapId),
  ]);
  if (!map) return null;
  const rankedMatches = ranked?.count ?? 0;
  return {
    map,
    rankedMatches,
    // getMapMetaHeroes' pickRate is a share of hero-picks (10 per game);
    // public pages say "picked in X% of games", hence the games denominator.
    metaHeroes: metaHeroes.map((hero) => ({
      ...hero,
      pickRate: rankedMatches > 0 ? hero.gamesPlayed / rankedMatches : 0,
    })),
  };
}

/** Ids + last-played dates for /sitemap.xml (`lastmod`). */
export async function getPublicSitemap(): Promise<PublicSitemapResponse> {
  const [heroRows, mapRows, [last], matchups] = await Promise.all([
    db
      .select({
        heroId: heroes.id,
        lastPlayedAt: sql<Date | null>`max(${matches.playedAt})`,
      })
      .from(heroes)
      .leftJoin(matchPlayers, eq(matchPlayers.heroId, heroes.id))
      .leftJoin(matches, eq(matches.id, matchPlayers.matchId))
      .groupBy(heroes.id),
    db
      .select({ mapId: maps.id, lastPlayedAt: sql<Date | null>`max(${matches.playedAt})` })
      .from(maps)
      .leftJoin(matches, eq(matches.mapId, maps.id))
      .groupBy(maps.id),
    db.select({ lastMatchAt: sql<Date | null>`max(${matches.playedAt})` }).from(matches),
    frequentMatchups(),
  ]);
  const iso = (value: Date | null) => (value ? new Date(value).toISOString() : null);
  return {
    heroes: heroRows.map((row) => ({ heroId: row.heroId, lastPlayedAt: iso(row.lastPlayedAt) })),
    maps: mapRows.map((row) => ({ mapId: row.mapId, lastPlayedAt: iso(row.lastPlayedAt) })),
    matchups,
    lastMatchAt: iso(last?.lastMatchAt ?? null),
  };
}
