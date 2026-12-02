import {
  daemonErrorDailyCounts,
  daemonIngestErrorVersions,
  daemonIngestErrors,
  daemonReleaseRetractions,
  daemonVersionSightings,
  db,
} from "@hots-stats/db";
import { and, eq, gte, sql } from "drizzle-orm";
import {
  type NewSignature,
  type ReleaseGateVerdict,
  type ReleaseWindowStats,
  evaluatePromotion,
  perActivePlayer,
} from "../lib/release-gate";
import { isVersionGreater } from "../lib/parser-version";
import { compareDaemonVersionsDesc } from "./daemon-errors.service";

/**
 * Measures a beta release against the previous stable one -- the data half of the release gate
 * (`GET /_internal/releases/compare`, read by .github/workflows/promote-daemon.yml; same numbers on
 * /admin/releases). The verdict itself is lib/release-gate.ts's `evaluatePromotion`.
 *
 * - **Exposure**: since the first time any daemon was seen running the beta
 *   (`daemon_version_sightings`), and how many distinct players ever ran it.
 * - **Same-window rate**: the window starts when the beta was first seen; for both releases, error
 *   occurrences reported during it (`daemon_error_daily_counts`, day granularity) divided by the
 *   players seen on that release during it. Lifetime totals would compare a few days of beta with
 *   months of stable.
 * - **New signatures**: errorType + digit-normalised message (the daemon's fingerprint without its
 *   replay hash, so "the same error on a new replay" is not new) reported by the beta and by no
 *   older release.
 */

const HOUR_MS = 60 * 60 * 1000;

/** SQL: the signature of a `daemon_ingest_errors` row aliased `e`. */
const SIGNATURE_MESSAGE = sql.raw(`regexp_replace(e.error_message, '[0-9]+', '#', 'g')`);
const RELEASE_PATTERN = "^[0-9]+(\\.[0-9]+)*$";

/** Error signatures `daemonVersion` reported that no numerically older release ever reported. */
export async function getNewSignatures(daemonVersion: string): Promise<NewSignature[]> {
  const rows = (await db.execute(sql`
    WITH reports AS (
      SELECT e.error_type::text AS error_type, ${SIGNATURE_MESSAGE} AS message, e.error_message,
             e.user_id, v.daemon_version, v.occurrence_count, v.first_occurred_at
      FROM ${daemonIngestErrorVersions} v
      JOIN ${daemonIngestErrors} e ON e.id = v.error_id
    )
    SELECT r.error_type AS "errorType",
           r.message AS "message",
           (array_agg(r.error_message ORDER BY r.first_occurred_at DESC))[1] AS "errorMessage",
           sum(r.occurrence_count)::integer AS "occurrences",
           count(DISTINCT r.user_id)::integer AS "affectedPlayers",
           min(r.first_occurred_at) AS "firstOccurredAt"
    FROM reports r
    WHERE r.daemon_version = ${daemonVersion}
      AND NOT EXISTS (
        SELECT 1 FROM reports o
        WHERE o.error_type = r.error_type AND o.message = r.message
          AND o.daemon_version ~ ${RELEASE_PATTERN}
          AND string_to_array(o.daemon_version, '.')::numeric[] < string_to_array(${daemonVersion}, '.')::numeric[]
      )
    GROUP BY r.error_type, r.message
    ORDER BY sum(r.occurrence_count) DESC
  `)) as unknown as Array<{
    errorType: string;
    message: string;
    errorMessage: string;
    occurrences: number;
    affectedPlayers: number;
    firstOccurredAt: Date | string;
  }>;
  return rows.map((row) => ({
    signature: `${row.errorType}|${row.message}`,
    errorType: row.errorType,
    errorMessage: row.errorMessage,
    occurrences: row.occurrences,
    affectedPlayers: row.affectedPlayers,
    firstOccurredAt: new Date(row.firstOccurredAt).toISOString(),
  }));
}

/** Players and error occurrences of one release since `from` (see the module doc). */
async function windowStats(daemonVersion: string, from: Date): Promise<ReleaseWindowStats> {
  const [players] = await db
    .select({ count: sql<number>`count(DISTINCT ${daemonVersionSightings.userId})::integer` })
    .from(daemonVersionSightings)
    .where(and(eq(daemonVersionSightings.daemonVersion, daemonVersion), gte(daemonVersionSightings.lastSeenAt, from)));
  const [errors] = await db
    .select({ occurrences: sql<number>`coalesce(sum(${daemonErrorDailyCounts.occurrences}), 0)::integer` })
    .from(daemonErrorDailyCounts)
    .where(
      and(
        eq(daemonErrorDailyCounts.daemonVersion, daemonVersion),
        gte(daemonErrorDailyCounts.day, from.toISOString().slice(0, 10)),
      ),
    );
  const activePlayers = players?.count ?? 0;
  const occurrences = errors?.occurrences ?? 0;
  return { daemonVersion, activePlayers, occurrences, occurrencesPerActivePlayer: perActivePlayer(occurrences, activePlayers) };
}

