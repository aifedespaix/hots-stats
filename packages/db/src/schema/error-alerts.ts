import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Per-fingerprint occurrence totals as of the last pass of the error-alert job
 * (apps/api/src/jobs/error-alerts.job.ts, services/error-alerts.service.ts). A fingerprint absent
 * here is *new* since that pass; one whose total grew by enough since is a *spike*. Only advanced
 * when the pass's notification was delivered (or there was nothing to send), so a failed webhook
 * call re-detects the same alerts at the next pass instead of losing them.
 *
 * `key` is the triage key of `GET /admin/errors`: the fingerprint, or `row:<id>` for a legacy row.
 */
export const errorAlertSnapshots = pgTable("error_alert_snapshots", {
  key: text("key").primaryKey(),
  occurrences: integer("occurrences").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per one-off alert already delivered (idempotence of the error-alert job across passes,
 * restarts and API replicas): `new-build:<baseBuild>` for a `latestSeenBaseBuild` above the daemon's
 * newest decoder, and `baseline` -- the job's first pass, which records the existing errors without
 * notifying about them all at once.
 */
export const alertDeliveries = pgTable("alert_deliveries", {
  key: text("key").primaryKey(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }).notNull().defaultNow(),
  detail: jsonb("detail"),
});
