import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  alertDeliveries,
  daemonIngestErrors,
  daemonOutdatedResponses,
  daemonVersionSightings,
  db,
  personalAccessTokens,
  users,
} from "@hots-stats/db";
import { daemonErrorReportInputSchema } from "@hots-stats/shared-types";
import { eq, inArray, like, or } from "drizzle-orm";
import { Hono } from "hono";
import {
  OUTDATED_SPIKE_MIN_RESPONSES,
  PROMOTION_MIN_EXPOSURE_HOURS,
  STALE_BETA_DAYS,
} from "../constants";
import { hashToken } from "../lib/tokens";
import { internalReleasesRoute } from "../routes/internal-releases";
import { internalRoute } from "../routes/internal";
import { recordDaemonError } from "./daemon-errors.service";
import { cancelRetraction, retractDaemonVersion } from "./daemon-fleet.service";
import {
  type ErrorAlert,
  type ReleaseSignals,
  deliveryKey,
  detectReleaseAlerts,
  runErrorAlertPass,
} from "./error-alerts.service";
import { compareReleases, getCurrentBetas } from "./release-gate.service";

const DAY = 24 * 60 * 60 * 1000;

describe("detectReleaseAlerts", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const signature = {
    signature: "runtime|crash #",
    errorType: "runtime",
    errorMessage: "crash 1",
    occurrences: 2,
    affectedPlayers: 1,
    firstOccurredAt: now.toISOString(),
  };
  const signals = (overrides: Partial<ReleaseSignals> = {}): ReleaseSignals => ({
    betas: [],
    outdated: { last24h: 0, previous24h: 0 },
    ...overrides,
  });

  test("every new signature of every beta, but only the newest beta can be stale", () => {
    const alerts = detectReleaseAlerts(
      signals({
        betas: [
          { daemonVersion: "1.0.76", firstSeenAt: new Date(now.getTime() - 2 * DAY), players: 2, newSignatures: [signature] },
          { daemonVersion: "1.0.75", firstSeenAt: new Date(now.getTime() - 40 * DAY), players: 9, newSignatures: [signature] },
        ],
      }),
      now,
    );
    expect(alerts.map((a) => a.kind)).toEqual(["beta-new-signature", "beta-new-signature"]);
    expect(new Set(alerts.map(deliveryKey)).size).toBe(2);

    const stale = detectReleaseAlerts(
      signals({
        betas: [
          { daemonVersion: "1.0.76", firstSeenAt: new Date(now.getTime() - (STALE_BETA_DAYS + 1) * DAY), players: 2, newSignatures: [] },
        ],
      }),
      now,
    );
    expect(stale).toEqual([
      { kind: "stale-beta", daemonVersion: "1.0.76", firstSeenAt: stale[0]!.kind === "stale-beta" ? stale[0]!.firstSeenAt : "", days: STALE_BETA_DAYS + 1, players: 2 },
    ]);
    expect(deliveryKey(stale[0]!)).toBe("stale-beta:1.0.76");
  });

  test("a 426 rise needs both the floor and the ratio, and is keyed per UTC day", () => {
    const min = OUTDATED_SPIKE_MIN_RESPONSES;
    expect(detectReleaseAlerts(signals({ outdated: { last24h: min - 1, previous24h: 0 } }), now)).toEqual([]);
    expect(detectReleaseAlerts(signals({ outdated: { last24h: min, previous24h: min } }), now)).toEqual([]);
    const [rise] = detectReleaseAlerts(signals({ outdated: { last24h: 2 * min, previous24h: min } }), now);
    expect(rise).toEqual({ kind: "outdated-spike", day: "2026-12-02", last24h: 2 * min, previous24h: min });
    expect(deliveryKey(rise!)).toBe("outdated-spike:2026-12-02");
  });
});

