import { alertDeliveries, daemonIngestErrors, db, errorAlertSnapshots } from "@hots-stats/db";
import { inArray, sql } from "drizzle-orm";
import { LATEST_DAEMON_PROTOCOL_BUILD } from "../constants";
import { getLatestSeenBaseBuild } from "./ingested-builds.service";

/**
 * Proactive half of the daemon feedback loop: nobody watches `/admin/errors` continuously, so a
 * scheduled pass (jobs/error-alerts.job.ts) compares the errors with what it saw last time and posts
 * what changed to a webhook (`ALERT_WEBHOOK_URL`, Slack/Discord-compatible body):
 *
 * - **new fingerprint**: a triage key (`GET /admin/errors`'s grouping) absent at the last pass;
 * - **spike**: a known key whose total occurrences grew by at least `SPIKE_MIN_OCCURRENCES` *and*
 *   by at least `SPIKE_MIN_RATIO` of its previous total since the last pass (a chronic error growing
 *   at its usual pace stays quiet, one that suddenly takes off does not);
 * - **new build**: `latestSeenBaseBuild` above `LATEST_DAEMON_PROTOCOL_BUILD` (players upload a
 *   HotS build the daemon has no exact decoder for), once per build.
 *
 * Idempotent: the per-key totals (`error_alert_snapshots`) and the one-off deliveries
 * (`alert_deliveries`) only advance once the webhook accepted the message, so a failed call
 * re-detects the same alerts at the next pass and a successful one is never repeated. The very first
 * pass (no `baseline` delivery yet) records the existing errors without notifying about every one
 * of them. A transaction-scoped advisory lock keeps two API replicas from sending the same pass.
 */

/** Minimum growth (occurrences since the last pass) for a spike. */
export const SPIKE_MIN_OCCURRENCES = 50;
/** Minimum growth relative to the previous total for a spike (0.5 = +50%). */
export const SPIKE_MIN_RATIO = 0.5;
/** Alerts listed per kind in one message; the rest are counted. */
const MAX_LISTED_PER_KIND = 10;
/** Discord rejects `content` over 2000 characters. */
const MAX_MESSAGE_LENGTH = 1900;
const BASELINE_KEY = "baseline";
const ADVISORY_LOCK_KEY = "hots-stats:error-alerts";

export interface FingerprintTotal {
  key: string;
  occurrences: number;
  affectedUsers: number;
  errorType: string;
  errorMessage: string;
  baseBuild: number | null;
  daemonVersion: string | null;
}

export type ErrorAlert =
  | ({ kind: "new-fingerprint" } & FingerprintTotal)
  | ({ kind: "spike"; previousOccurrences: number; delta: number } & FingerprintTotal)
  | { kind: "new-build"; latestSeenBaseBuild: number; latestDaemonProtocolBuild: number };

/** Fingerprint alerts of one pass: `current` totals vs. the `previous` pass's (pure). */
export function detectFingerprintAlerts(
  current: readonly FingerprintTotal[],
  previous: ReadonlyMap<string, number>,
): ErrorAlert[] {
  const alerts: ErrorAlert[] = [];
  for (const row of current) {
    const before = previous.get(row.key);
    if (before === undefined) {
      alerts.push({ kind: "new-fingerprint", ...row });
      continue;
    }
    const delta = row.occurrences - before;
    if (delta >= SPIKE_MIN_OCCURRENCES && delta >= before * SPIKE_MIN_RATIO) {
      alerts.push({ kind: "spike", ...row, previousOccurrences: before, delta });
    }
  }
  return alerts;
}

/** The new-build alert, if `latestSeenBaseBuild` is above the daemon's newest decoder (pure). */
export function detectNewBuildAlert(
  latestSeenBaseBuild: number | null,
  latestDaemonProtocolBuild: number = LATEST_DAEMON_PROTOCOL_BUILD,
): ErrorAlert | null {
  if (latestSeenBaseBuild === null || latestSeenBaseBuild <= latestDaemonProtocolBuild) return null;
  return { kind: "new-build", latestSeenBaseBuild, latestDaemonProtocolBuild };
}

