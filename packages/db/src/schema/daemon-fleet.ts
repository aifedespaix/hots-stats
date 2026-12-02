import { date, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { daemonIngestErrors } from "./daemon-ingest-errors";
import { personalAccessTokens } from "./tokens";
import { users } from "./users";

/**
 * Every daemon release each token (one install) has run, with when it was first and last seen on
 * it -- the history `personal_access_tokens.last_daemon_*` (latest only) can't give: how many
 * players ran a beta, since when (its exposure), and who was active on a release during a given
 * window. Upserted by the auth middleware (auth-token.ts) under the same throttle as
 * `last_daemon_seen_at`, so `last_seen_at` is accurate to `DAEMON_SIGHTING_THROTTLE_MINUTES`.
 * Read by services/daemon-fleet.service.ts and services/release-gate.service.ts.
 */
export const daemonVersionSightings = pgTable(
  "daemon_version_sightings",
  {
    tokenId: uuid("token_id")
      .notNull()
      .references(() => personalAccessTokens.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    daemonVersion: text("daemon_version").notNull(),
    // Latest channel seen with this version on this token ("stable" / "beta"), null when unknown.
    channel: text("channel"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.tokenId, table.daemonVersion] }),
    versionIdx: index("daemon_version_sightings_version_idx").on(table.daemonVersion),
    lastSeenIdx: index("daemon_version_sightings_last_seen_idx").on(table.lastSeenAt),
  }),
);

/**
 * `426 daemon_outdated` answers served by `POST /ingest`, counted per hour and refused daemon
 * version (routes/ingest.ts). Backs the adoption view's "426 servis" and the error-alert job's
 * "hausse des 426" alert. A row per (hour, version) keeps it tiny; never purged automatically (one
 * row per hour per version at most).
 */
export const daemonOutdatedResponses = pgTable(
  "daemon_outdated_responses",
  {
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    daemonVersion: text("daemon_version").notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.hour, table.daemonVersion] }),
  }),
);

/**
 * Occurrences of each `daemon_ingest_errors` row per (daemon release, UTC day). The per-release
 * totals of `daemon_ingest_error_versions` are lifetime sums, which can't compare a three-day-old
 * beta with a stable that has run for a month: this table lets the release gate
 * (services/release-gate.service.ts) count both over the *same* window. Written by
 * `recordDaemonError`; deleted with its parent.
 */
export const daemonErrorDailyCounts = pgTable(
  "daemon_error_daily_counts",
  {
    errorId: uuid("error_id")
      .notNull()
      .references(() => daemonIngestErrors.id, { onDelete: "cascade" }),
    daemonVersion: text("daemon_version").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    occurrences: integer("occurrences").notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.errorId, table.daemonVersion, table.day] }),
    versionDayIdx: index("daemon_error_daily_counts_version_day_idx").on(table.daemonVersion, table.day),
  }),
);

/**
 * Daemon releases pulled back (a bad beta, see the "Retrait d'une bêta" procedure in CLAUDE.md /
 * .github/workflows/retract-daemon.yml). Announced by `GET /ingest/version`
 * (`retractedDaemonVersions`): a daemon running one of them goes back to the latest stable release
 * with Velopack's `AllowVersionDowngrade` (daemon-python/src/updater.py), and no daemon ever
 * installs one again even if it is still in the GitHub feed. Deleting the row cancels the
 * retraction.
 */
export const daemonReleaseRetractions = pgTable("daemon_release_retractions", {
  daemonVersion: text("daemon_version").primaryKey(),
  reason: text("reason").notNull(),
  retractedAt: timestamp("retracted_at", { withTimezone: true }).notNull().defaultNow(),
  retractedBy: uuid("retracted_by").references(() => users.id, { onDelete: "set null" }),
});

export type DaemonVersionSighting = typeof daemonVersionSightings.$inferSelect;
export type DaemonReleaseRetraction = typeof daemonReleaseRetractions.$inferSelect;
