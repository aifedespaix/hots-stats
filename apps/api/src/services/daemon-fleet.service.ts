import {
  daemonOutdatedResponses,
  daemonReleaseRetractions,
  daemonVersionSightings,
  db,
  personalAccessTokens,
} from "@hots-stats/db";
import { and, asc, eq, gte, isNull, sql } from "drizzle-orm";
import {
  ACTIVE_DAEMON_WINDOW_DAYS,
  DAEMON_SIGHTING_THROTTLE_MINUTES,
  LAST_HEADERLESS_DAEMON_VERSION,
  MIN_DAEMON_VERSION,
} from "../constants";
import { type DaemonChannel, isDaemonOutdated } from "../lib/daemon-version";
import { compareDaemonVersionsDesc } from "./daemon-errors.service";

/**
 * The installed base: which daemon release (and update channel) each token -- one install -- runs,
 * recorded by the auth middleware (middleware/auth-token.ts) from `X-Daemon-Version` /
 * `X-Daemon-Channel`, plus the 426s `POST /ingest` serves and the retracted releases. Backs the
 * adoption section of /admin/releases, the release gate (release-gate.service.ts) and the
 * release alerts of the error-alert job.
 */

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// ---------------------------------------------------------------------------------------------
// Recording (hot path: every daemon request)
// ---------------------------------------------------------------------------------------------

export interface TokenUseState {
  lastUsedAt: Date | null;
  lastDaemonVersion: string | null;
  lastDaemonChannel: string | null;
  lastDaemonSeenAt: Date | null;
}

export interface ObservedDaemon {
  /** Declared `X-Daemon-Version`, null when the request carried none. */
  version: string | null;
  channel: DaemonChannel | null;
}

export interface TokenUsePlan {
  /** Write `last_used_at`. */
  touchToken: boolean;
  /** Write `last_daemon_*` and upsert the (token, version) sighting. */
  recordDaemon: boolean;
}

/**
 * Whether a request needs any write (pure). Nothing is written while the stored state is fresher
 * than `throttleMinutes` and says the same thing; a new version or channel is written at once (an
 * update or a channel switch must show up in the adoption view right away, not ten minutes later).
 */
export function planTokenUse(
  state: TokenUseState,
  observed: ObservedDaemon,
  now: Date,
  throttleMinutes: number = DAEMON_SIGHTING_THROTTLE_MINUTES,
): TokenUsePlan {
  const stale = (at: Date | null) => at === null || now.getTime() - at.getTime() >= throttleMinutes * MINUTE_MS;
  const recordDaemon =
    observed.version !== null &&
    (stale(state.lastDaemonSeenAt) ||
      state.lastDaemonVersion !== observed.version ||
      state.lastDaemonChannel !== observed.channel);
  return { touchToken: recordDaemon || stale(state.lastUsedAt), recordDaemon };
}

/** Applies a `planTokenUse` plan. A no-op plan costs nothing. */
export async function recordTokenUse(
  token: { tokenId: string; userId: string },
  observed: ObservedDaemon,
  plan: TokenUsePlan,
  now: Date = new Date(),
): Promise<void> {
  if (!plan.touchToken && !plan.recordDaemon) return;
  await db.transaction(async (tx) => {
    await tx
      .update(personalAccessTokens)
      .set({
        lastUsedAt: now,
        ...(plan.recordDaemon && observed.version !== null
          ? { lastDaemonVersion: observed.version, lastDaemonChannel: observed.channel, lastDaemonSeenAt: now }
          : {}),
      })
      .where(eq(personalAccessTokens.id, token.tokenId));
    if (plan.recordDaemon && observed.version !== null) {
      await tx
        .insert(daemonVersionSightings)
        .values({
          tokenId: token.tokenId,
          userId: token.userId,
          daemonVersion: observed.version,
          channel: observed.channel,
          firstSeenAt: now,
          lastSeenAt: now,
        })
        .onConflictDoUpdate({
          target: [daemonVersionSightings.tokenId, daemonVersionSightings.daemonVersion],
          set: { channel: observed.channel, lastSeenAt: now },
        });
    }
  });
}

/** Counts one `426 daemon_outdated` answer in its hour bucket (routes/ingest.ts). */
export async function recordOutdatedResponse(daemonVersion: string, now: Date = new Date()): Promise<void> {
  const hour = new Date(Math.floor(now.getTime() / (60 * MINUTE_MS)) * 60 * MINUTE_MS);
  await db
    .insert(daemonOutdatedResponses)
    .values({ hour, daemonVersion: daemonVersion.slice(0, 32), count: 1 })
    .onConflictDoUpdate({
      target: [daemonOutdatedResponses.hour, daemonOutdatedResponses.daemonVersion],
      set: { count: sql`${daemonOutdatedResponses.count} + 1` },
    });
}

