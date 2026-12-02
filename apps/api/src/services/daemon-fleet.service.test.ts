import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  daemonOutdatedResponses,
  daemonVersionSightings,
  db,
  personalAccessTokens,
  users,
} from "@hots-stats/db";
import { eq, inArray, like } from "drizzle-orm";
import { Hono } from "hono";
import { DAEMON_SIGHTING_THROTTLE_MINUTES, LAST_HEADERLESS_DAEMON_VERSION } from "../constants";
import { DAEMON_CHANNEL_HEADER, DAEMON_VERSION_HEADER } from "../lib/daemon-version";
import { hashToken } from "../lib/tokens";
import { authToken } from "../middleware/auth-token";
import { ingestRoute } from "../routes/ingest";
import {
  type ActiveInstall,
  aggregateAdoption,
  cancelRetraction,
  estimateBlocked,
  getActiveInstalls,
  getOutdatedResponseTotals,
  listRetractedDaemonVersions,
  planTokenUse,
  recordOutdatedResponse,
  retractDaemonVersion,
} from "./daemon-fleet.service";

const MINUTE = 60 * 1000;
const now = new Date("2026-12-02T12:00:00.000Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);

describe("planTokenUse", () => {
  const fresh = {
    lastUsedAt: ago(1),
    lastDaemonVersion: "1.0.74",
    lastDaemonChannel: "beta",
    lastDaemonSeenAt: ago(1),
  };

  test("nothing to write while the state is fresh and unchanged", () => {
    expect(planTokenUse(fresh, { version: "1.0.74", channel: "beta" }, now)).toEqual({
      touchToken: false,
      recordDaemon: false,
    });
  });

  test("a new version or channel is written at once", () => {
    expect(planTokenUse(fresh, { version: "1.0.75", channel: "beta" }, now).recordDaemon).toBe(true);
    expect(planTokenUse(fresh, { version: "1.0.74", channel: "stable" }, now).recordDaemon).toBe(true);
  });

  test("a stale state is refreshed once per throttle window", () => {
    const stale = {
      ...fresh,
      lastUsedAt: ago(DAEMON_SIGHTING_THROTTLE_MINUTES),
      lastDaemonSeenAt: ago(DAEMON_SIGHTING_THROTTLE_MINUTES),
    };
    expect(planTokenUse(stale, { version: "1.0.74", channel: "beta" }, now)).toEqual({
      touchToken: true,
      recordDaemon: true,
    });
  });

  test("a request without X-Daemon-Version only touches last_used_at, throttled", () => {
    expect(planTokenUse(fresh, { version: null, channel: null }, now)).toEqual({ touchToken: false, recordDaemon: false });
    const never = { lastUsedAt: null, lastDaemonVersion: null, lastDaemonChannel: null, lastDaemonSeenAt: null };
    expect(planTokenUse(never, { version: null, channel: null }, now)).toEqual({ touchToken: true, recordDaemon: false });
  });
});

const install = (userId: string, daemonVersion: string | null, channel: string | null = "stable"): ActiveInstall => ({
  userId,
  daemonVersion,
  channel,
  lastSeenAt: now,
});

describe("aggregateAdoption", () => {
  test("counts installs and distinct players per version and channel, newest version first", () => {
    const rows = aggregateAdoption([
      install("a", "1.0.74"),
      install("a", "1.0.74"),
      install("b", "1.0.74"),
      install("c", "1.0.75", "beta"),
      install("d", null, null),
    ]);
    expect(rows.map(({ lastSeenAt: _, ...row }) => row)).toEqual([
      { daemonVersion: "1.0.75", channel: "beta", installs: 1, players: 1 },
      { daemonVersion: "1.0.74", channel: "stable", installs: 3, players: 2 },
      { daemonVersion: `<=${LAST_HEADERLESS_DAEMON_VERSION}`, channel: "unknown", installs: 1, players: 1 },
    ]);
  });
});

describe("estimateBlocked", () => {
  test("counts installs below the minimum, header-less ones judged as the last header-less release", () => {
    const installs = [install("a", "1.0.80"), install("a", "1.0.70"), install("b", "1.0.79"), install("c", null)];
    expect(estimateBlocked(installs, "1.0.80")).toEqual({
      minDaemonVersion: "1.0.80",
      installs: 3,
      players: 3,
      playersFullyBlocked: 2,
    });
    expect(estimateBlocked(installs, LAST_HEADERLESS_DAEMON_VERSION).installs).toBe(1);
  });
});

// Real-Postgres tests (see replay-ingest.service.test.ts). Skipped without DATABASE_URL.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("installed base (database)", () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const version = (patch: number) => `880.${Number.parseInt(runId, 16) % 1000}.${patch}`;
  let userId: string;
  let tokenId: string;
  const token = `hots_pat_fleet_${runId}`;

  const app = new Hono().use("*", authToken).get("/", (c) => c.text("ok"));
  const call = (headers: Record<string, string> = {}) =>
    app.request("/", { headers: { Authorization: `Bearer ${token}`, ...headers } });

  beforeAll(async () => {
    const [user] = await db.insert(users).values({ displayName: `fleet-${runId}` }).returning({ id: users.id });
    userId = user!.id;
    const [row] = await db
      .insert(personalAccessTokens)
      .values({ userId, name: "fleet", tokenHash: hashToken(token) })
      .returning({ id: personalAccessTokens.id });
    tokenId = row!.id;
  });

  afterAll(async () => {
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(daemonOutdatedResponses).where(like(daemonOutdatedResponses.daemonVersion, `${version(0).split(".").slice(0, 2).join(".")}.%`));
    await cancelRetraction(version(9));
  });

  async function tokenRow() {
    const [row] = await db.select().from(personalAccessTokens).where(eq(personalAccessTokens.id, tokenId));
    return row!;
  }

  test("the auth middleware records the daemon's version and channel, then throttles", async () => {
    expect((await call({ [DAEMON_VERSION_HEADER]: version(1), [DAEMON_CHANNEL_HEADER]: "beta" })).status).toBe(200);
    const first = await tokenRow();
    expect(first).toMatchObject({ lastDaemonVersion: version(1), lastDaemonChannel: "beta" });
    expect(first.lastDaemonSeenAt).not.toBeNull();

    // Same version and channel within the throttle window: no write at all.
    await call({ [DAEMON_VERSION_HEADER]: version(1), [DAEMON_CHANNEL_HEADER]: "beta" });
    await call({});
    const second = await tokenRow();
    expect(second.lastDaemonSeenAt).toEqual(first.lastDaemonSeenAt);
    expect(second.lastUsedAt).toEqual(first.lastUsedAt);

    // An update is written at once, and keeps the previous version's sighting.
    await call({ [DAEMON_VERSION_HEADER]: version(2), [DAEMON_CHANNEL_HEADER]: "garbage" });
    expect(await tokenRow()).toMatchObject({ lastDaemonVersion: version(2), lastDaemonChannel: null });
    const sightings = await db
      .select({ daemonVersion: daemonVersionSightings.daemonVersion, channel: daemonVersionSightings.channel })
      .from(daemonVersionSightings)
      .where(eq(daemonVersionSightings.tokenId, tokenId));
    expect(sightings.sort((a, b) => a.daemonVersion.localeCompare(b.daemonVersion))).toEqual([
      { daemonVersion: version(1), channel: "beta" },
      { daemonVersion: version(2), channel: null },
    ]);

    const installs = await getActiveInstalls();
    expect(installs.filter((i) => i.userId === userId).map((i) => i.daemonVersion)).toEqual([version(2)]);
  });

  test("426s are counted per hour and summed over the last 24 h / the 24 h before", async () => {
    const at = new Date("2091-03-01T12:30:00.000Z");
    for (let i = 0; i < 3; i++) await recordOutdatedResponse(version(0), at);
    await recordOutdatedResponse(version(0), new Date(at.getTime() - 30 * 60 * MINUTE));
    const totals = await getOutdatedResponseTotals(new Date(at.getTime() + MINUTE));
    expect(totals).toMatchObject({ last24h: 3, previous24h: 1, last7d: 4 });
    expect(totals.byVersion).toEqual([{ daemonVersion: version(0), count: 4, lastHour: "2091-03-01T12:00:00.000Z" }]);
  });

  test("POST /ingest counts the 426 it serves", async () => {
    const before = await getOutdatedResponseTotals();
    const response = await ingestRoute.request("/", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, [DAEMON_VERSION_HEADER]: "0.0.1", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(426);
    expect((await getOutdatedResponseTotals()).last24h).toBe(before.last24h + 1);
    await db.delete(daemonOutdatedResponses).where(inArray(daemonOutdatedResponses.daemonVersion, ["0.0.1"]));
  });

  test("a retraction is announced by GET /ingest/version until cancelled", async () => {
    await retractDaemonVersion(version(9), "crash au démarrage", userId);
    await retractDaemonVersion(version(9), "crash au démarrage (bis)", userId);
    const announced = async () =>
      ((await (await ingestRoute.request("/version", { headers: { Authorization: `Bearer ${token}` } })).json()) as {
        retractedDaemonVersions: string[];
      }).retractedDaemonVersions;
    expect(await announced()).toContain(version(9));
    expect(await listRetractedDaemonVersions()).toContain(version(9));
    expect(await cancelRetraction(version(9))).toBe(true);
    expect(await announced()).not.toContain(version(9));
    expect(await cancelRetraction(version(9))).toBe(false);
  });
});
