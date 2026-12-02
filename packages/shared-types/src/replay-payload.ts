import { z } from "zod";

/**
 * Upper bounds on the ingestion payload, so a forged or runaway request can't
 * make the API allocate/store arbitrarily large rows (POST /ingest is open to
 * any Personal Access Token). Each one is >= 20x the largest value observed
 * across the 62 real replays in `debug/` (2026-08, PARSER_VERSION 1.19, spatial
 * included) -- e.g. 97 deaths, 285 level snapshots, 1452 occupied cells, a
 * 128x128 grid -- so a real match never comes close.
 */
export const REPLAY_PAYLOAD_LIMITS = {
  players: 10,
  talentsPerPlayer: 7,
  shortString: 64,
  longString: 256,
  deaths: 5_000,
  killersPerDeath: 10,
  levelSnapshots: 5_000,
  structureEvents: 1_000,
  objectives: 2_000,
  spatialEntries: 40,
  gridSide: 512,
  cellsPerEntry: 100_000,
  trajectorySamples: 20_000,
  // Numeric bounds. Every one of these lands in a Postgres `integer` (int4) or `smallint` column
  // (or is summed into one with `::int`, e.g. stats.service.ts), where an out-of-range value used
  // to be a 500 instead of a 400. Same ">= 20x the largest observed" rule, measured on the same
  // 67 debug/ replays (2026-12): 53 assists, 317 344 siege damage, a 1805 s game, level 29 --
  // and kept far enough below int4 that a sum over a player's whole history can't overflow.
  /** kills / deaths / assists of one player. */
  playerCount: 5_000,
  /** heroDamage, siegeDamage, healing, selfHealing, damageTaken, experienceContribution. */
  playerAmount: 50_000_000,
  /** durationSeconds and every in-game timestamp (timeline, trajectories, seconds in a cell). */
  gameSeconds: 86_400,
  /** Character level (`match_level_snapshots.level` is a smallint). */
  level: 1_000,
  schemaVersion: 1_000,
  /** A replay build number (`protocolBuild`, `m_baseBuild`): any positive int4. */
  build: 2_147_483_647,
} as const;
/** Largest value a Postgres `integer` column holds; every numeric limit above stays <= it. */
export const INT4_MAX = 2_147_483_647;
const L = REPLAY_PAYLOAD_LIMITS;
const shortString = z.string().max(L.shortString);
const longString = z.string().max(L.longString);
const gameSeconds = z.number().int().nonnegative().max(L.gameSeconds);
const playerCount = z.number().int().nonnegative().max(L.playerCount);
const playerAmount = z.number().int().nonnegative().max(L.playerAmount);

export const gameModeSchema = z.enum([
  "QuickMatch",
  "UnrankedDraft",
  "HeroLeague",
  "TeamLeague",
  "StormLeague",
  "ARAM",
  "Brawl",
  "Custom",
]);
export type GameMode = z.infer<typeof gameModeSchema>;

export const talentPickSchema = z.object({
  tier: z.union([
    z.literal(1),
    z.literal(4),
    z.literal(7),
    z.literal(10),
    z.literal(13),
    z.literal(16),
    z.literal(20),
  ]),
  talentId: longString,
  talentName: longString,
});
export type TalentPick = z.infer<typeof talentPickSchema>;

/** One hero death, timestamped relative to "gates open" (the same reference
 * point `durationSeconds` uses) -- see daemon-python/src/parser.py's
 * `_extract_deaths`. Powers the Coach tab's `outnumberedFights`/
 * `staggeredDeaths`/`firstDeath` pillars (apps/web/app/utils/coachAnalysis.ts).
 *
 * `x`/`y`/`killers`/`killType` are optional additions (see
 * tasks/epic-10-analyse-spatiale.md Livrable 1): only present when the
 * replay's map has a spatial calibration (same gate as the `spatial` block
 * below). `x`/`y` are the *normalized* `[0,1]` position of the death,
 * derived by the daemon from the dying hero's last known position sample at
 * or before the death (not a field `SUnitDiedEvent` is confirmed to carry
 * itself). `killType` is deliberately a 2-way split, not the 4-way
 * "hero/minion/structure/environment" originally envisioned in epic-10: the
 * daemon can only confirm a killer *player* id or the absence of one, not
 * distinguish a minion/structure/terrain kill from each other -- narrowing
 * the field rather than fabricating a distinction the data doesn't support. */
