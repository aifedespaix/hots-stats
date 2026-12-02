import {
  type DaemonIngestError,
  daemonErrorDailyCounts,
  daemonIngestErrorVersions,
  daemonIngestErrors,
  db,
} from "@hots-stats/db";
import type { DaemonErrorReportInput } from "@hots-stats/shared-types";
import { type SQL, and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { isVersionGreater } from "../lib/parser-version";

type ErrorValues = typeof daemonIngestErrors.$inferInsert;

export interface ErrorUpsertPlan {
  kind: "replay" | "fingerprint" | "insert";
  values: ErrorValues;
}

/**
 * Decides how one report is stored. Pure so it's unit-testable without a database.
 *
 * Keyed on (user, fingerprint) whenever the daemon sent one -- every daemon since the
 * `ErrorReporter` does (error_reporter.py's `make_fingerprint`: errorType + message with digits
 * normalised + replayHash), so one row is one distinct failure, and a replay that fails in two
 * different ways keeps both. Older daemons without a fingerprint keep the original
 * (user, replayHash) dedup; a report with neither (hash failure on an old daemon) is a plain insert,
 * since Postgres treats every NULL as distinct.
 */
export function buildErrorUpsert(userId: string, input: DaemonErrorReportInput, now: Date): ErrorUpsertPlan {
  const fingerprint = input.fingerprint ?? null;
  return {
    kind: fingerprint !== null ? "fingerprint" : input.replayHash !== null ? "replay" : "insert",
    values: {
      userId,
      replayHash: input.replayHash,
      baseBuild: input.baseBuild,
      errorType: input.errorType,
      errorMessage: input.errorMessage,
      errorLog: input.errorLog,
      parserVersion: input.parserVersion,
      daemonVersion: input.daemonVersion,
      heroprotocolVersion: input.heroprotocolVersion ?? null,
      fingerprint,
      occurrenceCount: input.occurrences,
      firstOccurredAt: now,
      lastOccurredAt: now,
    },
  };
}

/**
 * SQL for "the newer of the stored and the incoming version": dotted-numeric versions ("1.0.69",
 * "1.20", "2.55.15.96477") compare numerically part by part, so a report from a user's second,
 * not-yet-updated machine never rolls the row back to an older daemon. Anything else (null, a
 * non-numeric dev build) falls back to "incoming wins unless null".
 */
function newestVersion(column: AnyPgColumn, incoming: string | null): SQL {
  const pattern = "^[0-9]+(\\.[0-9]+)*$";
  return sql`CASE
    WHEN ${incoming}::text IS NULL THEN ${column}
    WHEN ${column} IS NULL THEN ${incoming}::text
    WHEN ${incoming}::text ~ ${pattern} AND ${column} ~ ${pattern}
      THEN CASE WHEN string_to_array(${incoming}::text, '.')::numeric[] >= string_to_array(${column}, '.')::numeric[]
        THEN ${incoming}::text ELSE ${column} END
    ELSE ${incoming}::text
  END`;
}

/**
 * Records one daemon-reported ingestion failure (see `POST /ingest/errors`) as an upsert on its
 * key (see `buildErrorUpsert`): occurrences are summed (the daemon already collapses repeats
 * client-side and sends the count), `firstOccurredAt` is kept, `lastOccurredAt` moves to now,
 * message/log/build follow the latest report, and the daemon/parser/heroprotocol versions keep
 * the most recent one seen (`newestVersion`). Reopens a previously `resolved` row: if it's failing
 * again, whatever fix resolved it before didn't actually stick.
 */
export async function recordDaemonError(userId: string, input: DaemonErrorReportInput): Promise<void> {
  const now = new Date();
  const plan = buildErrorUpsert(userId, input, now);
  const set = {
    baseBuild: sql`COALESCE(${input.baseBuild}::integer, ${daemonIngestErrors.baseBuild})`,
    errorType: input.errorType,
    errorMessage: input.errorMessage,
    errorLog: input.errorLog,
    parserVersion: newestVersion(daemonIngestErrors.parserVersion, input.parserVersion),
    daemonVersion: newestVersion(daemonIngestErrors.daemonVersion, input.daemonVersion),
    heroprotocolVersion: newestVersion(daemonIngestErrors.heroprotocolVersion, input.heroprotocolVersion ?? null),
    status: "open" as const,
    occurrenceCount: sql`${daemonIngestErrors.occurrenceCount} + ${input.occurrences}`,
    lastOccurredAt: now,
    resolvedAt: null,
  };
  await db.transaction(async (tx) => {
    const insert = tx.insert(daemonIngestErrors).values(plan.values);
    const returning = { id: daemonIngestErrors.id };
    const [row] =
      plan.kind === "fingerprint"
        ? await insert
            .onConflictDoUpdate({
              target: [daemonIngestErrors.userId, daemonIngestErrors.fingerprint],
              targetWhere: sql`${daemonIngestErrors.fingerprint} IS NOT NULL`,
              set,
            })
            .returning(returning)
        : plan.kind === "replay"
          ? await insert
              .onConflictDoUpdate({
                target: [daemonIngestErrors.userId, daemonIngestErrors.replayHash],
                targetWhere: sql`${daemonIngestErrors.fingerprint} IS NULL`,
                set,
              })
              .returning(returning)
          : await insert.returning(returning);
    if (!row) return;
    // Per-release counter (see daemon_ingest_error_versions): what the parent row's "newest
    // version" can't say -- which release a failure started with, and how much each one reports.
    await tx
      .insert(daemonIngestErrorVersions)
      .values({
        errorId: row.id,
        daemonVersion: input.daemonVersion ?? UNKNOWN_DAEMON_VERSION,
        occurrenceCount: input.occurrences,
        firstOccurredAt: now,
        lastOccurredAt: now,
      })
      .onConflictDoUpdate({
        target: [daemonIngestErrorVersions.errorId, daemonIngestErrorVersions.daemonVersion],
        set: {
          occurrenceCount: sql`${daemonIngestErrorVersions.occurrenceCount} + ${input.occurrences}`,
          lastOccurredAt: now,
        },
      });
    // Same counter per UTC day: lets the release gate compare a beta and a stable over the same
    // window (release-gate.service.ts), which lifetime totals can't.
    await tx
      .insert(daemonErrorDailyCounts)
      .values({
        errorId: row.id,
        daemonVersion: input.daemonVersion ?? UNKNOWN_DAEMON_VERSION,
        day: now.toISOString().slice(0, 10),
        occurrences: input.occurrences,
      })
      .onConflictDoUpdate({
        target: [daemonErrorDailyCounts.errorId, daemonErrorDailyCounts.daemonVersion, daemonErrorDailyCounts.day],
        set: { occurrences: sql`${daemonErrorDailyCounts.occurrences} + ${input.occurrences}` },
      });
  });
}

/** `daemon_ingest_error_versions.daemon_version` of a report that carried none. */
export const UNKNOWN_DAEMON_VERSION = "unknown";

export interface DaemonVersionBreakdownRow {
  daemonVersion: string;
  /** Distinct fingerprints (triage keys) this release reported, open or resolved. */
  fingerprints: number;
  /** Of those, the ones still open. */
  openFingerprints: number;
  /** Fingerprints this release was the *first* to report: a regression it introduced shows up here. */
  newFingerprints: number;
  occurrences: number;
  affectedUsers: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
}

/**
 * `GET /admin/errors/versions`: daemon-reported errors per daemon release (from
 * `daemon_ingest_error_versions`), newest release first, `unknown` last. Compare a fresh (beta)
 * release's `newFingerprints` / occurrences with the previous one before promoting it to stable.
 */
export async function getDaemonErrorVersionBreakdown(limit = 30): Promise<DaemonVersionBreakdownRow[]> {
  const rows = (await db.execute(sql`
    WITH reports AS (
      SELECT COALESCE(e.fingerprint, 'row:' || e.id::text) AS key, e.status, e.user_id,
             v.daemon_version, v.occurrence_count, v.first_occurred_at, v.last_occurred_at
      FROM ${daemonIngestErrorVersions} v
      JOIN ${daemonIngestErrors} e ON e.id = v.error_id
    ),
    first_version AS (
      SELECT DISTINCT ON (key) key, daemon_version
      FROM reports
      ORDER BY key, first_occurred_at ASC
    )
    SELECT r.daemon_version AS "daemonVersion",
           count(DISTINCT r.key)::integer AS "fingerprints",
           (count(DISTINCT r.key) FILTER (WHERE r.status = 'open'))::integer AS "openFingerprints",
           (SELECT count(*)::integer FROM first_version f WHERE f.daemon_version = r.daemon_version) AS "newFingerprints",
           sum(r.occurrence_count)::integer AS "occurrences",
           count(DISTINCT r.user_id)::integer AS "affectedUsers",
           min(r.first_occurred_at) AS "firstOccurredAt",
           max(r.last_occurred_at) AS "lastOccurredAt"
    FROM reports r
    GROUP BY r.daemon_version
  `)) as unknown as Array<Omit<DaemonVersionBreakdownRow, "firstOccurredAt" | "lastOccurredAt"> & {
    firstOccurredAt: Date | string;
    lastOccurredAt: Date | string;
  }>;

  return [...rows]
    .sort((a, b) => compareDaemonVersionsDesc(a.daemonVersion, b.daemonVersion))
    .slice(0, limit)
    .map((row) => ({
      ...row,
      firstOccurredAt: new Date(row.firstOccurredAt).toISOString(),
      lastOccurredAt: new Date(row.lastOccurredAt).toISOString(),
    }));
}

/** Newest dotted version first; anything non-numeric (`unknown`, dev builds) after them. */
export function compareDaemonVersionsDesc(a: string, b: string): number {
  const numeric = /^[0-9]+(\.[0-9]+)*$/;
  const aNum = numeric.test(a);
  const bNum = numeric.test(b);
  if (aNum !== bNum) return aNum ? -1 : 1;
  if (!aNum) return a.localeCompare(b);
  if (a === b) return 0;
  return isVersionGreater(a, b) ? -1 : isVersionGreater(b, a) ? 1 : 0;
}

export const DAEMON_ERROR_SORTS = ["lastSeen", "occurrences"] as const;
export type DaemonErrorSort = (typeof DAEMON_ERROR_SORTS)[number];

export interface DaemonErrorFingerprintRow {
  /** The fingerprint, or `row:<id>` for a legacy row without one. */
  key: string;
  errorType: string;
  baseBuild: number | null;
  errorMessage: string;
  errorLog: string | null;
  daemonVersion: string | null;
  parserVersion: string | null;
  heroprotocolVersion: string | null;
  occurrences: number;
  affectedUsers: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  ids: string[];
}

/**
 * Admin triage list (GET /admin/errors): open errors aggregated by fingerprint *across users* --
 * a runtime error with no replay has the same fingerprint on every machine, so it surfaces once
 * with its total occurrences and how many players hit it. Message, log and versions are those of
 * the most recently seen row. `ids` feed `markDaemonErrorsResolved`.
 */
export async function listDaemonErrorsByFingerprint(params: {
  errorType?: DaemonIngestError["errorType"];
  sort: DaemonErrorSort;
  limit: number;
}): Promise<DaemonErrorFingerprintRow[]> {
  const t = daemonIngestErrors;
  const key = sql<string>`COALESCE(${t.fingerprint}, 'row:' || ${t.id}::text)`;
  const latest = <T>(column: AnyPgColumn) =>
    sql<T>`(array_agg(${column} ORDER BY ${t.lastOccurredAt} DESC))[1]`;
  const occurrences = sql<number>`sum(${t.occurrenceCount})::integer`;
  const lastSeen = sql<Date>`max(${t.lastOccurredAt})`;
  const conditions = [eq(t.status, "open")];
  if (params.errorType) conditions.push(eq(t.errorType, params.errorType));

  const rows = await db
    .select({
      key,
      errorType: latest<string>(t.errorType),
      baseBuild: latest<number | null>(t.baseBuild),
      errorMessage: latest<string>(t.errorMessage),
      errorLog: latest<string | null>(t.errorLog),
      daemonVersion: latest<string | null>(t.daemonVersion),
      parserVersion: latest<string | null>(t.parserVersion),
      heroprotocolVersion: latest<string | null>(t.heroprotocolVersion),
      occurrences,
      affectedUsers: sql<number>`count(DISTINCT ${t.userId})::integer`,
      firstOccurredAt: sql<Date>`min(${t.firstOccurredAt})`,
      lastOccurredAt: lastSeen,
      ids: sql<string[]>`array_agg(${t.id}::text)`,
    })
    .from(t)
    .where(and(...conditions))
    .groupBy(key)
    .orderBy(...(params.sort === "occurrences" ? [desc(occurrences), desc(lastSeen)] : [desc(lastSeen)]))
    .limit(params.limit);

  return rows.map((row) => ({
    ...row,
    firstOccurredAt: new Date(row.firstOccurredAt).toISOString(),
    lastOccurredAt: new Date(row.lastOccurredAt).toISOString(),
  }));
}

export interface DaemonErrorGroup {
  key: string;
  errorType: string;
  baseBuild: number | null;
  errorMessage: string;
  errorLog: string | null;
  parserVersion: string | null;
  daemonVersion: string | null;
  heroprotocolVersion: string | null;
  occurrences: number;
  affectedUsers: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  ids: string[];
}

/**
 * Open errors grouped by (errorType, baseBuild, errorMessage) -- the triage
 * view behind `GET /_internal/errors`: a bug that hits every player the same
 * way surfaces as one row with a high `occurrences`/`affectedUsers` count
 * instead of a page per replay. Grouped in application code (not SQL GROUP
 * BY) so each group can carry the row `ids` it's made of, for
 * `POST /_internal/errors/resolve` -- an aggregate query can compute counts
 * but can't also return "which rows contributed to them".
 */
export async function getDaemonErrorGroups(limit: number): Promise<DaemonErrorGroup[]> {
  const rows = await db
    .select({
      id: daemonIngestErrors.id,
      userId: daemonIngestErrors.userId,
      errorType: daemonIngestErrors.errorType,
      baseBuild: daemonIngestErrors.baseBuild,
      errorMessage: daemonIngestErrors.errorMessage,
      errorLog: daemonIngestErrors.errorLog,
      parserVersion: daemonIngestErrors.parserVersion,
      daemonVersion: daemonIngestErrors.daemonVersion,
      heroprotocolVersion: daemonIngestErrors.heroprotocolVersion,
      occurrenceCount: daemonIngestErrors.occurrenceCount,
      firstOccurredAt: daemonIngestErrors.firstOccurredAt,
      lastOccurredAt: daemonIngestErrors.lastOccurredAt,
    })
    .from(daemonIngestErrors)
    .where(eq(daemonIngestErrors.status, "open"))
    .orderBy(desc(daemonIngestErrors.lastOccurredAt))
    .limit(limit);

  const groups = new Map<string, DaemonErrorGroup & { userIds: Set<string> }>();
  for (const row of rows) {
    const key = `${row.errorType}:${row.baseBuild ?? "null"}:${row.errorMessage}`;
    const existing = groups.get(key);
    if (existing) {
      existing.occurrences += row.occurrenceCount;
      existing.ids.push(row.id);
      if (row.userId) existing.userIds.add(row.userId);
      if (row.firstOccurredAt < new Date(existing.firstOccurredAt)) {
        existing.firstOccurredAt = row.firstOccurredAt.toISOString();
      }
      if (row.lastOccurredAt > new Date(existing.lastOccurredAt)) {
        existing.lastOccurredAt = row.lastOccurredAt.toISOString();
        existing.errorLog = row.errorLog;
      }
    } else {
      groups.set(key, {
        key,
        errorType: row.errorType,
        baseBuild: row.baseBuild,
        errorMessage: row.errorMessage,
        errorLog: row.errorLog,
        parserVersion: row.parserVersion,
        daemonVersion: row.daemonVersion,
        heroprotocolVersion: row.heroprotocolVersion,
        occurrences: row.occurrenceCount,
        affectedUsers: 0,
        firstOccurredAt: row.firstOccurredAt.toISOString(),
        lastOccurredAt: row.lastOccurredAt.toISOString(),
        ids: [row.id],
        userIds: new Set(row.userId ? [row.userId] : []),
      });
    }
  }

  return [...groups.values()]
    .map(({ userIds, ...group }) => ({ ...group, affectedUsers: userIds.size }))
    .sort((a, b) => b.occurrences - a.occurrences);
}

/** Marks a set of daemon error rows (one group's `ids`, from `getDaemonErrorGroups`) as resolved; returns how many rows were actually updated. */
export async function markDaemonErrorsResolved(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await db
    .update(daemonIngestErrors)
    .set({ status: "resolved", resolvedAt: new Date() })
    .where(inArray(daemonIngestErrors.id, ids))
    .returning({ id: daemonIngestErrors.id });
  return result.length;
}

/** How long a resolved daemon error is kept before `purgeResolvedDaemonErrors` deletes it. */
export const RESOLVED_DAEMON_ERROR_RETENTION_DAYS = 90;

/**
 * Deletes daemon error rows resolved more than `retentionDays` ago (run daily by
 * jobs/daemon-errors-retention.job.ts); returns how many were deleted. Open rows are never touched,
 * whatever their age, and a resolved row that fails again is reopened by `recordDaemonError`
 * (status back to open, `resolvedAt` cleared) so it is out of reach too. Once purged, a recurrence
 * simply starts a fresh row -- the history is lost, which after 90 quiet days is the point.
 */
export async function purgeResolvedDaemonErrors(
  now: Date = new Date(),
  retentionDays: number = RESOLVED_DAEMON_ERROR_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(daemonIngestErrors)
    .where(and(eq(daemonIngestErrors.status, "resolved"), lt(daemonIngestErrors.resolvedAt, cutoff)))
    .returning({ id: daemonIngestErrors.id });
  return deleted.length;
}
