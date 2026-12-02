import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { db, ingestedBuilds, matches, personalAccessTokens, users } from "@hots-stats/db";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { LATEST_DAEMON_PROTOCOL_BUILD } from "../constants";
import { ingestRoute } from "../routes/ingest";
import { handleUnhandledError } from "./error-handler";
import { hashToken } from "./tokens";

// Real-Postgres test (see replay-ingest.service.test.ts). Skipped without DATABASE_URL.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("unhandled errors on POST /ingest (database)", () => {
  const runId = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  const marker = `Boom${runId}`;
  const token = `hots_pat_errtest_${runId}`;
  const replayHash = `${runId}${"c".repeat(56)}`;
  const fn = `test_raise_${runId}`;
  let userId = "";
  const app = new Hono().route("/ingest", ingestRoute);
  app.onError(handleUnhandledError);

  const roster = Array.from({ length: 10 }, (_, i) => `${i === 3 ? marker : `E${runId}`}P${i}#${2000 + i}`);
  const body = (overrides: Record<string, unknown> = {}) => ({
    m_baseBuild: 98785,
    replayHash,
    parserVersion: "1.20",
    map: "sky-temple",
    gameMode: "QuickMatch",
    region: "2",
    gameVersion: "2.55.16.98785",
    playedAt: "2026-11-30T20:15:00.000Z",
    durationSeconds: 1200,
    players: roster.map((battletag, i) => ({
      battletag,
      heroId: ["abathur", "alarak", "alexstrasza"][i % 3],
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
  });
  const post = (payload: unknown) =>
    app.request("/ingest", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

  beforeAll(async () => {
    const [user] = await db.insert(users).values({ displayName: `errtest-${runId}` }).returning({ id: users.id });
    userId = user!.id;
    await db.insert(personalAccessTokens).values({ userId, name: "test", tokenHash: hashToken(token) });
    // A real failure *inside* the upsert transaction, without mocking any module: Postgres
    // rejects the match_players row of the marked battletag (and only that one).
    await db.execute(
      sql.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.battletag LIKE '${marker}%' THEN RAISE EXCEPTION 'forced failure for %', NEW.battletag; END IF;
          RETURN NEW;
        END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${fn} BEFORE INSERT ON match_players FOR EACH ROW EXECUTE FUNCTION ${fn}()`),
    );
  });

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${fn} ON match_players`));
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`));
    await db.delete(matches).where(eq(matches.replayHash, replayHash));
    await db.delete(users).where(inArray(users.id, [userId]));
  });

  test("an exception in the upsert is a generic 500 and a log line with everything needed to reproduce", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await post(body());
      expect(response.status).toBe(500);
      const json = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(json).sort()).toEqual(["error", "errorId"]);
      expect(json.error).toBe("Internal server error");
      // Nothing about the failure (SQL, battletag, stack) leaks into the response.
      expect(JSON.stringify(json)).not.toContain(marker);

      expect(consoleError).toHaveBeenCalledTimes(1);
      const logged = String(consoleError.mock.calls[0]![0]);
      expect(logged).toContain(`"errorId":"${json.errorId}"`);
      expect(logged).toContain(`"replayHash":"${replayHash}"`);
      expect(logged).toContain('"baseBuild":98785');
      expect(logged).toContain(`"userId":"${userId}"`);
      expect(logged).toContain('"path":"/ingest"');
      expect(logged).toContain("forced failure for");
      expect(logged).toMatch(/\n\s+at /); // the stack trace
    } finally {
      consoleError.mockRestore();
    }
    // The transaction rolled back: no half-written match.
    expect(await db.select().from(matches).where(eq(matches.replayHash, replayHash))).toEqual([]);
  });

  test("GET /ingest/version reports the largest build ever ingested", async () => {
    const huge = 1_900_000_000 + Number.parseInt(runId.slice(0, 6), 16);
    const before = await app.request("/ingest/version", { headers: { Authorization: `Bearer ${token}` } });
    expect(((await before.json()) as { latestSeenBaseBuild: number | null }).latestSeenBaseBuild).not.toBe(huge);

    // A quarantined payload (unknown build, body not a valid replay) counts: a build whose
    // format changed is exactly the one to notice. An out-of-range build is a 400, not a 500.
    try {
      const quarantined = await post({ m_baseBuild: huge, garbage: true });
      expect(quarantined.status).toBe(202);
      const after = await app.request("/ingest/version", { headers: { Authorization: `Bearer ${token}` } });
      const version = (await after.json()) as { latestSeenBaseBuild: number; latestDaemonProtocolBuild: number };
      expect(version.latestSeenBaseBuild).toBe(huge);
      expect(version.latestDaemonProtocolBuild).toBe(LATEST_DAEMON_PROTOCOL_BUILD);
      expect((await post({ m_baseBuild: 2 ** 31 })).status).toBe(400);
    } finally {
      await db.delete(ingestedBuilds).where(eq(ingestedBuilds.baseBuild, huge));
      await db.execute(sql`DELETE FROM raw_replays_quarantine WHERE base_build = ${huge}`);
    }
  });
});
