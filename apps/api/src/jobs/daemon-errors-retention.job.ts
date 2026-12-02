import {
  RESOLVED_DAEMON_ERROR_RETENTION_DAYS,
  purgeResolvedDaemonErrors,
} from "../services/daemon-errors.service";

const _SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function runDaemonErrorsRetentionSweep(): Promise<void> {
  const deleted = await purgeResolvedDaemonErrors();
  if (deleted > 0) {
    console.log(
      `[daemon-errors-retention] purged ${deleted} error row(s) resolved more than ${RESOLVED_DAEMON_ERROR_RETENTION_DAYS} days ago.`,
    );
  }
}

/**
 * Daily purge of `daemon_ingest_errors` rows resolved for more than 90 days, on the API's own
 * process like `startQuarantineVerificationJob` (see `index.ts`): once after boot, then every
 * `_SWEEP_INTERVAL_MS`. A failed sweep is logged and retried at the next tick, never thrown into
 * the API process.
 */
export function startDaemonErrorsRetentionJob(): void {
  const sweep = () =>
    void runDaemonErrorsRetentionSweep().catch((err) => console.error("[daemon-errors-retention] sweep failed", err));
  sweep();
  setInterval(sweep, _SWEEP_INTERVAL_MS);
}
