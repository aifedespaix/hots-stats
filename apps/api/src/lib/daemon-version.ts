import { LAST_HEADERLESS_DAEMON_VERSION } from "../constants";
import { isVersionAtLeast } from "./parser-version";

/** Request header carrying the daemon's `APP_VERSION` (daemon-python/src/api_client.py sets it). */
export const DAEMON_VERSION_HEADER = "X-Daemon-Version";

/**
 * Request header carrying the daemon's update channel (`stable` / `beta`, the settings window's
 * "Canal bêta", daemon-python/src/api_client.py). Absent on daemons older than the header.
 */
export const DAEMON_CHANNEL_HEADER = "X-Daemon-Channel";

export const DAEMON_CHANNELS = ["stable", "beta"] as const;
export type DaemonChannel = (typeof DAEMON_CHANNELS)[number];

/** The channel a request comes from, or null when the header is absent or not a known channel. */
export function resolveDaemonChannel(header: string | undefined | null): DaemonChannel | null {
  const value = header?.trim().toLowerCase();
  return (DAEMON_CHANNELS as readonly string[]).includes(value ?? "") ? (value as DaemonChannel) : null;
}

/**
 * The daemon version a request *declares*: its `X-Daemon-Version` header, trimmed and capped, or
 * null when absent (unlike `resolveDaemonVersion`, which assumes the last header-less release --
 * fine for the 426 gate, but recording that guess as a sighting would make a modern daemon flap
 * between its real version and the guess on the few requests that omit the header).
 */
export function declaredDaemonVersion(header: string | undefined | null): string | null {
  const value = header?.trim();
  return value ? value.slice(0, 32) : null;
}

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

/** The dotted-numeric part of a daemon version (`0.0.0-dev.abc` -> `0.0.0`), "0" for garbage. */
function numericDaemonVersion(version: string): string {
  return VERSION_PATTERN.test(version) ? version : version.split(/[^0-9.]/, 1)[0] || "0";
}

/** True when `version` (see `resolveDaemonVersion`) is below `minimum`. */
export function isDaemonOutdated(version: string, minimum: string): boolean {
  return !isVersionAtLeast(numericDaemonVersion(version), minimum);
}

/** True for a plain dotted release version (`1.0.74`), false for dev builds, `unknown`, garbage. */
export function isReleaseVersion(version: string): boolean {
  return VERSION_PATTERN.test(version);
}

/** User-facing (French, shown in the daemon's tray/Sync tab) reason for a 426. */
export function daemonOutdatedMessage(version: string, minimum: string): string {
  return (
    `Cette version du daemon (v${version}) n'est plus acceptée : la version minimale est v${minimum}. ` +
    "Mettez à jour HotS Analytics (Paramètres › Mises à jour) ; les parties en attente seront envoyées ensuite."
  );
}
