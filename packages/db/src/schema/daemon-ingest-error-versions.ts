import { index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { daemonIngestErrors } from "./daemon-ingest-errors";

/**
 * Occurrences of each `daemon_ingest_errors` row per daemon release that reported them. The parent
 * row only keeps the *newest* reporting `daemonVersion`, which can't tell "this failure started
 * with v1.0.80" from "it has always been there and v1.0.80 happens to be what people run now" --
 * this table can: `GET /admin/errors/versions` (daemon-errors.service.ts's
 * `getDaemonErrorVersionBreakdown`) sums it per release and counts the fingerprints a release
 * reported first, which is how a regression shipped by a (beta) release shows up.
 *
 * Written by `recordDaemonError` alongside the parent upsert; a report without a daemonVersion is
 * stored under `unknown`. Deleted with its parent (the 90-day purge of resolved errors).
 */
export const daemonIngestErrorVersions = pgTable(
  "daemon_ingest_error_versions",
  {
    errorId: uuid("error_id")
      .notNull()
      .references(() => daemonIngestErrors.id, { onDelete: "cascade" }),
    daemonVersion: text("daemon_version").notNull(),
    occurrenceCount: integer("occurrence_count").notNull().default(0),
    firstOccurredAt: timestamp("first_occurred_at", { withTimezone: true }).notNull().defaultNow(),
    lastOccurredAt: timestamp("last_occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.errorId, table.daemonVersion] }),
    versionIdx: index("daemon_ingest_error_versions_version_idx").on(table.daemonVersion),
  }),
);

export type DaemonIngestErrorVersion = typeof daemonIngestErrorVersions.$inferSelect;
