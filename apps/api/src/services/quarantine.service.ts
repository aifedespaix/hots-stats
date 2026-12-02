import { db, knownBuilds, rawReplaysQuarantine } from "@hots-stats/db";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";

/** Inserts a raw ingestion payload for a build we don't have an adapter for yet -- see `raw_replays_quarantine`. */
export async function quarantineRawReplay(params: {
  baseBuild: number;
  rawPayload: unknown;
  uploadedByUserId: string;
}) {
  await db.insert(rawReplaysQuarantine).values({
    baseBuild: params.baseBuild,
    rawPayload: params.rawPayload,
    uploadedByUserId: params.uploadedByUserId,
  });
}

/** Pending quarantined payloads uploaded by one user -- see `MAX_PENDING_QUARANTINE_PER_USER`. */
export async function countPendingQuarantinedForUser(userId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(rawReplaysQuarantine)
    .where(and(eq(rawReplaysQuarantine.uploadedByUserId, userId), eq(rawReplaysQuarantine.status, "pending")));
  return row?.count ?? 0;
}

/**
 * One row per `baseBuild` currently holding quarantined replays, for
 * `GET /_internal/quarantine` -- the discovery step before
 * `GET /_internal/quarantine/:buildId` (which needs a build id to already be
 * known) or `bun run check-build <id>` can be used at all.
 */
export async function getQuarantineOverview() {
  return db
    .select({
      baseBuild: rawReplaysQuarantine.baseBuild,
      pendingCount: sql<number>`count(*) filter (where ${rawReplaysQuarantine.status} = 'pending')::int`,
      failedCount: sql<number>`count(*) filter (where ${rawReplaysQuarantine.status} = 'failed')::int`,
      firstReceivedAt: sql<string>`min(${rawReplaysQuarantine.receivedAt})`,
      lastReceivedAt: sql<string>`max(${rawReplaysQuarantine.receivedAt})`,
    })
    .from(rawReplaysQuarantine)
    .groupBy(rawReplaysQuarantine.baseBuild)
    .orderBy(desc(sql`max(${rawReplaysQuarantine.receivedAt})`));
}

/** Newest `limit` raw payloads quarantined for a build, for `GET /_internal/quarantine/:buildId` structure comparisons. */
export async function getQuarantineSamples(baseBuild: number, limit: number) {
  return db
    .select()
    .from(rawReplaysQuarantine)
    .where(eq(rawReplaysQuarantine.baseBuild, baseBuild))
    .orderBy(desc(rawReplaysQuarantine.receivedAt))
    .limit(limit);
}

/**
 * Every replay for a build not yet inserted into the main tables, for
 * `verifyQuarantinedBuild`. `failed` rows are included on purpose: a row is
 * only `failed` because a previous attempt couldn't parse it, and retrying
 * is what lets it recover once `DefaultAdapter` (or a custom adapter) learns
 * its shape -- or, for rows failed by the old all-or-nothing verification,
 * once the replays that actually broke it are no longer blocking the rest.
 */
export async function getUnprocessedQuarantinedReplays(baseBuild: number) {
  return db
    .select()
    .from(rawReplaysQuarantine)
    .where(
      and(
        eq(rawReplaysQuarantine.baseBuild, baseBuild),
        inArray(rawReplaysQuarantine.status, ["pending", "failed"]),
      ),
    );
}

export async function markQuarantineProcessed(id: string) {
  await db
    .update(rawReplaysQuarantine)
    .set({ status: "processed", processedAt: new Date(), errorDetails: null })
    .where(eq(rawReplaysQuarantine.id, id));
}

export async function markQuarantineFailed(id: string, errorDetails: unknown) {
  await db
    .update(rawReplaysQuarantine)
    .set({ status: "failed", processedAt: new Date(), errorDetails })
    .where(eq(rawReplaysQuarantine.id, id));
}

export const PROCESSED_QUARANTINE_RETENTION_DAYS = 30;

/**
 * Deletes quarantine rows `processed` more than `retentionDays` ago (run daily by
 * jobs/quarantine-retention.job.ts); returns how many were deleted. Their replay was inserted into
 * `matches` when it was processed (build-verification.service.ts), so the raw payload is only
 * debugging history by then. `pending` rows (still waiting for `check-build`) and `failed` rows
 * (the evidence a build-specific adapter must be written from -- `markQuarantineFailed` also
 * sets `processedAt`) are never touched, whatever their age.
 */
export async function purgeProcessedQuarantine(
  now: Date = new Date(),
  retentionDays: number = PROCESSED_QUARANTINE_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(rawReplaysQuarantine)
    .where(and(eq(rawReplaysQuarantine.status, "processed"), lt(rawReplaysQuarantine.processedAt, cutoff)))
    .returning({ id: rawReplaysQuarantine.id });
  return deleted.length;
}

/** Records a build as confirmed compatible with `DefaultAdapter` — see `known_builds`. */
export async function markBuildVerified(baseBuild: number, verifiedBy = "check-build-cli") {
  await db.insert(knownBuilds).values({ baseBuild, verifiedBy }).onConflictDoNothing();
}
