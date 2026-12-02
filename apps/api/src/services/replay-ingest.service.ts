import { INT4_MAX } from "@hots-stats/shared-types";
import { DefaultAdapter, ReplayValidationError, resolveAdapter } from "../adapters";
import type { ParsedReplayData, ReplayAdapter } from "../adapters";
import { drainQuarantinedBuildInBackground } from "./build-verification.service";
import { recordIngestedBuild } from "./ingested-builds.service";
import { countPendingQuarantinedForUser, markBuildVerified, quarantineRawReplay } from "./quarantine.service";
import type { ProcessParsedReplayResult } from "./replay-process.service";
import { processParsedReplay } from "./replay-process.service";

/**
 * Max *pending* quarantined payloads kept per user. A quarantined payload is
 * by definition one that failed schema validation, stored as raw JSON, so
 * without a cap any token could fill the database with arbitrary JSON (each
 * body is already capped by `MAX_INGEST_BODY_BYTES`). Above it the payload is
 * acknowledged as quarantined but not stored: the daemon keeps it as a local
 * `quarantine` error and re-sends it later (see daemon-python's
 * `SyncState.rows_quarantined`), so nothing is lost.
 */
export const MAX_PENDING_QUARANTINE_PER_USER = 1_000;

export type IngestReplayResult =
  | { status: "invalid"; detail: unknown }
  | { status: "quarantined"; baseBuild: number }
  | ProcessParsedReplayResult;

/** `m_baseBuild` is Blizzard's own replay header field name -- kept as-is at the top level of the payload rather than camelCased, so adapters can read it the same way regardless of what else changed in a given build's structure. */
function extractBaseBuild(body: Record<string, unknown>): number | null {
  const value = body.m_baseBuild;
  // Bounded to a positive int4: it is written to integer columns (quarantine, known/ingested
  // builds), where an out-of-range value would be a 500 instead of a 400.
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= INT4_MAX ? value : null;
}

/**
 * Resolves the right adapter for a parsed-replay JSON payload (whichever
 * shape it came in with -- the daemon's own parser, or the web upload's
 * internal replay-parser service), upserts it, and reports what happened.
 *
 * Shared by `POST /ingest` (the daemon's Bearer-token flow, see
 * routes/ingest.ts) and `POST /uploads` (the logged-in web dropzone, see
 * routes/uploads.ts) so both go through the exact same adapter-resolution,
 * quarantine and upsert logic instead of drifting apart over time.
 */
export async function ingestReplayPayload(
  record: Record<string, unknown>,
  userId: string,
): Promise<IngestReplayResult> {
  const hasBaseBuild = "m_baseBuild" in record;
  const baseBuild = extractBaseBuild(record);
  if (hasBaseBuild && baseBuild === null) {
    return { status: "invalid", detail: "m_baseBuild must be a positive integer" };
  }
  const result = await ingestByBuild(record, userId, baseBuild);
  // Only builds of payloads that were accepted (stored or quarantined): `GET /ingest/version`'s
  // `latestSeenBaseBuild` must not move on a body the schema rejected.
  if (baseBuild !== null && result.status !== "invalid") {
    await recordIngestedBuild(baseBuild);
  }
  return result;
}

async function ingestByBuild(
  record: Record<string, unknown>,
  userId: string,
  baseBuild: number | null,
): Promise<IngestReplayResult> {
  // No `m_baseBuild` at all: a daemon version predating this feature --
  // always the default (and, until now, only) structure.
  if (baseBuild === null) {
    return parseAndProcess(DefaultAdapter, record, userId);
  }

  const resolved = await resolveAdapter(baseBuild);
  if (resolved) {
    return parseAndProcess(resolved, record, userId);
  }

  // Unknown build. Most HotS patches don't touch the replay JSON shape, so
  // try `DefaultAdapter` right away -- the exact same check `check-build` /
  // the daily quarantine sweep would run later -- instead of parking the
  // replay for up to a day behind a "Vérification en cours" the uploader
  // can't do anything about. Only a payload that genuinely fails schema
  // validation is quarantined for a hand-written adapter.
  let parsed: ParsedReplayData;
  try {
    parsed = DefaultAdapter.parse(record);
  } catch (err) {
    if (!(err instanceof ReplayValidationError)) throw err;
    if ((await countPendingQuarantinedForUser(userId)) < MAX_PENDING_QUARANTINE_PER_USER) {
      await quarantineRawReplay({ baseBuild, rawPayload: record, uploadedByUserId: userId });
    } else {
      console.warn("Quarantine cap reached for user %s, not storing build %d payload", userId, baseBuild);
    }
    return { status: "quarantined", baseBuild };
  }

  const result = await processParsedReplay(parsed, record, userId);
  if (result.status === "processed") {
    // A real replay of this build went all the way through: mark the build
    // verified (so the next ones skip this fallback) and drain whatever was
    // already waiting in quarantine for it.
    await markBuildVerified(baseBuild, "auto-ingest");
    drainQuarantinedBuildInBackground(baseBuild);
  }
  return result;
}

async function parseAndProcess(
  adapter: ReplayAdapter,
  record: Record<string, unknown>,
  userId: string,
): Promise<IngestReplayResult> {
  let parsed: ParsedReplayData;
  try {
    parsed = adapter.parse(record);
  } catch (err) {
    if (err instanceof ReplayValidationError) {
      return { status: "invalid", detail: err.zodError.flatten() };
    }
    throw err;
  }
  return processParsedReplay(parsed, record, userId);
}