/** `alert_deliveries` key of a one-off alert, null for fingerprint alerts (tracked by snapshots). */
export function deliveryKey(alert: ErrorAlert): string | null {
  return alert.kind === "new-build" ? `new-build:${alert.latestSeenBaseBuild}` : null;
}

function describeFingerprint(alert: FingerprintTotal): string {
  const build = alert.baseBuild !== null ? ` · build ${alert.baseBuild}` : "";
  const daemon = alert.daemonVersion ? ` · daemon ${alert.daemonVersion}` : "";
  const message = alert.errorMessage.length > 160 ? `${alert.errorMessage.slice(0, 157)}...` : alert.errorMessage;
  return `[${alert.errorType}${build}${daemon}] ${message}`;
}

/** Plain-text message for one pass's alerts (pure). */
export function formatAlertMessage(alerts: readonly ErrorAlert[], adminUrl: string): string {
  const lines: string[] = ["HotS Analytics -- alertes daemon"];
  const section = <T extends ErrorAlert>(title: string, items: T[], describe: (item: T) => string) => {
    if (items.length === 0) return;
    lines.push("", `${title} (${items.length})`);
    for (const item of items.slice(0, MAX_LISTED_PER_KIND)) lines.push(`- ${describe(item)}`);
    if (items.length > MAX_LISTED_PER_KIND) lines.push(`- ... et ${items.length - MAX_LISTED_PER_KIND} autre(s)`);
  };
  section(
    "Nouveau build HotS sans décodeur exact",
    alerts.filter((a) => a.kind === "new-build"),
    (a) =>
      `build ${a.latestSeenBaseBuild} reçu, décodeur le plus récent du daemon : ${a.latestDaemonProtocolBuild} (fallback en cours)`,
  );
  section(
    "Nouvelles erreurs",
    alerts.filter((a) => a.kind === "new-fingerprint"),
    (a) => `${describeFingerprint(a)} -- ${a.occurrences}x, ${a.affectedUsers} joueur(s)`,
  );
  section(
    "Pics d'occurrences",
    alerts.filter((a) => a.kind === "spike"),
    (a) => `${describeFingerprint(a)} -- +${a.delta} (${a.previousOccurrences} -> ${a.occurrences}), ${a.affectedUsers} joueur(s)`,
  );
  lines.push("", adminUrl);
  const text = lines.join("\n");
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...` : text;
}

/** Delivers one message; must throw (or reject) when it was not delivered. */
export type AlertSender = (message: string, alerts: readonly ErrorAlert[]) => Promise<void>;

/**
 * POSTs `{ text, content, alerts }` to `url`: `text` is what a Slack incoming webhook reads,
 * `content` what a Discord one reads, `alerts` the structured list for anything else. Throws on a
 * non-2xx answer or after 10 s.
 */
export function webhookSender(url: string, fetchImpl: typeof fetch = fetch): AlertSender {
  return async (message, alerts) => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: message, content: message, alerts }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Alert webhook answered ${response.status}`);
    }
  };
}

export type AlertPassStatus = "locked" | "baseline" | "sent" | "nothing" | "failed";

export interface AlertPassResult {
  status: AlertPassStatus;
  alerts: ErrorAlert[];
  error?: unknown;
}

/** Current totals per triage key, every status included (a resolved key is still a known one). */
async function currentFingerprintTotals(executor: Pick<typeof db, "select">): Promise<FingerprintTotal[]> {
  const t = daemonIngestErrors;
  const key = sql<string>`COALESCE(${t.fingerprint}, 'row:' || ${t.id}::text)`;
  const latest = <T>(column: unknown) => sql<T>`(array_agg(${column} ORDER BY ${t.lastOccurredAt} DESC))[1]`;
  return executor
    .select({
      key,
      occurrences: sql<number>`sum(${t.occurrenceCount})::integer`,
      affectedUsers: sql<number>`count(DISTINCT ${t.userId})::integer`,
      errorType: latest<string>(t.errorType),
      errorMessage: latest<string>(t.errorMessage),
      baseBuild: latest<number | null>(t.baseBuild),
      daemonVersion: latest<string | null>(t.daemonVersion),
    })
    .from(t)
    .groupBy(key);
}

