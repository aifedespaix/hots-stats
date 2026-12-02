import { describe, expect, test } from "bun:test";
import {
  PROMOTION_MAX_OCCURRENCE_RATIO,
  PROMOTION_MIN_BETA_PLAYERS,
  PROMOTION_MIN_EXPOSURE_HOURS,
  PROMOTION_MIN_OCCURRENCES_FOR_RATIO,
} from "../constants";
import { type ReleaseGateInput, evaluatePromotion, perActivePlayer } from "./release-gate";

function input(overrides: {
  beta?: Partial<ReleaseGateInput["beta"]>;
  stable?: Partial<ReleaseGateInput["stable"]>;
  newSignatures?: ReleaseGateInput["newSignatures"];
} = {}): ReleaseGateInput {
  const beta = {
    daemonVersion: "1.0.75",
    activePlayers: 5,
    occurrences: 10,
    occurrencesPerActivePlayer: 2,
    players: 5,
    exposureHours: PROMOTION_MIN_EXPOSURE_HOURS + 1,
    firstSeenAt: "2026-11-20T00:00:00.000Z",
    retracted: false,
    ...overrides.beta,
  };
  const stable = {
    daemonVersion: "1.0.74",
    activePlayers: 50,
    occurrences: 100,
    occurrencesPerActivePlayer: 2,
    ...overrides.stable,
  };
  return { beta, stable, newSignatures: overrides.newSignatures ?? [] };
}

const signature = {
  signature: "parse|boom #",
  errorType: "parse",
  errorMessage: "boom 3",
  occurrences: 4,
  affectedPlayers: 2,
  firstOccurredAt: "2026-11-21T00:00:00.000Z",
};

const checks = (verdict: ReturnType<typeof evaluatePromotion>) => verdict.failures.map((f) => f.check);

describe("evaluatePromotion", () => {
  test("a beta that ran long enough, on enough players, without regression is promotable", () => {
    const verdict = evaluatePromotion(input());
    expect(verdict.promotable).toBe(true);
    expect(verdict.failures).toEqual([]);
    expect(verdict.occurrenceRatio).toBe(1);
  });

  test("too short an exposure, or never seen, blocks", () => {
    expect(checks(evaluatePromotion(input({ beta: { exposureHours: PROMOTION_MIN_EXPOSURE_HOURS - 1 } })))).toEqual([
      "exposure",
    ]);
    expect(checks(evaluatePromotion(input({ beta: { exposureHours: null, firstSeenAt: null } })))).toEqual(["exposure"]);
  });

  test("too few beta players blocks", () => {
    const verdict = evaluatePromotion(input({ beta: { players: PROMOTION_MIN_BETA_PLAYERS - 1 } }));
    expect(checks(verdict)).toEqual(["beta-players"]);
    expect(verdict.failures[0]!.message).toContain(`minimum ${PROMOTION_MIN_BETA_PLAYERS}`);
  });

  test("a new error signature blocks and is named in the message", () => {
    const verdict = evaluatePromotion(input({ newSignatures: [signature] }));
    expect(checks(verdict)).toEqual(["new-signatures"]);
    expect(verdict.failures[0]!.message).toContain("boom 3");
  });

  test("a retracted beta is never promotable", () => {
    expect(checks(evaluatePromotion(input({ beta: { retracted: true } })))).toEqual(["retracted"]);
  });

  test("more errors per active player than the stable, beyond the ratio, blocks", () => {
    const occurrences = PROMOTION_MIN_OCCURRENCES_FOR_RATIO * 2;
    const worse = input({
      beta: { occurrences, occurrencesPerActivePlayer: 2 * (PROMOTION_MAX_OCCURRENCE_RATIO + 0.1) },
    });
    expect(checks(evaluatePromotion(worse))).toEqual(["occurrence-ratio"]);

    const within = input({ beta: { occurrences, occurrencesPerActivePlayer: 2 * PROMOTION_MAX_OCCURRENCE_RATIO } });
    expect(evaluatePromotion(within).promotable).toBe(true);
  });

  test("below the occurrence floor, the ratio is only a warning", () => {
    const verdict = evaluatePromotion(
      input({ beta: { occurrences: PROMOTION_MIN_OCCURRENCES_FOR_RATIO - 1, occurrencesPerActivePlayer: 100 } }),
    );
    expect(verdict.promotable).toBe(true);
    expect(verdict.warnings.join(" ")).toContain(`sous ${PROMOTION_MIN_OCCURRENCES_FOR_RATIO}`);
  });

  test("errors on the beta while the stable reports none is a regression; no stable player is a warning", () => {
    const occurrences = PROMOTION_MIN_OCCURRENCES_FOR_RATIO;
    const clean = input({ beta: { occurrences, occurrencesPerActivePlayer: 4 }, stable: { occurrencesPerActivePlayer: 0 } });
    expect(checks(evaluatePromotion(clean))).toEqual(["occurrence-ratio"]);

    const unknown = input({
      beta: { occurrences, occurrencesPerActivePlayer: 4 },
      stable: { activePlayers: 0, occurrencesPerActivePlayer: null },
    });
    const verdict = evaluatePromotion(unknown);
    expect(verdict.promotable).toBe(true);
    expect(verdict.warnings.join(" ")).toContain("non comparable");
  });

  test("lists every failing check at once", () => {
    const verdict = evaluatePromotion(
      input({ beta: { players: 0, exposureHours: 1, retracted: true }, newSignatures: [signature] }),
    );
    expect(checks(verdict).sort()).toEqual(["beta-players", "exposure", "new-signatures", "retracted"]);
  });
});

describe("perActivePlayer", () => {
  test("null without players", () => {
    expect(perActivePlayer(5, 0)).toBeNull();
    expect(perActivePlayer(6, 3)).toBe(2);
  });
});