// ---------------------------------------------------------------------------------------------
// Retractions
// ---------------------------------------------------------------------------------------------

export interface RetractionRow {
  daemonVersion: string;
  reason: string;
  retractedAt: string;
}

export async function listRetractions(): Promise<RetractionRow[]> {
  const rows = await db
    .select({
      daemonVersion: daemonReleaseRetractions.daemonVersion,
      reason: daemonReleaseRetractions.reason,
      retractedAt: daemonReleaseRetractions.retractedAt,
    })
    .from(daemonReleaseRetractions);
  return rows
    .sort((a, b) => compareDaemonVersionsDesc(a.daemonVersion, b.daemonVersion))
    .map((row) => ({ ...row, retractedAt: row.retractedAt.toISOString() }));
}

/** `GET /ingest/version`'s `retractedDaemonVersions`. */
export async function listRetractedDaemonVersions(): Promise<string[]> {
  return (await listRetractions()).map((row) => row.daemonVersion);
}

/** Records a retraction (idempotent: retracting again only updates the reason). */
export async function retractDaemonVersion(daemonVersion: string, reason: string, userId: string | null): Promise<void> {
  await db
    .insert(daemonReleaseRetractions)
    .values({ daemonVersion, reason, retractedBy: userId })
    .onConflictDoUpdate({ target: daemonReleaseRetractions.daemonVersion, set: { reason } });
}

