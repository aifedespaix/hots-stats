import {
  COMEBACK_LEVEL_GAP,
  DURATION_BUCKET_BOUNDS_SECONDS,
  type DeathTimingMetric,
  type DurationBucket,
  type FirstEventSplit,
  type GameFlowResponse,
  LATE_GAME_SECONDS,
  LEVEL_CHECKPOINTS_SECONDS,
  type LevelCheckpoint,
  type LevelLeadBucket,
  MAJOR_OBJECTIVE_KINDS,
  PRE_OBJECTIVE_WINDOW_SECONDS,
  type WinSample,
} from "@hots-stats/shared-types";

/** Everything the game-flow analyses need about one match, from the subject's point of view. */
export interface GameFlowMatch {
  /** The subject's team (0/1). */
  team: 0 | 1;
  winner: boolean;
  durationSeconds: number;
  /** Level-up snapshots of every player of the match (both teams). */
  levels: { team: 0 | 1; atSeconds: number; level: number }[];
  objectives: { team: 0 | 1 | null; kind: string; atSeconds: number }[];
  /** `team` is the side that LOST the structure. */
  structures: { team: 0 | 1; atSeconds: number; structureType: string }[];
  /** The subject's own deaths, seconds after gates open. */
  subjectDeaths: number[];
}

const MAJOR_OBJECTIVES = new Set<string>(MAJOR_OBJECTIVE_KINDS);

function emptySample(): WinSample {
  return { games: 0, wins: 0 };
}

function add(sample: WinSample, won: boolean) {
  sample.games += 1;
  if (won) sample.wins += 1;
}

/**
 * The team level difference (subject's team minus the enemy) after every
 * level-up, in time order. Heroes share their team's XP, so a team's level is
 * the highest level any of its players has reached so far; both start at 1.
 */
function levelDiffTimeline(match: GameFlowMatch): { atSeconds: number; diff: number }[] {
  const current: [number, number] = [1, 1];
  const sorted = [...match.levels].sort((a, b) => a.atSeconds - b.atSeconds);
  const timeline: { atSeconds: number; diff: number }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const snap = sorted[i]!;
    current[snap.team] = Math.max(current[snap.team], snap.level);
    // Both teams often level up within the same second: only record the diff
    // once every snapshot sharing this timestamp is applied.
    if (sorted[i + 1]?.atSeconds === snap.atSeconds) continue;
    timeline.push({ atSeconds: snap.atSeconds, diff: current[match.team] - current[match.team === 0 ? 1 : 0] });
  }
  return timeline;
}

function diffAt(timeline: { atSeconds: number; diff: number }[], atSeconds: number): number {
  let diff = 0;
  for (const point of timeline) {
    if (point.atSeconds > atSeconds) break;
    diff = point.diff;
  }
  return diff;
}

function bucketOf(diff: number): LevelLeadBucket {
  if (diff >= 1) return "ahead";
  if (diff <= -1) return "behind";
  return "even";
}

/** `yours` when the subject's team got the first event, `theirs` otherwise; matches without one are skipped. */
function splitFirst(
  split: FirstEventSplit,
  firstWasYours: boolean | null,
  won: boolean,
) {
  if (firstWasYours === null) return;
  add(firstWasYours ? split.yours : split.theirs, won);
}

function deathMetric(perMatch: { won: boolean; count: number }[]): DeathTimingMetric {
  const wins = perMatch.filter((m) => m.won);
  const losses = perMatch.filter((m) => !m.won);
  const avg = (rows: typeof perMatch) => (rows.length > 0 ? rows.reduce((sum, m) => sum + m.count, 0) / rows.length : 0);
  return {
    perGameInWins: avg(wins),
    perGameInLosses: avg(losses),
    winsSample: wins.length,
    lossesSample: losses.length,
  };
}

/**
 * Pure aggregation behind GET /stats/game-flow. Every figure is a raw count
 * (games / wins) or a per-game average with its sample size -- the web
 * decides what is too small to colour, never this function.
 */
export function computeGameFlow(matches: readonly GameFlowMatch[]): GameFlowResponse {
  const checkpoints: LevelCheckpoint[] = LEVEL_CHECKPOINTS_SECONDS.map((atSeconds) => ({
    atSeconds,
    buckets: { ahead: emptySample(), even: emptySample(), behind: emptySample() },
  }));
  const comebacks = emptySample();
  const leads = emptySample();
  const firstObjective: FirstEventSplit = { yours: emptySample(), theirs: emptySample() };
  const firstFort: FirstEventSplit = { yours: emptySample(), theirs: emptySample() };
  const bounds = [0, ...DURATION_BUCKET_BOUNDS_SECONDS];
  const duration: DurationBucket[] = bounds.map((minSeconds, i) => ({
    minSeconds,
    maxSeconds: bounds[i + 1] ?? null,
    sample: emptySample(),
  }));
  const lateDeaths: { won: boolean; count: number }[] = [];
  const preObjectiveDeaths: { won: boolean; count: number }[] = [];

  for (const match of matches) {
    const won = match.winner;

    // Level lead: only games with a level log say anything about it.
    if (match.levels.length > 0) {
      const timeline = levelDiffTimeline(match);
      for (const checkpoint of checkpoints) {
        if (match.durationSeconds < checkpoint.atSeconds) continue;
        add(checkpoint.buckets[bucketOf(diffAt(timeline, checkpoint.atSeconds))], won);
      }
      if (timeline.some((p) => p.diff <= -COMEBACK_LEVEL_GAP)) add(comebacks, won);
      if (timeline.some((p) => p.diff >= COMEBACK_LEVEL_GAP)) add(leads, won);
    }

    const majorObjectives = match.objectives
      .filter((o) => o.team !== null && MAJOR_OBJECTIVES.has(o.kind))
      .sort((a, b) => a.atSeconds - b.atSeconds);
    const firstObj = majorObjectives[0];
    splitFirst(firstObjective, firstObj ? firstObj.team === match.team : null, won);

    const firstBastion = match.structures
      .filter((s) => s.structureType === "bastion")
      .sort((a, b) => a.atSeconds - b.atSeconds)[0];
    // A structure's team is the side that lost it: "yours" = the enemy lost theirs first.
    splitFirst(firstFort, firstBastion ? firstBastion.team !== match.team : null, won);

    const bucket = duration.find(
      (b) => match.durationSeconds >= b.minSeconds && (b.maxSeconds === null || match.durationSeconds < b.maxSeconds),
    );
    if (bucket) add(bucket.sample, won);

    lateDeaths.push({ won, count: match.subjectDeaths.filter((t) => t >= LATE_GAME_SECONDS).length });
    // Only games with a major objective can have a "death before an objective".
    if (majorObjectives.length > 0) {
      preObjectiveDeaths.push({
        won,
        count: match.subjectDeaths.filter((t) =>
          majorObjectives.some((o) => t <= o.atSeconds && t >= o.atSeconds - PRE_OBJECTIVE_WINDOW_SECONDS),
        ).length,
      });
    }
  }

  return {
    matches: matches.length,
    levelLead: { checkpoints, comebacks, leads },
    firstObjective,
    firstFort,
    duration,
    lateDeaths: deathMetric(lateDeaths),
    preObjectiveDeaths: deathMetric(preObjectiveDeaths),
  };
}
