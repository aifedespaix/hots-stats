import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { alertDeliveries, daemonIngestErrors, db, errorAlertSnapshots, users } from "@hots-stats/db";
import { daemonErrorReportInputSchema } from "@hots-stats/shared-types";
import { eq, inArray, like } from "drizzle-orm";
import { LATEST_DAEMON_PROTOCOL_BUILD } from "../constants";
import { recordDaemonError } from "./daemon-errors.service";
import {
  type ErrorAlert,
  SPIKE_MIN_OCCURRENCES,
  detectFingerprintAlerts,
  detectNewBuildAlert,
  formatAlertMessage,
  runErrorAlertPass,
  webhookSender,
} from "./error-alerts.service";

const total = (key: string, occurrences: number) => ({
  key,
  occurrences,
  affectedUsers: 1,
  errorType: "parse",
  errorMessage: `boom ${key}`,
  baseBuild: 97771,
  daemonVersion: "1.0.80",
});

describe("detectFingerprintAlerts", () => {
  test("a key absent from the last pass is new", () => {
    const alerts = detectFingerprintAlerts([total("a", 3)], new Map());
    expect(alerts).toEqual([{ kind: "new-fingerprint", ...total("a", 3) }]);
  });

  test("a spike needs both the absolute and the relative growth", () => {
    const previous = new Map([
      ["small", 10],
      ["chronic", 10_000],
      ["takeoff", 100],
    ]);
    const alerts = detectFingerprintAlerts(
      [total("small", 10 + SPIKE_MIN_OCCURRENCES - 1), total("chronic", 10_500), total("takeoff", 200)],
      previous,
    );
    expect(alerts.map((a) => ("key" in a ? `${a.kind}:${a.key}` : a.kind))).toEqual(["spike:takeoff"]);
    expect(alerts[0]).toMatchObject({ previousOccurrences: 100, delta: 100 });
  });

  test("no growth, or a decrease after a purge, is quiet", () => {
    expect(detectFingerprintAlerts([total("a", 5), total("b", 1)], new Map([["a", 5], ["b", 900]]))).toEqual([]);
  });
});

describe("detectNewBuildAlert", () => {
  test("only above the daemon's newest decoder", () => {
    expect(detectNewBuildAlert(null)).toBeNull();
    expect(detectNewBuildAlert(LATEST_DAEMON_PROTOCOL_BUILD)).toBeNull();
    expect(detectNewBuildAlert(LATEST_DAEMON_PROTOCOL_BUILD + 1)).toEqual({
      kind: "new-build",
      latestSeenBaseBuild: LATEST_DAEMON_PROTOCOL_BUILD + 1,
      latestDaemonProtocolBuild: LATEST_DAEMON_PROTOCOL_BUILD,
    });
  });
});

describe("formatAlertMessage", () => {
  test("lists every kind, caps each list and ends with the admin link", () => {
    const alerts: ErrorAlert[] = [
      { kind: "new-build", latestSeenBaseBuild: 99000, latestDaemonProtocolBuild: 96477 },
      ...Array.from({ length: 12 }, (_, i) => ({ kind: "new-fingerprint" as const, ...total(`n${i}`, 1) })),
      { kind: "spike", ...total("s", 300), previousOccurrences: 100, delta: 200 },
    ];
    const message = formatAlertMessage(alerts, "https://app.example/admin/errors");
    expect(message).toContain("build 99000");
    expect(message).toContain("Nouvelles erreurs (12)");
    expect(message).toContain("... et 2 autre(s)");
    expect(message).toContain("+200 (100 -> 300)");
    expect(message.endsWith("https://app.example/admin/errors")).toBe(true);
    expect(message.length).toBeLessThanOrEqual(1900);
  });
});

describe("webhookSender", () => {
  test("posts a Slack/Discord compatible body and throws on a non-2xx answer", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: calls.length === 1 ? 204 : 500 });
    }) as unknown as typeof fetch;
    const send = webhookSender("https://hooks.example/x", fakeFetch);
    await send("hello", []);
    expect(calls[0]).toEqual({ url: "https://hooks.example/x", body: { text: "hello", content: "hello", alerts: [] } });
    await expect(send("again", [])).rejects.toThrow("500");
  });
});