// Real-Postgres tests (see replay-ingest.service.test.ts). Skipped without DATABASE_URL.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("release gate and release alerts (database)", () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const minor = Number.parseInt(runId, 16) % 100_000;
  // Higher than any other test file's versions, so this beta is "the newest beta" here.
  const stable = `990.${minor}.1`;
  const beta = `990.${minor}.2`;
  const userIds: string[] = [];
  const now = new Date();
  const futureNow = new Date(now.getTime() + (STALE_BETA_DAYS + 6) * DAY);

  async function player(name: string, sightings: { version: string; channel: string; firstSeenDaysAgo: number }[]) {
    const [user] = await db.insert(users).values({ displayName: `gate-${runId}-${name}` }).returning({ id: users.id });
    userIds.push(user!.id);
    const [token] = await db
      .insert(personalAccessTokens)
      .values({ userId: user!.id, name, tokenHash: hashToken(`hots_pat_gate_${runId}_${name}`) })
      .returning({ id: personalAccessTokens.id });
    for (const s of sightings) {
      await db.insert(daemonVersionSightings).values({
        tokenId: token!.id,
        userId: user!.id,
        daemonVersion: s.version,
        channel: s.channel,
        firstSeenAt: new Date(now.getTime() - s.firstSeenDaysAgo * DAY),
        lastSeenAt: now,
      });
    }
    return user!.id;
  }

  async function report(userId: string, daemonVersion: string, errorType: string, message: string, replay: string, occurrences = 1) {
    await recordDaemonError(
      userId,
      daemonErrorReportInputSchema.parse({
        replayHash: `${runId}${replay}`.padEnd(32, "0"),
        baseBuild: 97771,
        errorType,
        errorMessage: message,
        errorLog: null,
        parserVersion: "1.21",
        daemonVersion,
        fingerprint: `gate${runId}${replay}`.padEnd(16, "0"),
        occurrences,
      }),
    );
  }

  let betaPlayers: string[];

  beforeAll(async () => {
    const exposureDays = Math.ceil(PROMOTION_MIN_EXPOSURE_HOURS / 24) + 1;
    betaPlayers = [];
    for (const name of ["a", "b", "c"]) {
      betaPlayers.push(await player(name, [{ version: beta, channel: "beta", firstSeenDaysAgo: exposureDays }]));
    }
    const stablePlayer = await player("s", [{ version: stable, channel: "stable", firstSeenDaysAgo: 30 }]);
    await player("t", [{ version: stable, channel: "stable", firstSeenDaysAgo: 30 }]);

    // Known before the beta: same signature (digits normalised) on another replay is not new.
    await report(stablePlayer, stable, "parse", `known failure ${runId} after 3 tries`, "r1", 4);
    await report(betaPlayers[0]!, beta, "parse", `known failure ${runId} after 7 tries`, "r2", 2);
    // Introduced by the beta.
    await report(betaPlayers[1]!, beta, "runtime", `new crash ${runId}`, "r3", 5);
  });

  afterAll(async () => {
    await db.delete(daemonIngestErrors).where(inArray(daemonIngestErrors.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
    await db.delete(daemonOutdatedResponses).where(eq(daemonOutdatedResponses.daemonVersion, `${stable}-old`));
    await db
      .delete(alertDeliveries)
      .where(
        or(
          like(alertDeliveries.key, `%:${beta}%`),
          eq(alertDeliveries.key, `outdated-spike:${futureNow.toISOString().slice(0, 10)}`),
        ),
      );
    await cancelRetraction(beta);
  });

  test("compareReleases measures exposure, players, same-window rates and new signatures", async () => {
    const comparison = await compareReleases({ beta, stable, now });
    expect(comparison.beta).toMatchObject({
      daemonVersion: beta,
      players: 3,
      betaChannelPlayers: 3,
      activePlayers: 3,
      occurrences: 7,
      retracted: false,
    });
    expect(comparison.beta.exposureHours!).toBeGreaterThan(PROMOTION_MIN_EXPOSURE_HOURS);
    expect(comparison.stable).toMatchObject({ daemonVersion: stable, activePlayers: 2, occurrences: 4, occurrencesPerActivePlayer: 2 });
    expect(comparison.newSignatures.map((s) => [s.errorType, s.errorMessage, s.occurrences, s.affectedPlayers])).toEqual([
      ["runtime", `new crash ${runId}`, 5, 1],
    ]);
    expect(comparison.verdict.promotable).toBe(false);
    expect(comparison.verdict.failures.map((f) => f.check)).toEqual(["new-signatures"]);
  });

  test("a retracted beta is reported as such and never promotable", async () => {
    await retractDaemonVersion(beta, "test", null);
    const comparison = await compareReleases({ beta, stable, now });
    expect(comparison.beta.retracted).toBe(true);
    expect(comparison.verdict.failures.map((f) => f.check)).toContain("retracted");
    expect((await getCurrentBetas()).map((b) => b.daemonVersion)).not.toContain(beta);
    await cancelRetraction(beta);
  });

  test("the fleet says which releases are in beta: newest first, never one a stable daemon runs", async () => {
    const betas = await getCurrentBetas();
    expect(betas[0]).toMatchObject({ daemonVersion: beta, players: 3 });
    expect(betas.map((b) => b.daemonVersion)).not.toContain(stable);
  });

  test("GET /_internal/releases/compare takes the read-only secret; the rest of /_internal does not", async () => {
    const readOnly = "ro-secret-for-tests-at-least-32-characters";
    const previous = process.env.INTERNAL_READONLY_SECRET;
    const { env } = await import("../lib/env");
    (env as { INTERNAL_READONLY_SECRET?: string }).INTERNAL_READONLY_SECRET = readOnly;
    try {
      const app = new Hono().route("/_internal/releases", internalReleasesRoute).route("/_internal", internalRoute);
      const get = (path: string, secret: string) => app.request(path, { headers: { Authorization: `Bearer ${secret}` } });

      const ok = await get(`/_internal/releases/compare?beta=v${beta}&stable=${stable}`, readOnly);
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { verdict: { promotable: boolean } }).verdict.promotable).toBe(false);
      expect((await get("/_internal/releases/retractions", readOnly)).status).toBe(200);
      expect((await get(`/_internal/releases/compare?beta=${beta}&stable=${stable}`, env.CLAUDE_INTERNAL_SECRET)).status).toBe(200);
      expect((await get(`/_internal/releases/compare?beta=${beta}&stable=${stable}`, "nope")).status).toBe(401);
      expect((await get(`/_internal/releases/compare?beta=dev&stable=${stable}`, readOnly)).status).toBe(400);
      // The read-only secret opens nothing else, and never a write.
      expect((await get("/_internal/errors", readOnly)).status).toBe(401);
      const post = await app.request("/_internal/releases/compare", {
        method: "POST",
        headers: { Authorization: `Bearer ${readOnly}` },
      });
      expect(post.status).toBe(401);
    } finally {
      (env as { INTERNAL_READONLY_SECRET?: string }).INTERNAL_READONLY_SECRET = previous;
    }
  });

  describe("error-alert pass", () => {
    const adminUrl = "https://app.example/admin/errors";
    const noNewBuild = async () => null;
    const ours = (alerts: readonly ErrorAlert[]) =>
      alerts
        .flatMap((a) =>
          (a.kind === "beta-new-signature" || a.kind === "stale-beta") && a.daemonVersion === beta
            ? [a.kind === "beta-new-signature" ? `${a.kind}:${a.errorMessage}` : a.kind]
            : a.kind === "outdated-spike" && a.day === futureNow.toISOString().slice(0, 10)
              ? [a.kind]
              : [],
        )
        .sort();
    const recorder = () => {
      const sent: ErrorAlert[] = [];
      return { sent, send: async (_m: string, alerts: readonly ErrorAlert[]) => void sent.push(...alerts) };
    };

    test("baseline: what the beta already introduced is recorded silently; staleness and a 426 rise are sent", async () => {
      await db.delete(alertDeliveries).where(eq(alertDeliveries.key, "baseline"));
      for (let h = 1; h <= 3; h++) {
        await db.insert(daemonOutdatedResponses).values({
          hour: new Date(Math.floor((futureNow.getTime() - h * 60 * 60 * 1000) / 3_600_000) * 3_600_000),
          daemonVersion: `${stable}-old`,
          count: OUTDATED_SPIKE_MIN_RESPONSES,
        });
      }
      const first = recorder();
      const result = await runErrorAlertPass({ send: first.send, adminUrl, latestSeenBaseBuild: noNewBuild, now: futureNow });
      expect(result.status).toBe("sent");
      expect(ours(first.sent)).toEqual(["outdated-spike", "stale-beta"]);
      expect(first.sent.find((a) => a.kind === "outdated-spike")).toMatchObject({ last24h: 3 * OUTDATED_SPIKE_MIN_RESPONSES });

      const again = recorder();
      await runErrorAlertPass({ send: again.send, adminUrl, latestSeenBaseBuild: noNewBuild, now: futureNow });
      expect(ours(again.sent)).toEqual([]);
    });

    test("a signature the beta introduces later is sent once, and retried after a failed delivery", async () => {
      await report(betaPlayers[2]!, beta, "runtime", `another crash ${runId}`, "r4", 1);
      const failing = await runErrorAlertPass({
        send: async () => {
          throw new Error("webhook down");
        },
        adminUrl,
        latestSeenBaseBuild: noNewBuild,
        now: futureNow,
      });
      expect(failing.status).toBe("failed");
      expect(ours(failing.alerts)).toEqual([`beta-new-signature:another crash ${runId}`]);

      const retry = recorder();
      await runErrorAlertPass({ send: retry.send, adminUrl, latestSeenBaseBuild: noNewBuild, now: futureNow });
      expect(ours(retry.sent)).toEqual([`beta-new-signature:another crash ${runId}`]);

      const quiet = recorder();
      await runErrorAlertPass({ send: quiet.send, adminUrl, latestSeenBaseBuild: noNewBuild, now: futureNow });
      expect(ours(quiet.sent)).toEqual([]);
    });
  });
});
