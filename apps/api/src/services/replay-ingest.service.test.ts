import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, knownBuilds, matchPlayers, matches, personalAccessTokens, userAccounts, users } from "@hots-stats/db";
import type { ReplayPayload } from "@hots-stats/shared-types";
import { and, eq, inArray } from "drizzle-orm";
import { MIN_DAEMON_VERSION } from "../constants";
import { DAEMON_VERSION_HEADER } from "../lib/daemon-version";
import { hashToken } from "../lib/tokens";
import { MAX_INGEST_BODY_BYTES, ingestRoute } from "../routes/ingest";
import { ingestReplayPayload } from "./replay-ingest.service";
import { getDecoderProvenanceOverview, getNewBuildAlert } from "./decoder-provenance.service";
import { markBuildVerified } from "./quarantine.service";
import { mayOverwriteMatch } from "./replay-upsert.service";

// Integration tests against a real Postgres (see scripts/test-db-up.ts / the
// CI `test` job). Skipped when no DATABASE_URL is configured.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

describe("mayOverwriteMatch", () => {
  const base = { uploaderUserId: "u1", originalUploaderUserId: "u0", rosterBattletags: ["A#1", "B#2"] };

  test("the original uploader may always overwrite", () => {
    expect(mayOverwriteMatch({ ...base, originalUploaderUserId: "u1", uploaderBattletags: [] })).toBe(true);
  });

  test("a player of the match may overwrite", () => {
    expect(mayOverwriteMatch({ ...base, uploaderBattletags: ["Z#9", "B#2"] })).toBe(true);
  });

  test("anyone else may not", () => {
    expect(mayOverwriteMatch({ ...base, uploaderBattletags: ["Z#9"] })).toBe(false);
    expect(mayOverwriteMatch({ ...base, originalUploaderUserId: null, uploaderBattletags: [] })).toBe(false);
  });
});

