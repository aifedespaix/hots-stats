import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { daemonIngestErrors, db, users } from "@hots-stats/db";
import { daemonErrorReportInputSchema } from "@hots-stats/shared-types";
import { eq, inArray } from "drizzle-orm";
import { createSessionToken, SESSION_COOKIE_NAME } from "../lib/session";
import { adminErrorsRoute } from "../routes/admin-errors";
import { listDaemonErrorsByFingerprint, recordDaemonError } from "./daemon-errors.service";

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
  });
});
