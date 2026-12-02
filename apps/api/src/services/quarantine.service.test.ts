import { afterAll, describe, expect, test } from "bun:test";
import { db, rawReplaysQuarantine } from "@hots-stats/db";
import { asc, eq } from "drizzle-orm";
import { PROCESSED_QUARANTINE_RETENTION_DAYS, purgeProcessedQuarantine } from "./quarantine.service";

// Real-Postgres tests (see replay-ingest.service.test.ts). Skipped without DATABASE_URL.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("quarantine retention (database)", () => {
  const runId = crypto.randomUUID().replaceAll("-", "").slice(0, 6);
  // A build no real replay has, so every row looked at is this test's own.
  const build = 1_500_000_000 + Number.parseInt(runId, 16);
  const now = new Date("2026-12-02T12:00:00.000Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  afterAll(async () => {
    await db.delete(rawReplaysQuarantine).where(eq(rawReplaysQuarantine.baseBuild, build));
  });

  const remaining = async () =>
    (
      await db
        .select({ label: rawReplaysQuarantine.rawPayload })
        .from(rawReplaysQuarantine)
        .where(eq(rawReplaysQuarantine.baseBuild, build))
        .orderBy(asc(rawReplaysQuarantine.receivedAt))
    ).map((row) => (row.label as { label: string }).label);

  test("purges only rows processed more than 30 days ago; pending and failed rows are untouchable", async () => {
    expect(PROCESSED_QUARANTINE_RETENTION_DAYS).toBe(30);
    const rows: { label: string; status: "pending" | "processed" | "failed"; age: number; processedAge: number | null }[] = [
      { label: "processed-old", status: "processed", age: 400, processedAge: 31 },
      { label: "processed-recent", status: "processed", age: 400, processedAge: 29 },
      { label: "processed-no-date", status: "processed", age: 399, processedAge: null },
      { label: "pending-ancient", status: "pending", age: 398, processedAge: null },
      // markQuarantineFailed sets processedAt too: an old failure must still survive.
      { label: "failed-ancient", status: "failed", age: 397, processedAge: 300 },
    ];
    await db.insert(rawReplaysQuarantine).values(
      rows.map((row) => ({
        baseBuild: build,
        rawPayload: { label: row.label },
        uploadedByUserId: null,
        status: row.status,
        receivedAt: daysAgo(row.age),
        processedAt: row.processedAge === null ? null : daysAgo(row.processedAge),
      })),
    );

    expect(await purgeProcessedQuarantine(now)).toBeGreaterThanOrEqual(1);
    expect(await remaining()).toEqual(["processed-recent", "processed-no-date", "pending-ancient", "failed-ancient"]);

    // Idempotent, and the 29-day-old processed row goes once it crosses the cutoff.
    await purgeProcessedQuarantine(now);
    expect(await remaining()).toHaveLength(4);
    await purgeProcessedQuarantine(daysAgo(-2));
    expect(await remaining()).toEqual(["processed-no-date", "pending-ancient", "failed-ancient"]);
  });
});