export const killTypeSchema = z.enum(["hero", "other"]);
export type KillType = z.infer<typeof killTypeSchema>;

export const matchTimelineDeathSchema = z.object({
  battletag: shortString,
  team: z.union([z.literal(0), z.literal(1)]),
  atSeconds: gameSeconds,
  x: z.number().min(0).max(1).optional(),
  y: z.number().min(0).max(1).optional(),
  // Which calibrated layer `x`/`y` are normalized against -- `null` (or
  // absent, for a daemon build older than PARSER_VERSION 1.13) is the map's
  // default/only level, same convention as `spatialPresenceEntrySchema.layer`
  // below. Only meaningful alongside `x`/`y`; a death with no position never
  // has a layer either.
  layer: shortString.nullable().optional(),
  killers: z.array(shortString).max(L.killersPerDeath).optional(),
  killType: killTypeSchema.optional(),
});
export type MatchTimelineDeath = z.infer<typeof matchTimelineDeathSchema>;

/**
 * A destroyed building (SUnitDiedEvent on a structure unit -- see
 * _extract_structure_events in daemon-python/src/parser.py, PARSER_VERSION
 * 1.16). team is the *owning* team, i.e. the side that lost the structure.
 * An anchor point for the Pro Comparison View's event-anchored heatmap slices
 * (apps/web/app/composables/useHeatmapSync.ts).
 *
 * "bastion" covers both the Fort and the Keep: they share one unit type name
 * family and the chronology never needed them apart. Wall segments are not
 * reported at all (see the daemon's type table).
 */
export const matchStructureEventSchema = z.object({
  team: z.union([z.literal(0), z.literal(1)]),
  atSeconds: gameSeconds,
  structureType: z.enum(["core", "bastion", "tower", "gate"]),
});
export type MatchStructureEvent = z.infer<typeof matchStructureEventSchema>;

/** A player's character level at a point in time, from a `LevelUp` tracker
 * event (see `_extract_level_snapshots`). Powers the Coach tab's
 * `talentDelay` pillar. */
export const matchTimelineLevelSnapshotSchema = z.object({
  battletag: shortString,
  atSeconds: gameSeconds,
  level: z.number().int().positive().max(L.level),
});
export type MatchTimelineLevelSnapshot = z.infer<typeof matchTimelineLevelSnapshotSchema>;

/** One objective/camp capture the daemon extracted from a tracker
 * SStatGameEvent (see daemon-python/src/parser.py's
 * _extract_objective_events, PARSER_VERSION 1.15). team is null when the
 * event carries no unambiguous side (see the G1 design spec's table); detail
 * is a free-text camp/punisher type. */
export const objectiveEventKindSchema = z.enum([
  "mercenaryCamp",
  "dragonKnight",
  "tribute",
  "curse",
  "templeCaptured",
  "templeActivated",
  "altarCaptured",
  "townCaptured",
  "ghostShipCaptured",
  "nukeCollected",
  "nukeFired",
  "nukeDropped",
  "golemsSpawned",
  "capturePoint",
  "shrineCaptured",
  "punisherKilled",
  "soulEatersSpawned",
  "immortalDefeated",
  "sixTownStart",
]);
export type ObjectiveEventKind = z.infer<typeof objectiveEventKindSchema>;

export const matchObjectiveEventSchema = z.object({
  kind: objectiveEventKindSchema,
  team: z.union([z.literal(0), z.literal(1)]).nullable(),
  atSeconds: gameSeconds,
  detail: longString.nullable().optional(),
});
export type MatchObjectiveEvent = z.infer<typeof matchObjectiveEventSchema>;

export const matchTimelineSchema = z.object({
  deaths: z.array(matchTimelineDeathSchema).max(L.deaths),
  levelSnapshots: z.array(matchTimelineLevelSnapshotSchema).max(L.levelSnapshots),
  // Optional so a daemon build older than PARSER_VERSION 1.11 (which
  // doesn't send this yet) still validates -- see replay-upsert.service.ts,
  // which simply skips writing structure-event rows when it's absent.
  structureEvents: z.array(matchStructureEventSchema).max(L.structureEvents).optional(),
  // Optional so a daemon older than PARSER_VERSION 1.15 (which doesn't send
  // this yet) still validates -- see replay-upsert.service.ts, which simply
  // skips writing objective rows when it's absent.
  objectives: z.array(matchObjectiveEventSchema).max(L.objectives).optional(),
});
export type MatchTimeline = z.infer<typeof matchTimelineSchema>;

