import { env } from "../lib/env";
import { runErrorAlertPass, webhookSender } from "../services/error-alerts.service";

async function runErrorAlertTick(webhookUrl: string): Promise<void> {
  const result = await runErrorAlertPass({
    send: webhookSender(webhookUrl),
    adminUrl: `${env.WEB_ORIGIN.replace(/\/$/, "")}/admin/errors`,
  });
  if (result.status === "sent") {
    console.log(`[error-alerts] sent ${result.alerts.length} alert(s).`);
  } else if (result.status === "baseline") {
    console.log("[error-alerts] first pass: existing errors recorded as the baseline, nothing sent.");
  } else if (result.status === "failed") {
    // Nothing was advanced: the same alerts are detected again at the next tick.
    console.error(`[error-alerts] webhook delivery of ${result.alerts.length} alert(s) failed`, result.error);
  }
}

/**
 * Periodic error-alert pass (services/error-alerts.service.ts): new error fingerprints, occurrence
 * spikes, a `latestSeenBaseBuild` above the daemon's newest decoder, a beta introducing new error
 * signatures or left unpromoted, and a rise of 426s, posted to `ALERT_WEBHOOK_URL`.
 * Disabled (one log line, no timer) when that variable is unset. Like the retention jobs (see
 * `index.ts`), it runs on the API's own process: once after boot, then every
 * `ALERT_INTERVAL_MINUTES`; a failed tick is logged and retried at the next one, never thrown.
 */
export function startErrorAlertsJob(): void {
  const webhookUrl = env.ALERT_WEBHOOK_URL;
  if (!webhookUrl) {
    console.log("[error-alerts] ALERT_WEBHOOK_URL is not set: error alerts are disabled.");
    return;
  }
  const tick = () =>
    void runErrorAlertTick(webhookUrl).catch((err) => console.error("[error-alerts] pass failed", err));
  tick();
  setInterval(tick, env.ALERT_INTERVAL_MINUTES * 60 * 1000);
}
