import { describe, expect, test } from "bun:test";
import {
  INT4_MAX,
  REPLAY_PAYLOAD_LIMITS,
  matchHeroTrajectorySchema,
  matchObjectiveEventSchema,
  matchTimelineSchema,
  replayPayloadSchema,
  spatialPresenceEntrySchema,
} from "./replay-payload";

function player(battletag: string, team: 0 | 1) {
  return {
    battletag,
    heroId: "valla",
    team,
    winner: team === 0,
    kills: 1,
    deaths: 1,
    assists: 1,
    heroDamage: 1000,
    siegeDamage: 1000,
    healing: 0,
    selfHealing: 0,
    damageTaken: 1000,
    experienceContribution: 1000,
    talents: [{ tier: 1 as const, talentId: "T1", talentName: "Talent" }],
  };
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    replayHash: "a".repeat(64),
    parserVersion: "1.19",
    map: "cursed-hollow",
    gameMode: "QuickMatch",
    region: "2",
    gameVersion: "2.55.15.96477",
    playedAt: "2026-08-14T20:15:00.000Z",
    durationSeconds: 1200,
    players: Array.from({ length: 10 }, (_, i) => player(`Player#${1000 + i}`, i < 5 ? 0 : 1)),
    ...overrides,
  };
}

describe("matchObjectiveEventSchema", () => {
  test("accepts a camp capture with a team and a detail", () => {
    const parsed = matchObjectiveEventSchema.parse({
      kind: "mercenaryCamp",
      team: 1,
      atSeconds: 159,
      detail: "Siege Camp",
    });
    expect(parsed).toEqual({ kind: "mercenaryCamp", team: 1, atSeconds: 159, detail: "Siege Camp" });
  });

  test("accepts a team-less kind", () => {
    const parsed = matchObjectiveEventSchema.parse({ kind: "templeActivated", team: null, atSeconds: 12 });
    expect(parsed.team).toBeNull();
  });

  test("rejects an unknown kind", () => {
    expect(matchObjectiveEventSchema.safeParse({ kind: "victory", team: 0, atSeconds: 1 }).success).toBe(false);
  });

  test("rejects an out-of-range team and a negative timestamp", () => {
    expect(matchObjectiveEventSchema.safeParse({ kind: "tribute", team: 2, atSeconds: 1 }).success).toBe(false);
    expect(matchObjectiveEventSchema.safeParse({ kind: "tribute", team: 0, atSeconds: -1 }).success).toBe(false);
  });
});