export const replayPlayerSchema = z
  .object({
    battletag: shortString.min(1),
    heroId: shortString.min(1),
    team: z.union([z.literal(0), z.literal(1)]),
    winner: z.boolean(),
    kills: playerCount,
    deaths: playerCount,
    assists: playerCount,
    heroDamage: playerAmount,
    siegeDamage: playerAmount,
    healing: playerAmount,
    selfHealing: playerAmount,
    damageTaken: playerAmount,
    experienceContribution: playerAmount,
    talents: z.array(talentPickSchema).max(L.talentsPerPlayer),
  })
  // One pick per tier (also a DB unique index on talent_picks) -- rejected
  // here as a 400 instead of surfacing as a 500 from the constraint.
  .refine((player) => new Set(player.talents.map((t) => t.tier)).size === player.talents.length, {
    message: "Duplicate talent tier for a player",
    path: ["talents"],
  });
export type ReplayPlayer = z.infer<typeof replayPlayerSchema>;

/**
 * One hero's sparse presence grid for the match (see
 * tasks/epic-10-analyse-spatiale.md Livrable 1) -- structure-of-arrays
 * (`cellIndex[i]` <-> `secondsInCell[i]`) rather than an array of `{cell,
 * seconds}` objects, to avoid repeating JSON keys per cell in a match with
 * hundreds of occupied cells across 10 heroes.
 */
export const spatialPresenceEntrySchema = z
  .object({
    battletag: shortString,
    heroId: shortString,
    // Always null today (single-layer maps only) -- reserved for a map like
    // Haunted Mines whose surface/underground may need distinct calibrations.
    // See epic-10 section 1.4.
    layer: shortString.nullable(),
    // < gridSide^2: a cell of the largest grid the schema accepts.
    cellIndex: z.array(z.number().int().nonnegative().lt(L.gridSide * L.gridSide)).max(L.cellsPerEntry),
    secondsInCell: z.array(z.number().nonnegative().max(L.gameSeconds)).max(L.cellsPerEntry),
  })
  .refine((entry) => entry.cellIndex.length === entry.secondsInCell.length, {
    message: "cellIndex and secondsInCell must have the same length",
    path: ["secondsInCell"],
  });
export type SpatialPresenceEntry = z.infer<typeof spatialPresenceEntrySchema>;

/**
 * One hero's downsampled, *timestamped* path for the match (see
 * `_extract_trajectories` in daemon-python/src/parser.py, PARSER_VERSION
 * 1.11) -- structure-of-arrays like `spatialPresenceEntrySchema` above
 * (`atSeconds[i]` <-> `x[i]`/`y[i]`), but deliberately a separate,
 * parallel block: `spatial.presence[]` collapses every sample into a
 * match-long aggregate with no timestamp left to slice by, which is
 * exactly why the Pro Comparison View (time-sliced/event-anchored
 * heatmaps, literal rotation pathing -- see
 * apps/web/app/composables/useHeatmapSync.ts) needs this instead.
 */
export const matchHeroTrajectorySchema = z
  .object({
    battletag: shortString,
    heroId: shortString,
    layer: shortString.nullable(),
    atSeconds: z.array(gameSeconds).max(L.trajectorySamples),
    x: z.array(z.number().min(0).max(1)).max(L.trajectorySamples),
    y: z.array(z.number().min(0).max(1)).max(L.trajectorySamples),
  })
  .refine((t) => t.atSeconds.length === t.x.length && t.x.length === t.y.length, {
    message: "atSeconds, x and y must have the same length",
    path: ["x"],
  });
export type MatchHeroTrajectory = z.infer<typeof matchHeroTrajectorySchema>;

export const spatialSchema = z.object({
  schemaVersion: z.number().int().positive().max(L.schemaVersion),
  grid: z.object({
    cols: z.number().int().positive().max(L.gridSide),
    rows: z.number().int().positive().max(L.gridSide),
  }),
  presence: z.array(spatialPresenceEntrySchema).max(L.spatialEntries),
  // Optional so a daemon build older than PARSER_VERSION 1.11 (which
  // doesn't send this yet) still validates -- see replay-upsert.service.ts,
  // which simply skips writing trajectory rows when it's absent.
  trajectories: z.array(matchHeroTrajectorySchema).max(L.spatialEntries).optional(),
  // ISO timestamp of the map/layer calibration(s) used to normalize this
  // payload's coordinates -- the max `updatedAt` across every layer the
  // daemon had calibrations for when it parsed this replay (see
  // `_extract_spatial` in daemon-python/src/parser.py, PARSER_VERSION
  // 1.18). Lets replay-upsert.service.ts tell "this re-upload has spatial
  // data normalized against a *newer* calibration than what's stored" apart
  // from "this is just the same replay being re-sent" -- the former should
  // overwrite existing spatial rows even at an unchanged parserVersion, the
  // latter shouldn't. Optional so an older daemon build's payload still
  // validates; absent means "can't prove this is fresher", never treated as
  // newer than a stored value.
  calibratedAt: shortString.optional(),
});
export type Spatial = z.infer<typeof spatialSchema>;

