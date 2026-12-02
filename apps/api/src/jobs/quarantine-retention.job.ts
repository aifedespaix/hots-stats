import { PROCESSED_QUARANTINE_RETENTION_DAYS, purgeProcessedQuarantine } from "../services/quarantine.service";

const _SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function runQuarantineRetentionSweep(): Promise<void> {
  const deleted = await purgeProcessedQuarantine();
  if (deleted > 0) {
    console.log(
      `[quarantine-retention] purged ${deleted} quarantine row(s) processed more than ${PROCESSED_QUARANTINE_RETENTION_DAYS} days ago.`,
    );
  }
}

/**
 * Daily purge of `raw_replays_quarantine` rows processed for more than 30 days (pending and failed
 * rows are kept), on the API's own process like `startDaemonErrorsRetentionJob` (see `index.ts`):
 * once after boot, then every `_SWEEP_INTERVAL_MS`. A failed sweep is logged and retried at the
 * next tick, never thrown into the API process.
 */
export function startQuarantineRetentionJob(): void {
  const sweep = () =>
    void runQuarantineRetentionSweep().catch((err) => console.error("[quarantine-retention] sweep failed", err));
  sweep();
  setInterval(sweep, _SWEEP_INTERVAL_MS);
}
