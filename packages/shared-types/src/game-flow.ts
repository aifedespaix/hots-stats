import type { ObjectiveEventKind } from "./replay-payload";

/**
 * "Game flow" analyses (GET /stats/game-flow): how the shape of a match --
 * level lead, first objective, first fort, length, when you die -- relates to
 * winning it. Personal scope only; every figure carries its sample size so the
 * web can refuse to colour noise.
 */

/** Win count over a set of games. */
export interface WinSample {
  games: number;
  wins: number;
}

/** Team level difference (yours minus theirs) at a checkpoint: ahead = at least 1 level up, behind = at least 1 down. */
export type LevelLeadBucket = "ahead" | "even" | "behind";

export interface LevelCheckpoint {
  /** Seconds after gates open. */
  atSeconds: number;
  /** Only games that lasted at least `atSeconds` are counted. */
  buckets: Record<LevelLeadBucket, WinSample>;
}

export interface LevelLeadAnalysis {
  checkpoints: LevelCheckpoint[];
  /** Games where your team trailed by at least COMEBACK_LEVEL_GAP levels at some point; `wins` = comebacks. */
  comebacks: WinSample;
  /** Games where your team led by at least COMEBACK_LEVEL_GAP levels at some point; `wins` = games that lead was converted. */
  leads: WinSample;
}

export interface FirstEventSplit {
  /** Games where your team got there first. */
  yours: WinSample;
  /** Games where the enemy got there first. */
  theirs: WinSample;
}

export interface DurationBucket {
  /** Inclusive lower bound, seconds. */
  minSeconds: number;
  /** Exclusive upper bound, seconds; null for the open-ended last bucket. */
  maxSeconds: number | null;
  sample: WinSample;
}

export interface DeathTimingMetric {
  /** Average per game, over won / lost games. */
  perGameInWins: number;
  perGameInLosses: number;
  winsSample: number;
  lossesSample: number;
}

export interface GameFlowResponse {
  /** Games analysed (personal scope, active mode filter). */
  matches: number;
  levelLead: LevelLeadAnalysis;
  /** First major map objective secured (see MAJOR_OBJECTIVE_KINDS). */
  firstObjective: FirstEventSplit;
  /** First fort or keep destroyed: `yours` = your team destroyed the first one. */
  firstFort: FirstEventSplit;
  duration: DurationBucket[];
  /** Your deaths after LATE_GAME_SECONDS (long death timers). */
  lateDeaths: DeathTimingMetric;
  /** Your deaths in the PRE_OBJECTIVE_WINDOW_SECONDS before a major objective resolves. */
  preObjectiveDeaths: DeathTimingMetric;
}

/** A level gap at least this big, at any point of the game, arms the comeback/lead counters. */
export const COMEBACK_LEVEL_GAP = 2;
export const LEVEL_CHECKPOINTS_SECONDS = [600, 1200] as const;
export const DURATION_BUCKET_BOUNDS_SECONDS = [900, 1200, 1500] as const;
export const LATE_GAME_SECONDS = 1200;
export const PRE_OBJECTIVE_WINDOW_SECONDS = 30;

/**
 * Objective kinds whose `team` is unambiguously the side that *won* a major
 * map objective (see the G1 objective-events spec's team table). Excluded on
 * purpose: mercenary camps and tributes (minor), templeActivated/townCaptured
 * (no team), punisherKilled (team = the side that LOST the punisher),
 * golemsSpawned (fires for both teams), nuke fired/dropped (consequences, not
 * the capture), sixTownStart.
 */
export const MAJOR_OBJECTIVE_KINDS: readonly ObjectiveEventKind[] = [
  "curse",
  "dragonKnight",
  "templeCaptured",
  "altarCaptured",
  "ghostShipCaptured",
  "nukeCollected",
  "capturePoint",
  "shrineCaptured",
  "soulEatersSpawned",
  "immortalDefeated",
];