describe("matchTimelineSchema objectives", () => {
  test("still validates without objectives (backward compatible)", () => {
    expect(matchTimelineSchema.safeParse({ deaths: [], levelSnapshots: [] }).success).toBe(true);
  });

  test("accepts objectives", () => {
    const parsed = matchTimelineSchema.safeParse({
      deaths: [],
      levelSnapshots: [],
      objectives: [{ kind: "curse", team: 0, atSeconds: 5 }],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("replayPayloadSchema bounds (ingestion hardening)", () => {
  test("accepts a regular 10-player payload", () => {
    expect(replayPayloadSchema.safeParse(payload()).success).toBe(true);
  });

  test("rejects more than 10 players", () => {
    const players = Array.from({ length: 11 }, (_, i) => player(`P#${i}`, 0));
    expect(replayPayloadSchema.safeParse(payload({ players })).success).toBe(false);
  });

  test("rejects a duplicate battletag", () => {
    const players = payload().players;
    players[9] = player(players[0]!.battletag, 1);
    expect(replayPayloadSchema.safeParse(payload({ players })).success).toBe(false);
  });

  test("rejects two talents on the same tier", () => {
    const players = payload().players;
    players[0]!.talents = [
      { tier: 1, talentId: "A", talentName: "A" },
      { tier: 1, talentId: "B", talentName: "B" },
    ];
    expect(replayPayloadSchema.safeParse(payload({ players })).success).toBe(false);
  });

  test("rejects a non-numeric parserVersion (it would compare as 0 or as infinitely new)", () => {
    for (const parserVersion of ["latest", "1.x", "99999.1", "", "1"]) {
      expect(replayPayloadSchema.safeParse(payload({ parserVersion })).success).toBe(false);
    }
    expect(replayPayloadSchema.safeParse(payload({ parserVersion: "1.19.2" })).success).toBe(true);
  });

  test("rejects oversized strings", () => {
    const players = payload().players;
    players[0]!.battletag = "x".repeat(REPLAY_PAYLOAD_LIMITS.shortString + 1);
    expect(replayPayloadSchema.safeParse(payload({ players })).success).toBe(false);
    expect(replayPayloadSchema.safeParse(payload({ map: "m".repeat(500) })).success).toBe(false);
  });

  test("rejects an oversized timeline", () => {
    const deaths = Array.from({ length: REPLAY_PAYLOAD_LIMITS.deaths + 1 }, () => ({
      battletag: "Player#1000",
      team: 0,
      atSeconds: 1,
    }));
    expect(replayPayloadSchema.safeParse(payload({ timeline: { deaths, levelSnapshots: [] } })).success).toBe(false);
  });
});

describe("replayPayloadSchema numeric bounds (int4 columns)", () => {
  const withPlayerField = (field: string, value: number) =>
    payload({
      players: Array.from({ length: 10 }, (_, i) => ({
        ...player(`Player#${1000 + i}`, i < 5 ? 0 : 1),
        ...(i === 3 ? { [field]: value } : {}),
      })),
    });

  test("every numeric limit fits a Postgres integer", () => {
    for (const [name, limit] of Object.entries(REPLAY_PAYLOAD_LIMITS)) {
      expect({ name, fits: limit <= INT4_MAX }).toEqual({ name, fits: true });
    }
    // The largest cell index of the largest accepted grid, too.
    expect(REPLAY_PAYLOAD_LIMITS.gridSide ** 2).toBeLessThanOrEqual(INT4_MAX);
  });

  test.each([
    "kills",
    "deaths",
    "assists",
    "heroDamage",
    "siegeDamage",
    "healing",
    "selfHealing",
    "damageTaken",
    "experienceContribution",
  ])("rejects an int4 overflow in player.%s, accepts its limit", (field) => {
    expect(replayPayloadSchema.safeParse(withPlayerField(field, INT4_MAX + 1)).success).toBe(false);
    const limit = ["kills", "deaths", "assists"].includes(field)
      ? REPLAY_PAYLOAD_LIMITS.playerCount
      : REPLAY_PAYLOAD_LIMITS.playerAmount;
    expect(replayPayloadSchema.safeParse(withPlayerField(field, limit)).success).toBe(true);
    expect(replayPayloadSchema.safeParse(withPlayerField(field, limit + 1)).success).toBe(false);
  });

  test("rejects an overflowing duration and timeline timestamps", () => {
    expect(replayPayloadSchema.safeParse(payload({ durationSeconds: INT4_MAX + 1 })).success).toBe(false);
    expect(replayPayloadSchema.safeParse(payload({ durationSeconds: REPLAY_PAYLOAD_LIMITS.gameSeconds })).success).toBe(true);
    const at = INT4_MAX + 1;
    const timelines = [
      { deaths: [{ battletag: "Player#1000", team: 0, atSeconds: at }], levelSnapshots: [] },
      { deaths: [], levelSnapshots: [{ battletag: "Player#1000", atSeconds: at, level: 2 }] },
      { deaths: [], levelSnapshots: [{ battletag: "Player#1000", atSeconds: 10, level: 40_000 }] },
      { deaths: [], levelSnapshots: [], structureEvents: [{ team: 0, atSeconds: at, structureType: "tower" }] },
      { deaths: [], levelSnapshots: [], objectives: [{ kind: "tribute", team: 0, atSeconds: at }] },
    ];
    for (const timeline of timelines) {
      expect(replayPayloadSchema.safeParse(payload({ timeline })).success).toBe(false);
    }
  });

  test("rejects overflowing spatial values", () => {
    const spatial = (presence: Record<string, unknown>, trajectory: Record<string, unknown> = {}) => ({
      schemaVersion: 1,
      grid: { cols: 128, rows: 128 },
      presence: [{ battletag: "Player#1000", heroId: "valla", layer: null, cellIndex: [5], secondsInCell: [3], ...presence }],
      trajectories: [{ battletag: "Player#1000", heroId: "valla", layer: null, atSeconds: [1], x: [0.5], y: [0.5], ...trajectory }],
    });
    expect(replayPayloadSchema.safeParse(payload({ spatial: spatial({}) })).success).toBe(true);
    for (const bad of [
      spatial({ cellIndex: [INT4_MAX + 1] }),
      spatial({ cellIndex: [REPLAY_PAYLOAD_LIMITS.gridSide ** 2] }),
      spatial({ secondsInCell: [1e12] }),
      spatial({}, { atSeconds: [INT4_MAX + 1] }),
      { ...spatial({}), schemaVersion: INT4_MAX + 1 },
    ]) {
      expect(replayPayloadSchema.safeParse(payload({ spatial: bad })).success).toBe(false);
    }
  });

  test("protocolBuild is optional and bounded", () => {
    expect(replayPayloadSchema.parse(payload()).protocolBuild).toBeUndefined();
    expect(replayPayloadSchema.parse(payload({ protocolBuild: 96477 })).protocolBuild).toBe(96477);
    for (const bad of [0, -1, 1.5, INT4_MAX + 1, "96477"]) {
      expect(replayPayloadSchema.safeParse(payload({ protocolBuild: bad })).success).toBe(false);
    }
  });
});

describe("structure-of-arrays length checks", () => {
  test("presence entry: cellIndex and secondsInCell must line up", () => {
    const base = { battletag: "A#1", heroId: "valla", layer: null };
    expect(spatialPresenceEntrySchema.safeParse({ ...base, cellIndex: [1, 2], secondsInCell: [3, 4] }).success).toBe(true);
    expect(spatialPresenceEntrySchema.safeParse({ ...base, cellIndex: [1, 2], secondsInCell: [3] }).success).toBe(false);
  });

  test("trajectory: atSeconds, x and y must line up", () => {
    const base = { battletag: "A#1", heroId: "valla", layer: null };
    expect(matchHeroTrajectorySchema.safeParse({ ...base, atSeconds: [1], x: [0.5], y: [0.5] }).success).toBe(true);
    expect(matchHeroTrajectorySchema.safeParse({ ...base, atSeconds: [1, 2], x: [0.5], y: [0.5] }).success).toBe(false);
  });
});
