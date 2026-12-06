import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, matchPlayers, matches, talentPicks } from "@hots-stats/db";
import type {
  PublicHeroDetailResponse,
  PublicHeroListResponse,
  PublicHeroVersusResponse,
  PublicMapDetailResponse,
  PublicMapListResponse,
  PublicMetaOverview,
  PublicSitemapResponse,
} from "@hots-stats/shared-types";
import { eq } from "drizzle-orm";
import { clearPublicMetaCache, publicRoute } from "./public";

// Integration tests against a real Postgres (see scripts/test-db-up.ts / the
// CI `test` job). Skipped when no DATABASE_URL is configured.
const maybe = process.env.DATABASE_URL ? describe : describe.skip;

maybe("public /meta routes (database)", () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const roster = Array.from({ length: 10 }, (_, i) => `Pub${runId}P${i}#${2000 + i}`);
  let matchId = "";

  beforeAll(async () => {
    const [match] = await db
      .insert(matches)
      .values({
        replayHash: `pub-${runId}`,
        gameFingerprint: `pub-${runId}`,
        parserVersion: "1.21",
        mapId: "sky-temple",
        gameMode: "StormLeague",
        region: "2",
        gameVersion: "2.57.1.98785",
        playedAt: new Date("2026-11-30T20:00:00Z"),
        durationSeconds: 1200,
      })
      .returning({ id: matches.id });
    matchId = match!.id;
    const players = await db
      .insert(matchPlayers)
      .values(
        roster.map((battletag, i) => ({
          matchId,
          battletag,
          heroId: ["abathur", "alarak", "alexstrasza", "ana", "anduin"][i % 5]!,
          team: i < 5 ? 0 : 1,
          winner: i < 5,
          kills: i,
          deaths: 2,
          assists: 3,
          heroDamage: 10_000,
          siegeDamage: 20_000,
          healing: 0,
          selfHealing: 0,
          damageTaken: 15_000,
          experienceContribution: 5_000,
        })),
      )
      .returning({ id: matchPlayers.id });
    await db
      .insert(talentPicks)
      .values(players.map((p) => ({ matchPlayerId: p.id, tier: 1, talentId: "T1", talentName: "Talent" })));
  });

  afterAll(async () => {
    if (matchId) await db.delete(matches).where(eq(matches.id, matchId));
  });

  beforeEach(() => clearPublicMetaCache());

  async function get<T>(path: string): Promise<{ status: number; body: T; raw: string; cache: string | null }> {
    const res = await publicRoute.request(path);
    const raw = await res.text();
    return { status: res.status, body: JSON.parse(raw) as T, raw, cache: res.headers.get("cache-control") };
  }

  function expectNoBattletag(raw: string) {
    expect(raw).not.toContain(`Pub${runId}`);
    expect(raw).not.toContain(matchId);
  }

  test("overview aggregates every game without exposing a BattleTag", async () => {
    const { status, body, raw, cache } = await get<PublicMetaOverview>("/meta/overview");
    expect(status).toBe(200);
    expect(cache).toContain("public");
    expect(body.mode).toBe("all");
    expect(body.totalMatches).toBeGreaterThanOrEqual(1);
    expect(body.totalPlayers).toBeGreaterThanOrEqual(10);
    expect(body.mostPlayed.length).toBeGreaterThan(0);
    expectNoBattletag(raw);
  });

  test("hero list keeps unplayed heroes at 0 games and computes a per-game pick rate", async () => {
    const { body, raw } = await get<PublicHeroListResponse>("/meta/heroes?mode=ranked");
    const abathur = body.heroes.find((h) => h.heroId === "abathur");
    expect(abathur!.gamesPlayed).toBeGreaterThanOrEqual(2);
    expect(abathur!.pickRate).toBeCloseTo(abathur!.gamesPlayed / body.totalMatches);
    expect(body.heroes.some((h) => h.gamesPlayed === 0)).toBe(true);
    expectNoBattletag(raw);
  });

  test("hero detail: stats, talents, matchups and maps, no BattleTag", async () => {
    const { status, body, raw } = await get<PublicHeroDetailResponse>("/meta/heroes/abathur");
    expect(status).toBe(200);
    expect(body.hero.heroId).toBe("abathur");
    expect(body.talents.some((t) => t.talentId === "T1")).toBe(true);
    expect(body.maps.some((m) => m.mapId === "sky-temple")).toBe(true);
    expect(body.maps[0]).not.toHaveProperty("recentForm");
    expectNoBattletag(raw);
  });

  test("versus: one hero against one enemy, from the first hero's side", async () => {
    // Roster: abathur (team 0, winner) faces ana/anduin/abathur/alarak/alexstrasza on team 1.
    const { status, body, raw } = await get<PublicHeroVersusResponse>("/meta/heroes/abathur/vs/ana");
    expect(status).toBe(200);
    expect(body.hero.heroId).toBe("abathur");
    expect(body.opponent.heroId).toBe("ana");
    expect(body.matchup!.gamesPlayed).toBeGreaterThanOrEqual(1);
    expectNoBattletag(raw);
    expect((await publicRoute.request("/meta/heroes/abathur/vs/abathur")).status).toBe(404);
    expect((await publicRoute.request("/meta/heroes/abathur/vs/not-a-hero")).status).toBe(404);
  });

  test("unknown hero/map ids and modes are rejected", async () => {
    expect((await publicRoute.request("/meta/heroes/not-a-hero")).status).toBe(404);
    expect((await publicRoute.request("/meta/heroes/DROP%20TABLE")).status).toBe(404);
    expect((await publicRoute.request("/meta/maps/nowhere")).status).toBe(404);
    expect((await publicRoute.request("/meta/heroes?mode=brawl")).status).toBe(400);
  });

  test("maps: list counts distinct games, detail ranks ranked meta heroes", async () => {
    const list = await get<PublicMapListResponse>("/meta/maps");
    expect(list.body.maps.find((m) => m.mapId === "sky-temple")!.totalMatches).toBeGreaterThanOrEqual(1);
    const detail = await get<PublicMapDetailResponse>("/meta/maps/sky-temple");
    expect(detail.status).toBe(200);
    expect(detail.body.rankedMatches).toBeGreaterThanOrEqual(1);
    expectNoBattletag(detail.raw);
  });

  test("sitemap lists every hero and map with a lastmod", async () => {
    const { body, raw } = await get<PublicSitemapResponse>("/meta/sitemap");
    expect(body.heroes.find((h) => h.heroId === "abathur")!.lastPlayedAt).not.toBeNull();
    expect(body.maps.some((m) => m.mapId === "sky-temple")).toBe(true);
    expect(Array.isArray(body.matchups)).toBe(true);
    expectNoBattletag(raw);
  });
});
