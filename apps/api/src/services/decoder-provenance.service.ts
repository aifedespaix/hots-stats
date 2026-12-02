import { db, matches } from "@hots-stats/db";
import { and, desc, isNotNull, isNull, sql } from "drizzle-orm";

/**
 * The replay's own build, read from `matches.game_version` ("major.minor.revision.baseBuild", see
 * replay-payload.ts) -- the daemon doesn't store `m_baseBuild` separately, and `gameVersion`'s
 * last segment *is* it. Client-declared, so only a well-formed value (at most 9 digits: always an
 * int4) is cast; anything else is NULL rather than a cast error.
 */
const baseBuildOf = sql<number | null>`CASE WHEN ${matches.gameVersion} ~ '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]{1,9}$'
  THEN split_part(${matches.gameVersion}, '.', 4)::integer END`;

export interface FallbackDecodedBuild {
  /** The replay's build. */
  baseBuild: number;
  /** The (older) `heroprotocol` decoder the daemon used for it. */
  protocolBuild: number;
  matchCount: number;
  /** Distinct `parserVersion`s those matches are stored at, ascending. */
  parserVersions: string[];
  firstPlayedAt: string;
  lastPlayedAt: string;
}

export interface DecoderProvenanceOverview {
  /** Stored matches decoded through the daemon's protocol fallback, per (baseBuild, protocolBuild). */
  fallbackBuilds: FallbackDecodedBuild[];
  /** Matches with no recorded decoder (ingested before PARSER_VERSION 1.21): can't be told apart. */
  unknownProvenanceMatches: number;
}

/**
 * Backs `GET /admin/errors/decoders`. After a `heroprotocol` bump whose golden snapshots changed
 * for some build, these counts say how many stored matches a `MIN_PARSER_VERSION` bump would
 * resync because of it (see daemon-python/scripts/check_heroprotocol_release.py's issue text).
 */
export async function getDecoderProvenanceOverview(): Promise<DecoderProvenanceOverview> {
  const matchCount = sql<number>`count(*)::integer`;
  const rows = await db
    .select({
      baseBuild: baseBuildOf,
      protocolBuild: matches.protocolBuild,
      matchCount,
      parserVersions: sql<string[]>`array_agg(DISTINCT ${matches.parserVersion} ORDER BY ${matches.parserVersion})`,
      firstPlayedAt: sql<Date>`min(${matches.playedAt})`,
      lastPlayedAt: sql<Date>`max(${matches.playedAt})`,
    })
    .from(matches)
    .where(and(isNotNull(matches.protocolBuild), sql`${baseBuildOf} <> ${matches.protocolBuild}`))
    .groupBy(baseBuildOf, matches.protocolBuild)
    .orderBy(desc(baseBuildOf), desc(matches.protocolBuild));

  const [unknown] = await db.select({ count: matchCount }).from(matches).where(isNull(matches.protocolBuild));

  return {
    fallbackBuilds: rows.map((row) => ({
      baseBuild: row.baseBuild!,
      protocolBuild: row.protocolBuild!,
      matchCount: row.matchCount,
      parserVersions: row.parserVersions,
      firstPlayedAt: new Date(row.firstPlayedAt).toISOString(),
      lastPlayedAt: new Date(row.lastPlayedAt).toISOString(),
    })),
    unknownProvenanceMatches: unknown?.count ?? 0,
  };
}