/** Cancels a retraction; returns whether one existed. */
export async function cancelRetraction(daemonVersion: string): Promise<boolean> {
  const deleted = await db
    .delete(daemonReleaseRetractions)
    .where(eq(daemonReleaseRetractions.daemonVersion, daemonVersion))
    .returning({ daemonVersion: daemonReleaseRetractions.daemonVersion });
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------------------------
// Adoption view
// ---------------------------------------------------------------------------------------------

export interface ActiveInstall {
  userId: string;
  /** Null: active, but no `X-Daemon-Version` seen within the window (a daemon <= LAST_HEADERLESS). */
  daemonVersion: string | null;
  channel: string | null;
  lastSeenAt: Date;
}

export interface AdoptionRow {
  daemonVersion: string;
  /** "stable", "beta", or "unknown" (daemon older than `X-Daemon-Channel`). */
  channel: string;
  installs: number;
  players: number;
  lastSeenAt: string;
}

export interface BlockedEstimate {
  minDaemonVersion: string;
  installs: number;
  players: number;
  /** Of the active players, how many would have *every* install blocked (nothing left syncing). */
  playersFullyBlocked: number;
}

/** Adoption rows: active installs per (version, channel), newest version first (pure). */
export function aggregateAdoption(installs: readonly ActiveInstall[]): AdoptionRow[] {
  const rows = new Map<string, { daemonVersion: string; channel: string; installs: number; users: Set<string>; lastSeenAt: Date }>();
  for (const install of installs) {
    const daemonVersion = install.daemonVersion ?? `<=${LAST_HEADERLESS_DAEMON_VERSION}`;
    const channel = install.channel ?? "unknown";
    const key = `${daemonVersion}|${channel}`;
    const row = rows.get(key) ?? { daemonVersion, channel, installs: 0, users: new Set<string>(), lastSeenAt: install.lastSeenAt };
    row.installs += 1;
    row.users.add(install.userId);
    if (install.lastSeenAt > row.lastSeenAt) row.lastSeenAt = install.lastSeenAt;
    rows.set(key, row);
  }
  const numericPart = (v: string) => v.replace(/^<=/, "");
  return [...rows.values()]
    .sort(
      (a, b) =>
        compareDaemonVersionsDesc(numericPart(a.daemonVersion), numericPart(b.daemonVersion)) ||
        a.channel.localeCompare(b.channel),
    )
    .map(({ users, lastSeenAt, ...row }) => ({ ...row, players: users.size, lastSeenAt: lastSeenAt.toISOString() }));
}

/**
 * How many active installs / players a given `MIN_DAEMON_VERSION` would refuse (pure). An install
 * without a recorded version is a header-less daemon, judged as `LAST_HEADERLESS_DAEMON_VERSION`
 * exactly like `POST /ingest` does.
 */
export function estimateBlocked(installs: readonly ActiveInstall[], minDaemonVersion: string): BlockedEstimate {
  const blockedUsers = new Set<string>();
  const okUsers = new Set<string>();
  let blockedInstalls = 0;
  for (const install of installs) {
    if (isDaemonOutdated(install.daemonVersion ?? LAST_HEADERLESS_DAEMON_VERSION, minDaemonVersion)) {
      blockedInstalls += 1;
      blockedUsers.add(install.userId);
    } else {
      okUsers.add(install.userId);
    }
  }
  return {
    minDaemonVersion,
    installs: blockedInstalls,
    players: blockedUsers.size,
    playersFullyBlocked: [...blockedUsers].filter((user) => !okUsers.has(user)).length,
  };
}

/** Installs (tokens) used within the last `windowDays`, with the daemon version seen in that window. */
export async function getActiveInstalls(now: Date = new Date(), windowDays = ACTIVE_DAEMON_WINDOW_DAYS): Promise<ActiveInstall[]> {
  const since = new Date(now.getTime() - windowDays * DAY_MS);
  const t = personalAccessTokens;
  const rows = await db
    .select({
      userId: t.userId,
      lastUsedAt: t.lastUsedAt,
      lastDaemonVersion: t.lastDaemonVersion,
      lastDaemonChannel: t.lastDaemonChannel,
      lastDaemonSeenAt: t.lastDaemonSeenAt,
    })
    .from(t)
    .where(and(isNull(t.revokedAt), gte(t.lastUsedAt, since)));
  return rows.map((row) => {
    const versioned = row.lastDaemonSeenAt !== null && row.lastDaemonSeenAt >= since;
    return {
      userId: row.userId,
      daemonVersion: versioned ? row.lastDaemonVersion : null,
      channel: versioned ? row.lastDaemonChannel : null,
      lastSeenAt: row.lastUsedAt!,
    };
  });
}

export interface OutdatedResponseTotals {
  last24h: number;
  previous24h: number;
  last7d: number;
  /** Last 7 days, per refused version, most refused first. */
  byVersion: { daemonVersion: string; count: number; lastHour: string }[];
}

export async function getOutdatedResponseTotals(now: Date = new Date()): Promise<OutdatedResponseTotals> {
  const t = daemonOutdatedResponses;
  const at = (ms: number) => new Date(now.getTime() - ms);
  // Raw `sql` parameters must be strings for postgres-js (a Date isn't serialized there).
  const ts = (ms: number) => sql`${at(ms).toISOString()}::timestamptz`;
  const [totals] = await db
    .select({
      last24h: sql<number>`coalesce(sum(${t.count}) FILTER (WHERE ${t.hour} > ${ts(DAY_MS)}), 0)::integer`,
      previous24h: sql<number>`coalesce(sum(${t.count}) FILTER (WHERE ${t.hour} > ${ts(2 * DAY_MS)} AND ${t.hour} <= ${ts(DAY_MS)}), 0)::integer`,
      last7d: sql<number>`coalesce(sum(${t.count}) FILTER (WHERE ${t.hour} > ${ts(7 * DAY_MS)}), 0)::integer`,
    })
    .from(t)
    .where(and(gte(t.hour, at(7 * DAY_MS)), sql`${t.hour} <= ${now.toISOString()}::timestamptz`));
  const byVersion = await db
    .select({
      daemonVersion: t.daemonVersion,
      count: sql<number>`sum(${t.count})::integer`,
      lastHour: sql<Date>`max(${t.hour})`,
    })
    .from(t)
    .where(and(gte(t.hour, at(7 * DAY_MS)), sql`${t.hour} <= ${now.toISOString()}::timestamptz`))
    .groupBy(t.daemonVersion)
    .orderBy(sql`sum(${t.count}) DESC`, asc(t.daemonVersion));
  return {
    last24h: totals?.last24h ?? 0,
    previous24h: totals?.previous24h ?? 0,
    last7d: totals?.last7d ?? 0,
    byVersion: byVersion.map((row) => ({ ...row, lastHour: new Date(row.lastHour).toISOString() })),
  };
}

export interface FleetOverview {
  activeWindowDays: number;
  currentMinDaemonVersion: string;
  activeInstalls: number;
  activePlayers: number;
  versions: AdoptionRow[];
  blocked: BlockedEstimate;
  outdatedResponses: OutdatedResponseTotals;
  retractions: RetractionRow[];
}

/** `GET /admin/releases`: adoption per version and channel, a MIN_DAEMON_VERSION what-if, recent 426s. */
export async function getFleetOverview(params: { minDaemonVersion?: string; now?: Date } = {}): Promise<FleetOverview> {
  const now = params.now ?? new Date();
  const installs = await getActiveInstalls(now);
  return {
    activeWindowDays: ACTIVE_DAEMON_WINDOW_DAYS,
    currentMinDaemonVersion: MIN_DAEMON_VERSION,
    activeInstalls: installs.length,
    activePlayers: new Set(installs.map((i) => i.userId)).size,
    versions: aggregateAdoption(installs),
    blocked: estimateBlocked(installs, params.minDaemonVersion ?? MIN_DAEMON_VERSION),
    outdatedResponses: await getOutdatedResponseTotals(now),
    retractions: await listRetractions(),
  };
}