maybe("ingestReplayPayload (database)", () => {
  // Unique per run so fingerprints never collide with leftovers of a previous run.
  const runId = crypto.randomUUID().slice(0, 8);
  const roster = Array.from({ length: 10 }, (_, i) => `T${runId}P${i}#${1000 + i}`);
  const userIds: string[] = [];
  const matchIds = new Set<string>();

  async function createUser(label: string, linkedBattletag?: string): Promise<string> {
    const [user] = await db
      .insert(users)
      .values({ displayName: `ingest-test-${label}-${runId}` })
      .returning({ id: users.id });
    userIds.push(user!.id);
    if (linkedBattletag) {
      await db
        .insert(userAccounts)
        .values({ userId: user!.id, battletag: linkedBattletag, isPrimary: true, source: "manual" });
    }
    return user!.id;
  }

  function payload(overrides: Partial<ReplayPayload> = {}): Record<string, unknown> {
    return {
      replayHash: `${runId}${"0".repeat(56)}`,
      parserVersion: "1.19",
      map: "sky-temple",
      gameMode: "QuickMatch",
      region: "2",
      gameVersion: "2.55.15.96477",
      playedAt: "2026-08-14T20:15:00.000Z",
      durationSeconds: 1200,
      players: roster.map((battletag, i) => ({
        battletag,
        heroId: ["abathur", "alarak", "alexstrasza"][i % 3]!,
        team: i < 5 ? 0 : 1,
        winner: i < 5,
        kills: i,
        deaths: 2,
        assists: 3,
        heroDamage: 10_000 + i,
        siegeDamage: 20_000 + i,
        healing: 0,
        selfHealing: 100 + i,
        damageTaken: 15_000 + i,
        experienceContribution: 5_000 + i,
        talents: [{ tier: 1, talentId: "T1", talentName: "Talent" }],
      })),
      ...overrides,
    };
  }

  async function heroDamageOf(matchId: string, battletag: string): Promise<number | undefined> {
    const [row] = await db
      .select({ heroDamage: matchPlayers.heroDamage })
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, matchId), eq(matchPlayers.battletag, battletag)));
    return row?.heroDamage;
  }

  let ownerId = "";
  let teammateId = "";
  let strangerId = "";

  beforeAll(async () => {
    ownerId = await createUser("owner", roster[0]);
    teammateId = await createUser("teammate", roster[1]);
    strangerId = await createUser("stranger");
  });

  // A build number no real replay has, verified by the int4 test below (so DefaultAdapter is used
  // directly instead of the quarantine fallback), removed afterwards.
  const testBuild = 2_000_000_000 + Number.parseInt(runId.slice(0, 6), 16);

  afterAll(async () => {
    await db.delete(knownBuilds).where(eq(knownBuilds.baseBuild, testBuild));
    if (matchIds.size > 0) await db.delete(matches).where(inArray(matches.id, [...matchIds]));
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
  });

  test("first upload inserts, an identical re-upload is a no-op", async () => {
    const first = await ingestReplayPayload(payload(), ownerId);
    expect(first).toMatchObject({ status: "processed", upserted: true });
    if (first.status !== "processed") throw new Error("unreachable");
    matchIds.add(first.matchId);

    const second = await ingestReplayPayload(payload(), ownerId);
    expect(second).toEqual({ status: "processed", upserted: false, reason: "stale_version", matchId: first.matchId });
  });

  test("a stranger's higher parserVersion cannot rewrite someone else's match", async () => {
    const forged = payload({
      replayHash: `${runId}${"f".repeat(56)}`,
      parserVersion: "99.0",
      players: (payload().players as ReplayPayload["players"]).map((p, i) => ({ ...p, heroDamage: 1 + i })),
    });
    const result = await ingestReplayPayload(forged, strangerId);
    expect(result).toMatchObject({ status: "processed", upserted: false, reason: "not_participant" });
    if (result.status !== "processed") throw new Error("unreachable");
    expect(await heroDamageOf(result.matchId, roster[3]!)).toBe(10_003);
  });

  test("a player of the match can overwrite it with a newer parser", async () => {
    const newer = payload({
      replayHash: `${runId}${"e".repeat(56)}`,
      parserVersion: "1.20",
      players: (payload().players as ReplayPayload["players"]).map((p) => ({ ...p, heroDamage: p.heroDamage + 1 })),
    });
    const result = await ingestReplayPayload(newer, teammateId);
    expect(result).toMatchObject({ status: "processed", upserted: true });
    if (result.status !== "processed") throw new Error("unreachable");
    expect(await heroDamageOf(result.matchId, roster[3]!)).toBe(10_004);
  });

  test("concurrent uploads of the same new game by two teammates store it once, without an error", async () => {
    const otherRoster = roster.map((battletag) => battletag.replace("P", "Q"));
    const owner2 = await createUser("owner2", otherRoster[0]);
    const mate2 = await createUser("mate2", otherRoster[1]);
    const game = (hashChar: string) =>
      payload({
        replayHash: `${runId}${hashChar.repeat(56)}`,
        players: (payload().players as ReplayPayload["players"]).map((p, i) => ({ ...p, battletag: otherRoster[i]! })),
      });

    const results = await Promise.all([
      ingestReplayPayload(game("1"), owner2),
      ingestReplayPayload(game("2"), mate2),
      ingestReplayPayload(game("3"), owner2),
    ]);
    for (const r of results) if (r.status === "processed") matchIds.add(r.matchId);

    expect(results.every((r) => r.status === "processed")).toBe(true);
    expect(results.filter((r) => r.status === "processed" && r.upserted)).toHaveLength(1);
    expect(new Set(results.map((r) => (r.status === "processed" ? r.matchId : null))).size).toBe(1);
  });

  test("selfBattletag is linked only when it is a player of the replay", async () => {
    const uploader = await createUser("linker");
    const thirdRoster = roster.map((battletag) => battletag.replace("P", "R"));
    const game = (selfBattletag: string, hashChar: string) =>
      payload({
        selfBattletag,
        replayHash: `${runId}${hashChar.repeat(56)}`,
        players: (payload().players as ReplayPayload["players"]).map((p, i) => ({ ...p, battletag: thirdRoster[i]! })),
      });

    const spoofed = await ingestReplayPayload(game("Victim#4242", "a"), uploader);
    if (spoofed.status === "processed") matchIds.add(spoofed.matchId);
    const linkedAfterSpoof = await db
      .select({ battletag: userAccounts.battletag })
      .from(userAccounts)
      .where(eq(userAccounts.userId, uploader));
    expect(linkedAfterSpoof).toEqual([]);

    const genuine = await ingestReplayPayload(game(thirdRoster[4]!, "b"), uploader);
    if (genuine.status === "processed") matchIds.add(genuine.matchId);
    const linked = await db
      .select({ battletag: userAccounts.battletag })
      .from(userAccounts)
      .where(eq(userAccounts.userId, uploader));
    expect(linked.map((row) => row.battletag)).toEqual([thirdRoster[4]!]);
  });

  test("POST /ingest refuses a daemon below MIN_DAEMON_VERSION with a 426 it can recognise", async () => {
    const token = `hots_pat_outdated_${runId}`;
    await db.insert(personalAccessTokens).values({ userId: ownerId, name: "outdated", tokenHash: hashToken(token) });
    const post = (headers: Record<string, string>) =>
      ingestRoute.request("/", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ replayHash: "x" }),
      });

    const refused = await post({ [DAEMON_VERSION_HEADER]: "0.9.0" });
    expect(refused.status).toBe(426);
    expect(await refused.json()).toMatchObject({
      code: "daemon_outdated",
      daemonVersion: "0.9.0",
      minDaemonVersion: MIN_DAEMON_VERSION,
      error: expect.stringContaining(`v${MIN_DAEMON_VERSION}`),
    });
    // At or above the minimum (and header-less, i.e. LAST_HEADERLESS_DAEMON_VERSION while the
    // minimum is below it): the request reaches validation (400 for this bogus body).
    expect((await post({ [DAEMON_VERSION_HEADER]: MIN_DAEMON_VERSION })).status).toBe(400);
    expect((await post({})).status).toBe(400);

    const version = await ingestRoute.request("/version", { headers: { Authorization: `Bearer ${token}` } });
    expect(((await version.json()) as Record<string, unknown>).minDaemonVersion).toBe(MIN_DAEMON_VERSION);
  });

  test("POST /ingest rejects an oversized body with 413", async () => {
    const token = `hots_pat_test_${runId}`;
    await db.insert(personalAccessTokens).values({ userId: ownerId, name: "test", tokenHash: hashToken(token) });
    const body = JSON.stringify({ padding: "x".repeat(MAX_INGEST_BODY_BYTES + 1) });
    const response = await ingestRoute.request("/", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body,
    });
    expect(response.status).toBe(413);
  });

  test("POST /ingest rejects an int4 overflow with 400, not a 500 from Postgres", async () => {
    const token = `hots_pat_int4_${runId}`;
    await db.insert(personalAccessTokens).values({ userId: ownerId, name: "int4", tokenHash: hashToken(token) });
    await markBuildVerified(testBuild, "int4-test");
    const post = (body: Record<string, unknown>) =>
      ingestRoute.request("/", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const overflowRoster = roster.map((battletag) => `${battletag}x`);
    const base = payload({ replayHash: `${runId}i4${"9".repeat(54)}` });
    const withOverflow = (field: string, value: unknown) => ({
      ...base,
      players: (base.players as Record<string, unknown>[]).map((p, i) => ({
        ...p,
        battletag: overflowRoster[i],
        ...(i === 0 ? { [field]: value } : {}),
      })),
    });

    for (const body of [
      withOverflow("heroDamage", 2 ** 31),
      { ...withOverflow("kills", 1), durationSeconds: 2 ** 31 },
      { ...withOverflow("kills", 1), m_baseBuild: testBuild, timeline: { deaths: [], levelSnapshots: [{ battletag: overflowRoster[0], atSeconds: 2 ** 31, level: 2 }] } },
      { ...withOverflow("siegeDamage", 2 ** 31), m_baseBuild: testBuild },
    ]) {
      const response = await post(body);
      expect(response.status).toBe(400);
    }
    const stored = await db.select({ id: matches.id }).from(matches).where(eq(matches.replayHash, base.replayHash as string));
    expect(stored).toHaveLength(0);
  });

  test("protocolBuild is stored and fallback-decoded matches are counted per (baseBuild, protocolBuild)", async () => {
    // Two builds no real replay has, so the overview rows are this test's own.
    const replayBuild = 900_000_000 + Number.parseInt(runId.slice(0, 6), 16);
    const decoderBuild = replayBuild - 1;
    const gameVersion = `2.55.99.${replayBuild}`;
    const fourthRoster = roster.map((battletag) => `${battletag}d`);
    const players = (payload().players as ReplayPayload["players"]).map((p, i) => ({ ...p, battletag: fourthRoster[i]! }));
    const upload = async (hashChar: string, protocolBuild: number | undefined, rosterShift: number) => {
      const result = await ingestReplayPayload(
        payload({
          replayHash: `${runId}pb${hashChar.repeat(54)}`,
          gameVersion,
          ...(protocolBuild === undefined ? {} : { protocolBuild }),
          // A different game each time (the fingerprint is map + roster).
          players: players.map((p) => ({ ...p, battletag: `${p.battletag}${rosterShift}` })),
        }),
        ownerId,
      );
      if (result.status !== "processed") throw new Error(`unexpected ${result.status}`);
      matchIds.add(result.matchId);
      const [row] = await db.select({ protocolBuild: matches.protocolBuild }).from(matches).where(eq(matches.id, result.matchId));
      return row!.protocolBuild;
    };

    expect(await upload("1", decoderBuild, 1)).toBe(decoderBuild);
    expect(await upload("2", decoderBuild, 2)).toBe(decoderBuild);
    expect(await upload("3", replayBuild, 3)).toBe(replayBuild); // exact decoder: not a fallback
    expect(await upload("4", undefined, 4)).toBeNull(); // older daemon: provenance unknown

    const overview = await getDecoderProvenanceOverview();
    const mine = overview.fallbackBuilds.filter((row) => row.baseBuild === replayBuild);
    expect(mine).toEqual([
      {
        baseBuild: replayBuild,
        protocolBuild: decoderBuild,
        matchCount: 2,
        parserVersions: ["1.19"],
        firstPlayedAt: "2026-08-14T20:15:00.000Z",
        lastPlayedAt: "2026-08-14T20:15:00.000Z",
      },
    ]);
    expect(overview.unknownProvenanceMatches).toBeGreaterThanOrEqual(1);

    // The /admin banner: this build is newer than the daemon's newest decoder -> shown, with the
    // fallback-decoded matches of exactly this build (the exact and unknown ones apart).
    expect(await getNewBuildAlert(replayBuild, decoderBuild)).toEqual({
      latestSeenBaseBuild: replayBuild,
      latestDaemonProtocolBuild: decoderBuild,
      ahead: true,
      fallbackMatchCount: 2,
      unknownProvenanceMatchCount: 1,
    });
    // Once a published daemon decodes it exactly, no banner (the counts stay informative).
    const caughtUp = await getNewBuildAlert(replayBuild, replayBuild);
    expect(caughtUp.ahead).toBe(false);
    expect(caughtUp.fallbackMatchCount).toBe(2);
    // A build nobody uploaded matches of: nothing to count.
    expect(await getNewBuildAlert(replayBuild + 7, decoderBuild)).toMatchObject({ ahead: true, fallbackMatchCount: 0, unknownProvenanceMatchCount: 0 });
    expect(await getNewBuildAlert(null)).toMatchObject({ latestSeenBaseBuild: null, ahead: false, fallbackMatchCount: 0 });
  });
});