/**
 * Payload posted by the Python daemon to POST /api/ingest.
 * `parserVersion` drives the upsert logic: a match is only overwritten
 * when the incoming version is strictly greater than the stored one.
 *
 * Forward-compat contract with the daemon: the daemon forwards every stat
 * the game's replay tracker reports for a player, not just the fields below
 * (see daemon-python/src/parser.py's `_apply_score_event` /
 * constants.stat_field_name). `z.object()` without `.strict()` silently
 * drops keys it doesn't recognize, so adding a new field here to start
 * reading a stat the daemon already sends (plus a matching DB column and
 * `replay-upsert.service.ts` write) is enough on its own -- no daemon
 * rebuild needed. A rebuild is only required when the daemon can't *decode*
 * a stat at all (a `heroprotocol` update for a new replay build).
 */
export const replayPayloadSchema = z
  .object({
    replayHash: z.string().min(32).max(128),
    // BattleTag of the player whose machine wrote this replay, derived by the
    // daemon from the HotS account folder name (the folder *is* the toon
    // handle -- see daemon-python/src/accounts_discovery.py). Drives account
    // auto-linking at ingest; never stored on the match itself. Absent for
    // older daemon builds and for replays whose folder toon handle is not in
    // the player list, so it must stay optional.
    selfBattletag: shortString.optional(),
    // Numeric dotted version ("1.19"): compared segment-by-segment by
    // apps/api/src/lib/parser-version.ts, where a non-numeric segment would
    // silently compare as 0.
    parserVersion: z.string().regex(/^\d{1,4}(\.\d{1,4}){1,3}$/, "parserVersion must look like 1.19"),
    map: shortString.min(1),
    gameMode: gameModeSchema,
    region: shortString,
    // "major.minor.revision.baseBuild" (e.g. "2.55.15.96477"), from the
    // replay header -- see daemon-python/src/parser.py's `_game_version`.
    gameVersion: shortString,
    // Build of the `heroprotocol` decoder the daemon decoded this replay with (PARSER_VERSION
    // 1.21): equal to the replay's own build (the last segment of `gameVersion`) with the exact
    // decoder, the newest older one when the build was newer than every bundled decoder and went
    // through the parser's fallback (daemon-python/src/parser.py, `_resolve_protocol`). Stored on
    // `matches.protocol_build` so fallback-decoded matches can be counted per build
    // (GET /admin/errors/decoders) -- and resynced by a MIN_PARSER_VERSION bump if a later
    // heroprotocol shows the fallback was wrong for that build. Optional: older daemons.
    protocolBuild: z.number().int().positive().max(L.build).optional(),
    playedAt: z.string().datetime(),
    durationSeconds: z.number().int().positive().max(L.gameSeconds),
    players: z.array(replayPlayerSchema).min(2).max(L.players),
    // Optional so a daemon build older than PARSER_VERSION 1.4 (which doesn't
    // send this yet) still validates -- see replay-upsert.service.ts, which
    // simply skips writing timeline rows when it's absent.
    timeline: matchTimelineSchema.optional(),
    // Optional: only present when the replay's map has a spatial calibration
    // at parse time -- absent for an uncalibrated map (the daemon instead
    // POSTs raw samples to /spatial/samples, see spatial-calibration docs) or
    // a daemon build older than PARSER_VERSION 1.7.
    spatial: spatialSchema.optional(),
  })
  // The whole pipeline keys per-player data by BattleTag (timeline, spatial,
  // the (match_id, battletag) unique index) -- a duplicate would 500 at insert.
  .refine((payload) => new Set(payload.players.map((p) => p.battletag)).size === payload.players.length, {
    message: "Duplicate battletag in players",
    path: ["players"],
  });
export type ReplayPayload = z.infer<typeof replayPayloadSchema>;