/**
 * One alert pass (see the module doc). `send` is only called when there is something to say;
 * `latestSeenBaseBuild` is injectable for tests. Never throws for a webhook failure (status
 * `failed`, nothing advanced); a database error propagates to the job, which logs it.
 */
export async function runErrorAlertPass(options: {
  send: AlertSender;
  adminUrl: string;
  latestSeenBaseBuild?: () => Promise<number | null>;
}): Promise<AlertPassResult> {
  const latestSeen = await (options.latestSeenBaseBuild ?? getLatestSeenBaseBuild)();

  return db.transaction(async (tx) => {
    const [lock] = (await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtext(${ADVISORY_LOCK_KEY})) AS acquired`,
    )) as unknown as Array<{ acquired: boolean }>;
    if (!lock?.acquired) return { status: "locked" as const, alerts: [] };

    const current = await currentFingerprintTotals(tx);
    const previousRows = await tx
      .select({ key: errorAlertSnapshots.key, occurrences: errorAlertSnapshots.occurrences })
      .from(errorAlertSnapshots);
    const previous = new Map(previousRows.map((row) => [row.key, row.occurrences]));

    const candidateKeys = [BASELINE_KEY];
    const newBuild = detectNewBuildAlert(latestSeen);
    if (newBuild) candidateKeys.push(deliveryKey(newBuild)!);
    const delivered = new Set(
      (
        await tx
          .select({ key: alertDeliveries.key })
          .from(alertDeliveries)
          .where(inArray(alertDeliveries.key, candidateKeys))
      ).map((row) => row.key),
    );

    const isBaseline = !delivered.has(BASELINE_KEY);
    const alerts: ErrorAlert[] = [];
    if (newBuild && !delivered.has(deliveryKey(newBuild)!)) alerts.push(newBuild);
    if (!isBaseline) alerts.push(...detectFingerprintAlerts(current, previous));

    if (alerts.length > 0) {
      try {
        await options.send(formatAlertMessage(alerts, options.adminUrl), alerts);
      } catch (error) {
        return { status: "failed" as const, alerts, error };
      }
    }

    // Delivered (or nothing to deliver): advance the state, in the same transaction.
    const now = new Date();
    for (let i = 0; i < current.length; i += 1000) {
      await tx
        .insert(errorAlertSnapshots)
        .values(current.slice(i, i + 1000).map((row) => ({ key: row.key, occurrences: row.occurrences, updatedAt: now })))
        .onConflictDoUpdate({
          target: errorAlertSnapshots.key,
          set: { occurrences: sql`excluded.occurrences`, updatedAt: now },
        });
    }
    // Keys whose errors were purged (resolved > 90 days): forget them, a recurrence is news again.
    await tx.execute(sql`
      DELETE FROM ${errorAlertSnapshots} s
      WHERE NOT EXISTS (
        SELECT 1 FROM ${daemonIngestErrors} e
        WHERE COALESCE(e.fingerprint, 'row:' || e.id::text) = s.key
      )
    `);
    const deliveries = [
      ...(isBaseline ? [{ key: BASELINE_KEY, deliveredAt: now, detail: { fingerprints: current.length } }] : []),
      ...alerts.flatMap((alert) => {
        const key = deliveryKey(alert);
        return key ? [{ key, deliveredAt: now, detail: alert }] : [];
      }),
    ];
    if (deliveries.length > 0) {
      await tx.insert(alertDeliveries).values(deliveries).onConflictDoNothing();
    }

    const status: AlertPassStatus = alerts.length > 0 ? "sent" : isBaseline ? "baseline" : "nothing";
    return { status, alerts };
  });
}
