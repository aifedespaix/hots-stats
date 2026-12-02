import { db, ingestedBuilds } from "@hots-stats/db";
import { sql } from "drizzle-orm";

/** Upserts `baseBuild` into `ingested_builds` (see its schema doc): bumps `lastSeenAt` and the count. */
export async function recordIngestedBuild(baseBuild: number): Promise<void> {
  await db
    .insert(ingestedBuilds)
    .values({ baseBuild })
    .onConflictDoUpdate({
      target: ingestedBuilds.baseBuild,
      set: { lastSeenAt: new Date(), uploadCount: sql`${ingestedBuilds.uploadCount} + 1` },
    });
}

/** Largest `m_baseBuild` ever ingested, or null on an empty database. Reported by `GET /ingest/version`. */
export async function getLatestSeenBaseBuild(): Promise<number | null> {
  const [row] = await db.select({ max: sql<number | null>`max(${ingestedBuilds.baseBuild})` }).from(ingestedBuilds);
  return row?.max ?? null;
}
