import { DefaultAdapter, getCustomAdapter, ReplayValidationError } from "../adapters";
import {
  getUnprocessedQuarantinedReplays,
  markBuildVerified,
  markQuarantineFailed,
  markQuarantineProcessed,
} from "./quarantine.service";
import { processParsedReplay } from "./replay-process.service";

export interface QuarantineVerificationResult {
  baseBuild: number;
  /** Every tested replay went through -- no failures at all. */
  compatible: boolean;
  testedCount: number;
  insertedCount: number;
  failures: { id: string; issues: unknown }[];
}

/**
 * Tests every not-yet-processed quarantined replay for `baseBuild` against
 * its adapter (a custom one from `registry.ts` if registered, else
 * `DefaultAdapter`) and inserts each one that passes.
 *
 * Per replay, not all-or-nothing: this used to reject the *whole* build as
 * soon as a single replay failed validation, marking every row `failed` and
 * never verifying the build -- so one odd file (a corrupted replay, an AI
 * game) in a bulk upload of a whole replays folder kept thousands of valid
 * replays, and every future upload of that build, stuck in quarantine for
 * good. Now a build is marked verified as soon as one real replay of it
 * parses and passes the plausibility guard, and only the replays that
 * actually fail stay `failed` (retried on the next sweep, see
 * `getUnprocessedQuarantinedReplays`).
 *
 * Shared by `bun run check-build`, `POST /_internal/quarantine/:buildId/verify`,
 * the daily sweep (`jobs/quarantine-verification.job.ts`) and the background
 * drain kicked off by live ingestion. Returns `null` if there's nothing
 * left to process for this build.
 */
export async function verifyQuarantinedBuild(baseBuild: number): Promise<QuarantineVerificationResult | null> {
  const rows = await getUnprocessedQuarantinedReplays(baseBuild);
  if (rows.length === 0) return null;

  const adapter = getCustomAdapter(baseBuild) ?? DefaultAdapter;
  const failures: { id: string; issues: unknown }[] = [];
  let inserted = 0;
  let buildMarkedVerified = false;

  for (const row of rows) {
    // uploadedByUserId can go null after quarantine insert if the
    // uploading account was since deleted (`onDelete: "set null"`) --
    // nothing sane to attribute the match to, so leave it as-is.
    if (!row.uploadedByUserId) continue;

    let parsed: ReturnType<typeof adapter.parse>;
    try {
      parsed = adapter.parse(row.rawPayload);
    } catch (err) {
      if (!(err instanceof ReplayValidationError)) throw err;
      const issues = err.zodError.flatten();
      failures.push({ id: row.id, issues });
      await markQuarantineFailed(row.id, issues);
      continue;
    }

    const rawRecord = (row.rawPayload ?? {}) as Record<string, unknown>;
    const result = await processParsedReplay(parsed, rawRecord, row.uploadedByUserId);
    if (result.status === "invalid") {
      failures.push({ id: row.id, issues: result.detail });
      await markQuarantineFailed(row.id, result.detail);
      continue;
    }

    if (!buildMarkedVerified) {
      await markBuildVerified(baseBuild);
      buildMarkedVerified = true;
    }
    await markQuarantineProcessed(row.id);
    inserted++;
  }

  return {
    baseBuild,
    compatible: failures.length === 0,
    testedCount: rows.length,
    insertedCount: inserted,
    failures,
  };
}

const drainsInFlight = new Set<number>();

/**
 * Fire-and-forget `verifyQuarantinedBuild`, for live ingestion to call once
 * a replay of a previously-unknown build has just gone through: the
 * uploader's earlier replays of that build are drained right away instead
 * of waiting for the daily sweep. Never throws; at most one drain per build
 * at a time in this process (a batch upload hits this for every file).
 */
export function drainQuarantinedBuildInBackground(baseBuild: number): void {
  if (drainsInFlight.has(baseBuild)) return;
  drainsInFlight.add(baseBuild);
  void verifyQuarantinedBuild(baseBuild)
    .then((result) => {
      if (result) {
        console.log(
          `[quarantine-drain] build ${baseBuild}: inserted ${result.insertedCount}/${result.testedCount}, ` +
            `${result.failures.length} failed.`,
        );
      }
    })
    .catch((err) => console.error(`[quarantine-drain] build ${baseBuild} failed`, err))
    .finally(() => drainsInFlight.delete(baseBuild));
}
