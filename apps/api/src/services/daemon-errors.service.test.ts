import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { daemonIngestErrors, db, users } from "@hots-stats/db";
import { daemonErrorReportInputSchema } from "@hots-stats/shared-types";
import { eq, inArray } from "drizzle-orm";
import { LATEST_DAEMON_PROTOCOL_BUILD } from "../constants";
import { createSessionToken, SESSION_COOKIE_NAME } from "../lib/session";
import { adminErrorsRoute } from "../routes/admin-errors";
import {
  RESOLVED_DAEMON_ERROR_RETENTION_DAYS,
  compareDaemonVersionsDesc,
  getDaemonErrorVersionBreakdown,
  listDaemonErrorsByFingerprint,
  purgeResolvedDaemonErrors,
  recordDaemonError,
} from "./daemon-errors.service";
import { getLatestSeenBaseBuild } from "./ingested-builds.service";

// Real-Postgres tests (see replay-ingest.service.test.ts). Skipped without DATABASE_URL.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("daemon error aggregation (database)", () => {
  const runId = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const fp = (tag: string) => `${runId}${tag}`.padEnd(32, "0");
  const userIds: string[] = [];
  let userA = "";
  let userB = "";
  let adminId = "";

  const report = (over: Record<string, unknown>) =>
    daemonErrorReportInputSchema.parse({
      replayHash: null,
      baseBuild: null,
      errorType: "runtime",
      errorMessage: `boom ${runId}`,
      errorLog: null,
      parserVersion: "1.20",
      daemonVersion: "1.0.69",
      heroprotocolVersion: "2.55.15.96477",
      ...over,
    });

  const rowsFor = (userId: string) => db.select().from(daemonIngestErrors).where(eq(daemonIngestErrors.userId, userId));

  async function createUser(label: string, role: "user" | "admin" = "user"): Promise<string> {
    const [user] = await db
      .insert(users)
      .values({ displayName: `errors-test-${label}-${runId}`, role })
      .returning({ id: users.id });
    userIds.push(user!.id);
    return user!.id;
  }

  beforeAll(async () => {
    userA = await createUser("a");
    userB = await createUser("b");
    adminId = await createUser("admin", "admin");
  });

  afterAll(async () => {
    if (userIds.length > 0) {
      await db.delete(daemonIngestErrors).where(inArray(daemonIngestErrors.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  });

  test("repeats of one fingerprint are one row: occurrences summed, first seen kept, newest versions", async () => {
    await recordDaemonError(userA, report({ fingerprint: fp("same"), occurrences: 3, daemonVersion: "1.0.68" }));
    const [first] = await rowsFor(userA);
    await Bun.sleep(5);
    await recordDaemonError(userA, report({ fingerprint: fp("same"), occurrences: 4, daemonVersion: "1.0.70", parserVersion: "1.21" }));
    // A second, not-yet-updated machine of the same user must not roll the versions back.
    await recordDaemonError(userA, report({ fingerprint: fp("same"), daemonVersion: "1.0.9", parserVersion: "1.3" }));

    const rows = await rowsFor(userA);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.occurrenceCount).toBe(8);
    expect(row.firstOccurredAt.getTime()).toBe(first!.firstOccurredAt.getTime());
    expect(row.lastOccurredAt.getTime()).toBeGreaterThan(first!.lastOccurredAt.getTime());
    expect(row.daemonVersion).toBe("1.0.70");
    expect(row.parserVersion).toBe("1.21");
  });

  test("one replay failing two different ways keeps two rows; a resolved row reopens", async () => {
    const replayHash = `${runId}`.padEnd(64, "a");
    await recordDaemonError(userB, report({ errorType: "parse", replayHash, fingerprint: fp("p1"), errorMessage: "x" }));
    await recordDaemonError(userB, report({ errorType: "server", replayHash, fingerprint: fp("p2"), errorMessage: "y" }));
    expect(await rowsFor(userB)).toHaveLength(2);

    await db.update(daemonIngestErrors).set({ status: "resolved", resolvedAt: new Date() }).where(eq(daemonIngestErrors.userId, userB));
    await recordDaemonError(userB, report({ errorType: "parse", replayHash, fingerprint: fp("p1"), errorMessage: "x" }));
    const reopened = (await rowsFor(userB)).filter((r) => r.status === "open");
    expect(reopened.map((r) => r.fingerprint)).toEqual([fp("p1")]);
    expect(reopened[0]!.occurrenceCount).toBe(2);
  });

  test("a legacy report without fingerprint still dedups on (user, replay)", async () => {
    const replayHash = `${runId}`.padEnd(64, "b");
    await recordDaemonError(userB, report({ errorType: "validation", replayHash }));
    await recordDaemonError(userB, report({ errorType: "validation", replayHash, occurrences: 2 }));
    const legacy = (await rowsFor(userB)).filter((r) => r.replayHash === replayHash);
    expect(legacy).toHaveLength(1);
    expect(legacy[0]!.occurrenceCount).toBe(3);
  });

  test("the admin list aggregates one fingerprint across users, filters by type and sorts", async () => {
    await recordDaemonError(userB, report({ fingerprint: fp("same"), occurrences: 10 }));
    const mine = (rows: Awaited<ReturnType<typeof listDaemonErrorsByFingerprint>>) =>
      rows.filter((r) => r.key.startsWith(runId) || r.errorMessage.includes(runId) || ["x", "y"].includes(r.errorMessage));

    const byOccurrences = mine(await listDaemonErrorsByFingerprint({ sort: "occurrences", limit: 500 }));
    const same = byOccurrences.find((r) => r.key === fp("same"))!;
    expect(same).toMatchObject({ occurrences: 18, affectedUsers: 2, daemonVersion: "1.0.69" });
    expect(same.ids).toHaveLength(2);
    const counts = byOccurrences.map((r) => r.occurrences);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));

    const parseOnly = await listDaemonErrorsByFingerprint({ errorType: "parse", sort: "lastSeen", limit: 500 });
    expect(parseOnly.every((r) => r.errorType === "parse")).toBe(true);
    expect(parseOnly.some((r) => r.key === fp("p1"))).toBe(true);
  });

  test("purge deletes only errors resolved more than 90 days ago", async () => {
    expect(RESOLVED_DAEMON_ERROR_RETENTION_DAYS).toBe(90);
    const userC = await createUser("c");
    const now = new Date("2026-12-02T12:00:00.000Z");
    const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const seed = async (tag: string, status: "open" | "resolved", resolvedAt: Date | null, lastOccurredAt: Date) => {
      await recordDaemonError(userC, report({ fingerprint: fp(tag) }));
      await db
        .update(daemonIngestErrors)
        .set({ status, resolvedAt, lastOccurredAt, firstOccurredAt: lastOccurredAt })
        .where(eq(daemonIngestErrors.fingerprint, fp(tag)));
    };
    await seed("old-resolved", "resolved", daysAgo(91), daysAgo(200));
    await seed("recent-resolved", "resolved", daysAgo(89), daysAgo(200));
    // Open errors are kept whatever their age.
    await seed("old-open", "open", null, daysAgo(365));

    expect(await purgeResolvedDaemonErrors(now)).toBeGreaterThanOrEqual(1);
    const left = (await rowsFor(userC)).map((r) => r.fingerprint).sort();
    expect(left).toEqual([fp("old-open"), fp("recent-resolved")].sort());

    // Idempotent, and the 89-day-old row goes once it crosses the cutoff.
    expect((await rowsFor(userC)).length).toBe(2);
    await purgeResolvedDaemonErrors(daysAgo(-2));
    expect((await rowsFor(userC)).map((r) => r.fingerprint)).toEqual([fp("old-open")]);
  });

  test("GET /admin/errors is admin-only", async () => {
    const get = async (userId: string) =>
      adminErrorsRoute.request("/?errorType=runtime&sort=occurrences", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken(userId)}` },
      });
    expect((await get(userA)).status).toBe(403);
    const response = await get(adminId);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { errors: { key: string; errorType: string }[] };
    expect(body.errors.some((e) => e.key === fp("same"))).toBe(true);
    expect(body.errors.every((e) => e.errorType === "runtime")).toBe(true);
    expect((await adminErrorsRoute.request("/?errorType=nope")).status).toBe(401);

    const decoders = async (userId: string) =>
      adminErrorsRoute.request("/decoders", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken(userId)}` },
      });
    expect((await decoders(userA)).status).toBe(403);
    const overview = await decoders(adminId);
    expect(overview.status).toBe(200);
    const decodersBody = (await overview.json()) as { fallbackBuilds: unknown[]; unknownProvenanceMatches: number };
    expect(Array.isArray(decodersBody.fallbackBuilds)).toBe(true);
    expect(typeof decodersBody.unknownProvenanceMatches).toBe("number");

    const newBuild = async (userId: string) =>
      adminErrorsRoute.request("/new-build", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken(userId)}` },
      });
    expect((await newBuild(userA)).status).toBe(403);
    const alertResponse = await newBuild(adminId);
    expect(alertResponse.status).toBe(200);
    const alert = (await alertResponse.json()) as Record<string, unknown>;
    const latestSeen = await getLatestSeenBaseBuild();
    expect(alert).toEqual({
      latestSeenBaseBuild: latestSeen,
      latestDaemonProtocolBuild: LATEST_DAEMON_PROTOCOL_BUILD,
      ahead: latestSeen !== null && latestSeen > LATEST_DAEMON_PROTOCOL_BUILD,
      fallbackMatchCount: expect.any(Number),
      unknownProvenanceMatchCount: expect.any(Number),
    });
  });

  test("errors are broken down per daemon release, with the fingerprints each one reported first", async () => {
    // Versions unique to this run (the breakdown is global), far above any real release.
    const minor = Number.parseInt(runId.slice(0, 6), 16);
    const older = `900.${minor}.1`;
    const newer = `900.${minor}.2`;
    const userV = await createUser("versions");
    await recordDaemonError(userV, report({ fingerprint: fp("v-old"), daemonVersion: older, occurrences: 2 }));
    await recordDaemonError(userV, report({ fingerprint: fp("v-old"), daemonVersion: newer, occurrences: 3 }));
    await recordDaemonError(userV, report({ fingerprint: fp("v-new"), daemonVersion: newer, occurrences: 1 }));

    const breakdown = await getDaemonErrorVersionBreakdown(500);
    const olderIndex = breakdown.findIndex((row) => row.daemonVersion === older);
    const newerIndex = breakdown.findIndex((row) => row.daemonVersion === newer);
    expect(newerIndex).toBeGreaterThanOrEqual(0);
    expect(newerIndex).toBeLessThan(olderIndex);
    expect(breakdown[olderIndex]).toMatchObject({ fingerprints: 1, newFingerprints: 1, occurrences: 2, affectedUsers: 1 });
    expect(breakdown[newerIndex]).toMatchObject({
      fingerprints: 2,
      openFingerprints: 2,
      newFingerprints: 1,
      occurrences: 4,
      affectedUsers: 1,
    });

    const get = async (userId: string) =>
      adminErrorsRoute.request("/versions", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken(userId)}` },
      });
    expect((await get(userA)).status).toBe(403);
    const response = await get(adminId);
    expect(response.status).toBe(200);
    expect(Array.isArray(((await response.json()) as { versions: unknown[] }).versions)).toBe(true);
  });
});

describe("compareDaemonVersionsDesc", () => {
  test("newest numeric release first, non-numeric versions last", () => {
    expect(["1.0.9", "unknown", "1.0.10", "1.1.0", "0.0.0-dev.abc"].sort(compareDaemonVersionsDesc)).toEqual([
      "1.1.0",
      "1.0.10",
      "1.0.9",
      "0.0.0-dev.abc",
      "unknown",
    ]);
  });
});
