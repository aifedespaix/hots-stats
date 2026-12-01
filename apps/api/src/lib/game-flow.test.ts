import { describe, expect, test } from "bun:test";
import { type GameFlowMatch, computeGameFlow } from "./game-flow";

function match(overrides: Partial<GameFlowMatch> = {}): GameFlowMatch {
  return {
    team: 0,
    winner: true,
    durationSeconds: 1300,
    levels: [],
    objectives: [],
    structures: [],
    subjectDeaths: [],
    ...overrides,
  };
}

describe("computeGameFlow: level lead", () => {
  // Team 0 reaches 10 at 550s while team 1 is still 8; team 1 catches up to 13 vs 12 by 1100s.
  const levels: GameFlowMatch["levels"] = [
    { team: 0, atSeconds: 550, level: 10 },
    { team: 1, atSeconds: 560, level: 8 },
    { team: 1, atSeconds: 1000, level: 13 },
    { team: 0, atSeconds: 1100, level: 12 },
  ];

  test("buckets the level difference at each checkpoint from the subject's side", () => {
    const flow = computeGameFlow([match({ levels, winner: false })]);
    const [at10, at20] = flow.levelLead.checkpoints;
    expect(at10!.atSeconds).toBe(600);
    expect(at10!.buckets.ahead).toEqual({ games: 1, wins: 0 });
    expect(at20!.buckets.behind).toEqual({ games: 1, wins: 0 });
  });

  test("the same game seen from the other team is mirrored", () => {
    const flow = computeGameFlow([match({ levels, team: 1, winner: true })]);
    expect(flow.levelLead.checkpoints[0]!.buckets.behind).toEqual({ games: 1, wins: 1 });
    expect(flow.levelLead.checkpoints[1]!.buckets.ahead).toEqual({ games: 1, wins: 1 });
    // Trailed by 2 (8 vs 10) at some point and won: a comeback. It also led
    // by 3 (13 vs 10) later, so the game counts as a converted lead too.
    expect(flow.levelLead.comebacks).toEqual({ games: 1, wins: 1 });
    expect(flow.levelLead.leads).toEqual({ games: 1, wins: 1 });
  });

  test("a lead of 2+ that ends in a loss counts as an unconverted lead", () => {
    const flow = computeGameFlow([match({ levels, winner: false })]);
    expect(flow.levelLead.leads).toEqual({ games: 1, wins: 0 });
  });

  test("skips checkpoints the game never reached and games without a level log", () => {
    const flow = computeGameFlow([match({ levels, durationSeconds: 900 }), match()]);
    expect(flow.levelLead.checkpoints[0]!.buckets.ahead.games).toBe(1);
    const at20 = flow.levelLead.checkpoints[1]!.buckets;
    expect(at20.ahead.games + at20.even.games + at20.behind.games).toBe(0);
  });

  test("simultaneous level-ups are applied together", () => {
    const flow = computeGameFlow([
      match({
        levels: [
          { team: 0, atSeconds: 100, level: 3 },
          { team: 1, atSeconds: 100, level: 3 },
        ],
      }),
    ]);
    expect(flow.levelLead.leads.games).toBe(0);
    expect(flow.levelLead.checkpoints[0]!.buckets.even.games).toBe(1);
  });
});

describe("computeGameFlow: first objective and first fort", () => {
  test("first major objective decides the split; minor and ambiguous kinds are ignored", () => {
    const flow = computeGameFlow([
      match({
        objectives: [
          { kind: "mercenaryCamp", team: 1, atSeconds: 60 },
          { kind: "punisherKilled", team: 1, atSeconds: 200 },
          { kind: "shrineCaptured", team: 0, atSeconds: 300 },
          { kind: "shrineCaptured", team: 1, atSeconds: 500 },
        ],
      }),
      match({ winner: false, objectives: [{ kind: "curse", team: 1, atSeconds: 400 }] }),
      match({ objectives: [{ kind: "townCaptured", team: null, atSeconds: 100 }] }),
    ]);
    expect(flow.firstObjective.yours).toEqual({ games: 1, wins: 1 });
    expect(flow.firstObjective.theirs).toEqual({ games: 1, wins: 0 });
  });

  test("the first fort lost by the enemy counts as yours", () => {
    const flow = computeGameFlow([
      match({
        structures: [
          { team: 1, atSeconds: 50, structureType: "tower" },
          { team: 1, atSeconds: 700, structureType: "bastion" },
          { team: 0, atSeconds: 800, structureType: "bastion" },
        ],
      }),
      match({ winner: false, structures: [{ team: 0, atSeconds: 650, structureType: "bastion" }] }),
    ]);
    expect(flow.firstFort.yours).toEqual({ games: 1, wins: 1 });
    expect(flow.firstFort.theirs).toEqual({ games: 1, wins: 0 });
  });
});

describe("computeGameFlow: duration and deaths", () => {
  test("buckets games by length with a half-open last bucket", () => {
    const flow = computeGameFlow([
      match({ durationSeconds: 899 }),
      match({ durationSeconds: 900, winner: false }),
      match({ durationSeconds: 2400 }),
    ]);
    expect(flow.duration.map((b) => [b.minSeconds, b.maxSeconds, b.sample.games])).toEqual([
      [0, 900, 1],
      [900, 1200, 1],
      [1200, 1500, 0],
      [1500, null, 1],
    ]);
  });

  test("averages late deaths and pre-objective deaths per game in wins vs losses", () => {
    const flow = computeGameFlow([
      match({ subjectDeaths: [300, 1250], objectives: [{ kind: "curse", team: 0, atSeconds: 320 }] }),
      match({
        winner: false,
        subjectDeaths: [1210, 1400, 1500],
        objectives: [{ kind: "curse", team: 1, atSeconds: 1420 }],
      }),
      match({ winner: false, subjectDeaths: [1300] }),
    ]);
    expect(flow.lateDeaths).toEqual({ perGameInWins: 1, perGameInLosses: 2, winsSample: 1, lossesSample: 2 });
    // The game without any major objective is left out of the pre-objective metric.
    expect(flow.preObjectiveDeaths).toEqual({ perGameInWins: 1, perGameInLosses: 1, winsSample: 1, lossesSample: 1 });
  });
});
