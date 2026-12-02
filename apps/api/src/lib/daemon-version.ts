import { LAST_HEADERLESS_DAEMON_VERSION } from "../constants";
import { isVersionAtLeast } from "./parser-version";

/** Request header carrying the daemon's `APP_VERSION` (daemon-python/src/api_client.py sets it). */
export const DAEMON_VERSION_HEADER = "X-Daemon-Version";

const VERSION_PATTERN = /^\d+(\.\d+){0,3}$/;

/**
 * The daemon version a request comes from: its `X-Daemon-Version` header when that is a plain
 * dotted version, `LAST_HEADERLESS_DAEMON_VERSION` when absent (every daemon that omits it is at
 * most that release). A present but malformed value (a dev build such as `0.0.0-dev.abc1234`, or
 * garbage) is kept as-is and compared numerically, which reads its leading digits.
 */
export function resolveDaemonVersion(header: string | undefined | null): string {
  const value = header?.trim();
  if (!value) return LAST_HEADERLESS_DAEMON_VERSION;
  return value.slice(0, 32);
}

/** True when `version` (see `resolveDaemonVersion`) is below `minimum`. */
export function isDaemonOutdated(version: string, minimum: string): boolean {
  const numeric = VERSION_PATTERN.test(version) ? version : version.split(/[^0-9.]/, 1)[0] || "0";
  return !isVersionAtLeast(numeric, minimum);
}

/** User-facing (French, shown in the daemon's tray/Sync tab) reason for a 426. */
export function daemonOutdatedMessage(version: string, minimum: string): string {
  return (
    `Cette version du daemon (v${version}) n'est plus acceptée : la version minimale est v${minimum}. ` +
    "Mettez à jour HotS Analytics (Paramètres › Mises à jour) ; les parties en attente seront envoyées ensuite."
  );
}