// Integration tests against a real Postgres (see scripts/test-db-up.ts / the CI `test` job).
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("runErrorAlertPass (database)", () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const fp = (name: string) => `alert${runId}${name}`.padEnd(16, "0");
  let userId: string;
  const adminUrl = "https://app.example/admin/errors";
  const noNewBuild = async () => null;
  // Release alerts are covered by release-alerts.service.test.ts; keep these passes about errors.
  const releaseSignals = async () => ({ betas: [], outdated: { last24h: 0, previous24h: 0 } });

  async function report(name: string, occurrences = 1, daemonVersion = "1.0.80") {
    await recordDaemonError(
      userId,
      daemonErrorReportInputSchema.parse({
        replayHash: null,
        baseBuild: 97771,
        errorType: "parse",
        errorMessage: `alert test ${name}`,
        errorLog: null,
        parserVersion: "1.21",
        daemonVersion,
        fingerprint: fp(name),
        occurrences,
      }),
    );
  }

  /** The pass's alerts about this run's fingerprints only (the test DB holds other files' rows too). */
  function ours(alerts: readonly ErrorAlert[]): string[] {
    return alerts
      .flatMap((a) => ("key" in a && a.key.startsWith(`alert${runId}`) ? [`${a.kind}:${a.key}`] : []))
      .sort();
  }

  function recordingSender() {
    const sent: ErrorAlert[][] = [];
    return {
      sent,
      send: async (_message: string, alerts: readonly ErrorAlert[]) => {
        sent.push([...alerts]);
      },
    };
  }

  beforeAll(async () => {
    const [user] = await db
      .insert(users)
      .values({ displayName: `alert-test-${runId}` })
      .returning({ id: users.id });
    userId = user!.id;
    // Start from "this job has never run" so the baseline behaviour is exercised.
    await db.delete(alertDeliveries).where(eq(alertDeliveries.key, "baseline"));
  });

  afterAll(async () => {
    await db.delete(daemonIngestErrors).where(eq(daemonIngestErrors.userId, userId));
    await db.delete(errorAlertSnapshots).where(like(errorAlertSnapshots.key, `alert${runId}%`));
    await db.delete(alertDeliveries).where(inArray(alertDeliveries.key, ["new-build:987654321"]));
    await db.delete(users).where(eq(users.id, userId));
  });

  test("the first pass records the existing errors as a baseline without notifying them", async () => {
    await report("a", 3);
    const { sent, send } = recordingSender();
    const result = await runErrorAlertPass({ send, adminUrl, latestSeenBaseBuild: noNewBuild, releaseSignals });
    expect(result.status).toBe("baseline");
    expect(sent).toEqual([]);
    const [snapshot] = await db.select().from(errorAlertSnapshots).where(eq(errorAlertSnapshots.key, fp("a")));
    expect(snapshot?.occurrences).toBe(3);
  });

  test("then notifies new fingerprints and spikes, once", async () => {
    await report("b", 1);
    await report("a", 120);
    const first = recordingSender();
    const result = await runErrorAlertPass({ send: first.send, adminUrl, latestSeenBaseBuild: noNewBuild, releaseSignals });
    expect(result.status).toBe("sent");
    expect(first.sent).toHaveLength(1);
    expect(ours(first.sent[0]!)).toEqual([`new-fingerprint:${fp("b")}`, `spike:${fp("a")}`]);
    const spike = first.sent[0]!.find((a) => a.kind === "spike" && a.key === fp("a"));
    expect(spike).toMatchObject({ previousOccurrences: 3, delta: 120, occurrences: 123 });

    const again = recordingSender();
    await runErrorAlertPass({ send: again.send, adminUrl, latestSeenBaseBuild: noNewBuild, releaseSignals });
    expect(again.sent.flatMap(ours)).toEqual([]);
  });

  test("a failed delivery advances nothing: the alert comes back at the next pass", async () => {
    await report("c", 2);
    const failing = await runErrorAlertPass({
      send: async () => {
        throw new Error("webhook down");
      },
      adminUrl,
      latestSeenBaseBuild: noNewBuild,
      releaseSignals,
    });
    expect(failing.status).toBe("failed");
    expect(ours(failing.alerts)).toEqual([`new-fingerprint:${fp("c")}`]);

    const retry = recordingSender();
    await runErrorAlertPass({ send: retry.send, adminUrl, latestSeenBaseBuild: noNewBuild, releaseSignals });
    expect(retry.sent.flatMap(ours)).toEqual([`new-fingerprint:${fp("c")}`]);
  });

  test("a build above the daemon's newest decoder is notified once per build", async () => {
    const build = async () => 987654321;
    const first = recordingSender();
    await runErrorAlertPass({ send: first.send, adminUrl, latestSeenBaseBuild: build, releaseSignals });
    expect(first.sent.flat().filter((a) => a.kind === "new-build")).toEqual([
      { kind: "new-build", latestSeenBaseBuild: 987654321, latestDaemonProtocolBuild: LATEST_DAEMON_PROTOCOL_BUILD },
    ]);
    const [delivery] = await db.select().from(alertDeliveries).where(eq(alertDeliveries.key, "new-build:987654321"));
    expect(delivery).toBeDefined();

    const again = recordingSender();
    const result = await runErrorAlertPass({ send: again.send, adminUrl, latestSeenBaseBuild: build, releaseSignals });
    expect(again.sent.flat().filter((a) => a.kind === "new-build")).toEqual([]);
    expect(result.status).toBe("nothing");
  });
});