export interface ReleaseComparison {
  beta: ReleaseWindowStats & {
    players: number;
    betaChannelPlayers: number;
    firstSeenAt: string | null;
    exposureHours: number | null;
    retracted: boolean;
  };
  stable: ReleaseWindowStats;
  window: { from: string; to: string };
  newSignatures: NewSignature[];
  verdict: ReleaseGateVerdict;
}

/** The full comparison behind `GET /_internal/releases/compare` (versions validated by the route). */
export async function compareReleases(params: { beta: string; stable: string; now?: Date }): Promise<ReleaseComparison> {
  const now = params.now ?? new Date();
  const [exposure] = await db
    .select({
      firstSeenAt: sql<Date | null>`min(${daemonVersionSightings.firstSeenAt})`,
      players: sql<number>`count(DISTINCT ${daemonVersionSightings.userId})::integer`,
      betaChannelPlayers: sql<number>`(count(DISTINCT ${daemonVersionSightings.userId}) FILTER (WHERE ${daemonVersionSightings.channel} = 'beta'))::integer`,
    })
    .from(daemonVersionSightings)
    .where(eq(daemonVersionSightings.daemonVersion, params.beta));
  const firstSeenAt = exposure?.firstSeenAt ? new Date(exposure.firstSeenAt) : null;
  const from = firstSeenAt ?? now;
  const [retraction] = await db
    .select({ daemonVersion: daemonReleaseRetractions.daemonVersion })
    .from(daemonReleaseRetractions)
    .where(eq(daemonReleaseRetractions.daemonVersion, params.beta));

  const [betaStats, stableStats, newSignatures] = await Promise.all([
    windowStats(params.beta, from),
    windowStats(params.stable, from),
    getNewSignatures(params.beta),
  ]);
  const beta = {
    ...betaStats,
    players: exposure?.players ?? 0,
    betaChannelPlayers: exposure?.betaChannelPlayers ?? 0,
    firstSeenAt: firstSeenAt?.toISOString() ?? null,
    exposureHours: firstSeenAt ? (now.getTime() - firstSeenAt.getTime()) / HOUR_MS : null,
    retracted: retraction !== undefined,
  };
  return {
    beta,
    stable: stableStats,
    window: { from: from.toISOString(), to: now.toISOString() },
    newSignatures,
    verdict: evaluatePromotion({ beta, stable: stableStats, newSignatures }),
  };
}

export interface BetaRelease {
  daemonVersion: string;
  firstSeenAt: Date;
  players: number;
}

/**
 * Releases currently in beta, as the installed base shows them: seen only on beta-channel daemons
 * (a promoted release shows up on stable ones within an update check), newer than every release seen
 * on the stable channel, and not retracted. Newest first. The API doesn't read GitHub, so "beta"
 * here is what the fleet says, which is what matters for the alerts built on it.
 */
export async function getCurrentBetas(): Promise<BetaRelease[]> {
  const rows = (await db.execute(sql`
    SELECT s.daemon_version AS "daemonVersion",
           min(s.first_seen_at) AS "firstSeenAt",
           count(DISTINCT s.user_id)::integer AS "players",
           bool_and(s.channel = 'beta') AS "betaOnly"
    FROM ${daemonVersionSightings} s
    WHERE s.daemon_version ~ ${RELEASE_PATTERN}
      AND NOT EXISTS (SELECT 1 FROM ${daemonReleaseRetractions} r WHERE r.daemon_version = s.daemon_version)
    GROUP BY s.daemon_version
  `)) as unknown as Array<{ daemonVersion: string; firstSeenAt: Date | string; players: number; betaOnly: boolean | null }>;
  const newestStable = rows
    .filter((row) => !row.betaOnly)
    .map((row) => row.daemonVersion)
    .sort(compareDaemonVersionsDesc)[0];
  return rows
    .filter((row) => row.betaOnly && (newestStable === undefined || isVersionGreater(row.daemonVersion, newestStable)))
    .sort((a, b) => compareDaemonVersionsDesc(a.daemonVersion, b.daemonVersion))
    .map((row) => ({ daemonVersion: row.daemonVersion, firstSeenAt: new Date(row.firstSeenAt), players: row.players }));
}
