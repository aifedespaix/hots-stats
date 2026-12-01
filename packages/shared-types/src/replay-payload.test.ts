import { describe, expect, test } from "bun:test";
import {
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
