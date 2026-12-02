import { integer, pgTable, timestamp } from "drizzle-orm/pg-core";

/**
 * Every replay `m_baseBuild` that reached `POST /ingest` (processed or quarantined), with when it
 * was first/last seen. `GET /ingest/version` reports the largest one (`latestSeenBaseBuild`), so a
 * HotS patch the daemon can only decode through its newest-older-protocol fallback
 * (daemon-python/src/parser.py's `_build_protocol`) is visible from the API, not only in one
 * player's daemon.log. See .github/workflows/heroprotocol-watch.yml for the other half: a new
 * `heroprotocol` release that would give the daemon a real decoder for it.
 *
 * `m_baseBuild` is client-declared, like every ingestion field: this is an informational signal
 * for maintainers, never an input to a parsing decision.
 */
export const ingestedBuilds = pgTable("ingested_builds", {
  baseBuild: integer("base_build").primaryKey(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  uploadCount: integer("upload_count").notNull().default(1),
});

export type IngestedBuild = typeof ingestedBuilds.$inferSelect;
