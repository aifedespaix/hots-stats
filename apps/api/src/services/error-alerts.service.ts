import { createHash } from "node:crypto";
import { alertDeliveries, daemonIngestErrors, db, errorAlertSnapshots } from "@hots-stats/db";
import { inArray, sql } from "drizzle-orm";
import {
  LATEST_DAEMON_PROTOCOL_BUILD,
  OUTDATED_SPIKE_MIN_RESPONSES,
  OUTDATED_SPIKE_RATIO,
  STALE_BETA_DAYS,
} from "../constants";
import type { NewSignature } from "../lib/release-gate";
import { getOutdatedResponseTotals } from "./daemon-fleet.service";
import { getLatestSeenBaseBuild } from "./ingested-builds.service";
import { type BetaRelease, getCurrentBetas, getNewSignatures } from "./release-gate.service";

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
 *   HotS build the daemon has no exact decoder for), once per build;
 * - **beta regression**: a release currently in beta (release-gate.service.ts' `getCurrentBetas`)
 *   reports an error signature no older release ever reported -- once per (release, signature);
 * - **stale beta**: the newest beta has been running for more than `STALE_BETA_DAYS` without being
 *   promoted (no stable-channel daemon on it yet) -- once per release;
 * - **426 rise**: `426 daemon_outdated` answers over the last 24 h reach `OUTDATED_SPIKE_MIN_RESPONSES`
 *   *and* `OUTDATED_SPIKE_RATIO` times the 24 h before -- at most once per UTC day.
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
  | { kind: "new-build"; latestSeenBaseBuild: number; latestDaemonProtocolBuild: number }
  | ({ kind: "beta-new-signature"; daemonVersion: string } & NewSignature)
  | { kind: "stale-beta"; daemonVersion: string; firstSeenAt: string; days: number; players: number }
  | { kind: "outdated-spike"; day: string; last24h: number; previous24h: number };

/** Release-level inputs of a pass (injectable for tests): see `loadReleaseSignals`. */
export interface ReleaseSignals {
  /** Newest first, as `getCurrentBetas` returns them, each with its new error signatures. */
  betas: (BetaRelease & { newSignatures: NewSignature[] })[];
  outdated: { last24h: number; previous24h: number };
}

/** How many current betas a pass inspects for new signatures (newest first). */
const MAX_BETAS_INSPECTED = 5;

/** The release signals of the database, as of `now`. */
export async function loadReleaseSignals(now: Date): Promise<ReleaseSignals> {
  const betas = (await getCurrentBetas()).slice(0, MAX_BETAS_INSPECTED);
  const withSignatures = await Promise.all(
    betas.map(async (beta) => ({ ...beta, newSignatures: await getNewSignatures(beta.daemonVersion) })),
  );
  const outdated = await getOutdatedResponseTotals(now);
  return { betas: withSignatures, outdated: { last24h: outdated.last24h, previous24h: outdated.previous24h } };
}

/** Release alerts of one pass (pure): new signatures of every beta, the newest beta if stale, a 426 rise. */
export function detectReleaseAlerts(signals: ReleaseSignals, now: Date): ErrorAlert[] {
  const alerts: ErrorAlert[] = [];
  for (const beta of signals.betas) {
    for (const signature of beta.newSignatures) {
      alerts.push({ kind: "beta-new-signature", daemonVersion: beta.daemonVersion, ...signature });
    }
  }
  const newest = signals.betas[0];
  if (newest) {
    const days = (now.getTime() - newest.firstSeenAt.getTime()) / (24 * 60 * 60 * 1000);
    if (days > STALE_BETA_DAYS) {
      alerts.push({
        kind: "stale-beta",
        daemonVersion: newest.daemonVersion,
        firstSeenAt: newest.firstSeenAt.toISOString(),
        days: Math.floor(days),
        players: newest.players,
      });
    }
  }
  const { last24h, previous24h } = signals.outdated;
  if (last24h >= OUTDATED_SPIKE_MIN_RESPONSES && last24h >= previous24h * OUTDATED_SPIKE_RATIO) {
    alerts.push({ kind: "outdated-spike", day: now.toISOString().slice(0, 10), last24h, previous24h });
  }
  return alerts;
}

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
  switch (alert.kind) {
    case "new-build":
      return `new-build:${alert.latestSeenBaseBuild}`;
    case "beta-new-signature":
      return `beta-signature:${alert.daemonVersion}:${createHash("sha1").update(alert.signature).digest("hex").slice(0, 24)}`;
    case "stale-beta":
      return `stale-beta:${alert.daemonVersion}`;
    case "outdated-spike":
      return `outdated-spike:${alert.day}`;
    default:
      return null;
  }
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
    "Bêta : nouvelles erreurs introduites",
    alerts.filter((a) => a.kind === "beta-new-signature"),
    (a) =>
      `v${a.daemonVersion} [${a.errorType}] ${a.errorMessage.length > 160 ? `${a.errorMessage.slice(0, 157)}...` : a.errorMessage} -- ${a.occurrences}x, ${a.affectedPlayers} joueur(s)`,
  );
  section(
    "Bêta non promue",
    alerts.filter((a) => a.kind === "stale-beta"),
    (a) => `v${a.daemonVersion} en bêta depuis ${a.days} jours (${a.players} joueur(s)) : la promouvoir ou la retirer`,
  );
  section(
    "Hausse des 426 (daemon trop ancien)",
    alerts.filter((a) => a.kind === "outdated-spike"),
    (a) => `${a.last24h} réponse(s) 426 sur 24 h (contre ${a.previous24h} les 24 h précédentes)`,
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
  releaseSignals?: (now: Date) => Promise<ReleaseSignals>;
  now?: Date;
}): Promise<AlertPassResult> {
  const now = options.now ?? new Date();
  const latestSeen = await (options.latestSeenBaseBuild ?? getLatestSeenBaseBuild)();
  const releaseAlerts = detectReleaseAlerts(await (options.releaseSignals ?? loadReleaseSignals)(now), now);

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

    const newBuild = detectNewBuildAlert(latestSeen);
    const oneOff = [...(newBuild ? [newBuild] : []), ...releaseAlerts];
    const candidateKeys = [BASELINE_KEY, ...oneOff.map((alert) => deliveryKey(alert)!)];
    const delivered = new Set(
      (
        await tx
          .select({ key: alertDeliveries.key })
          .from(alertDeliveries)
          .where(inArray(alertDeliveries.key, candidateKeys))
      ).map((row) => row.key),
    );

    const isBaseline = !delivered.has(BASELINE_KEY);
    const pending = oneOff.filter((alert) => !delivered.has(deliveryKey(alert)!));
    const alerts: ErrorAlert[] = [];
    // The baseline pass records what a beta already introduced without notifying it, like the
    // fingerprints; a new build, a stale beta or a 426 rise are current facts, sent either way.
    alerts.push(...pending.filter((alert) => !(isBaseline && alert.kind === "beta-new-signature")));
    const silentlyRecorded = pending.filter((alert) => isBaseline && alert.kind === "beta-new-signature");
    if (!isBaseline) alerts.push(...detectFingerprintAlerts(current, previous));

    if (alerts.length > 0) {
      try {
        await options.send(formatAlertMessage(alerts, options.adminUrl), alerts);
      } catch (error) {
        return { status: "failed" as const, alerts, error };
      }
    }

    // Delivered (or nothing to deliver): advance the state, in the same transaction.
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
      ...[...alerts, ...silentlyRecorded].flatMap((alert) => {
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
