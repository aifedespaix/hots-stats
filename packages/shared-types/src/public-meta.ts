import type { GameMode } from "./replay-payload";
import type { HeroMatchupEntry, MapMetaHeroStats, TalentTierStats } from "./stats";

/**
 * Contracts of the unauthenticated, community-wide `/public/meta/*` API that
 * backs the public (indexable) pages of the web app. Every number here is an
 * aggregate over every stored match: no BattleTag, user or match id is ever
 * part of these shapes -- keep it that way when extending them.
 */

/** Game-mode presets of the public pages (`?mode=`), kept coarse on purpose:
 * one indexable URL per page, a handful of filtered variants (canonical to
 * the unfiltered one). "all" = every real-game mode except custom lobbies and
 * Brawl, the same default as the dashboard's header filter. */
export const PUBLIC_META_MODES = {
  all: ["UnrankedDraft", "HeroLeague", "TeamLeague", "StormLeague", "QuickMatch", "ARAM"],
  ranked: ["UnrankedDraft", "HeroLeague", "TeamLeague", "StormLeague"],
  quickmatch: ["QuickMatch"],
  aram: ["ARAM"],
} as const satisfies Record<string, readonly GameMode[]>;

export type PublicMetaMode = keyof typeof PUBLIC_META_MODES;
export const PUBLIC_META_MODE_KEYS = Object.keys(PUBLIC_META_MODES) as PublicMetaMode[];

/** Below this many games a public winrate is shown as "échantillon faible"
 * and never ranked in a "best heroes" list. */
export const PUBLIC_META_MIN_GAMES = 20;

export interface PublicHeroStats {
  heroId: string;
  heroName: string;
  heroRole: string | null;
  gamesPlayed: number;
  wins: number;
  winrate: number;
  /** Share of the mode's games in which this hero was picked (0..1). */
  pickRate: number;
  avgKills: number;
  avgDeaths: number;
  avgAssists: number;
  avgKillParticipation: number;
}

export interface PublicModeCount {
  mode: GameMode;
  matches: number;
}

export interface PublicMetaOverview {
  mode: PublicMetaMode;
  totalMatches: number;
  /** Distinct BattleTags seen in stored games (a count, never the tags). */
  totalPlayers: number;
  heroesPlayed: number;
  avgDurationSeconds: number;
  /** ISO timestamp of the most recent stored game, null when there is none. */
  lastMatchAt: string | null;
  /** Latest `matches.game_version` seen ("2.57.1.98785"), null when unknown. */
  latestGameVersion: string | null;
  modes: PublicModeCount[];
  mostPlayed: PublicHeroStats[];
  /** Best winrates among heroes with at least PUBLIC_META_MIN_GAMES games,
   * ranked by Wilson lower bound (a 3-0 hero can't top the list). */
  bestWinrates: PublicHeroStats[];
}

export interface PublicHeroListResponse {
  mode: PublicMetaMode;
  totalMatches: number;
  /** Every hero the app knows, played or not (0 games). */
  heroes: PublicHeroStats[];
}

export interface PublicHeroMapStats {
  mapId: string;
  mapName: string;
  gamesPlayed: number;
  wins: number;
  winrate: number;
}

export interface PublicHeroDetailResponse {
  mode: PublicMetaMode;
  hero: PublicHeroStats;
  talents: TalentTierStats[];
  matchups: {
    baselineWinrate: number;
    baselineGamesPlayed: number;
    bestMatchups: HeroMatchupEntry[];
    worstMatchups: HeroMatchupEntry[];
  };
  maps: PublicHeroMapStats[];
  /** Every opponent faced at least PUBLIC_META_MIN_GAMES times, best delta
   * first: each one has an indexable "X contre Y" page. */
  opponents: HeroMatchupEntry[];
}

export interface PublicHeroVersusResponse {
  mode: PublicMetaMode;
  hero: PublicHeroStats;
  opponent: PublicHeroStats;
  /** `hero`'s games with `opponent` on the enemy team, deltas vs `hero`'s own
   * baseline; null when they never met in this mode. */
  matchup: HeroMatchupEntry | null;
  baselineWinrate: number;
}

export interface PublicMapStats {
  mapId: string;
  mapName: string;
  /** Distinct games on this map (not hero-picks). */
  totalMatches: number;
  avgDurationSeconds: number;
}

export interface PublicMapListResponse {
  mode: PublicMetaMode;
  maps: PublicMapStats[];
}

export interface PublicMapDetailResponse {
  map: PublicMapStats;
  /** Ranked games only, heroes under MAP_META_MIN_GAMES dropped, sorted by
   * Wilson lower bound. `pickRate` = share of the map's ranked games. */
  rankedMatches: number;
  metaHeroes: MapMetaHeroStats[];
}

export interface PublicSitemapResponse {
  heroes: { heroId: string; lastPlayedAt: string | null }[];
  /** Hero pairs (hero, enemy) that met at least PUBLIC_META_MIN_GAMES times. */
  matchups: { heroId: string; opponentId: string }[];
  maps: { mapId: string; lastPlayedAt: string | null }[];
  lastMatchAt: string | null;
}
