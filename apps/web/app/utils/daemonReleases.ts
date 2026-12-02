/**
 * Shapes of GET /admin/releases and GET /admin/releases/compare (apps/api/src/routes/admin-releases.ts,
 * services/daemon-fleet.service.ts and services/release-gate.service.ts), plus the small pure
 * helpers apps/web/app/pages/admin/releases.vue needs.
 */

export interface AdoptionRow {
  daemonVersion: string;
  channel: string;
  installs: number;
  players: number;
  lastSeenAt: string;
}

export interface FleetOverview {
  activeWindowDays: number;
  currentMinDaemonVersion: string;
  activeInstalls: number;
  activePlayers: number;
  versions: AdoptionRow[];
  blocked: { minDaemonVersion: string; installs: number; players: number; playersFullyBlocked: number };
  outdatedResponses: {
    last24h: number;
    previous24h: number;
    last7d: number;
    byVersion: { daemonVersion: string; count: number; lastHour: string }[];
  };
  retractions: { daemonVersion: string; reason: string; retractedAt: string }[];
  betas: { daemonVersion: string; firstSeenAt: string; players: number }[];
}

export interface ReleaseComparison {
  beta: {
    daemonVersion: string;
    activePlayers: number;
    occurrences: number;
    occurrencesPerActivePlayer: number | null;
    players: number;
    betaChannelPlayers: number;
    firstSeenAt: string | null;
    exposureHours: number | null;
    retracted: boolean;
  };
  stable: { daemonVersion: string; activePlayers: number; occurrences: number; occurrencesPerActivePlayer: number | null };
  window: { from: string; to: string };
  newSignatures: {
    signature: string;
    errorType: string;
    errorMessage: string;
    occurrences: number;
    affectedPlayers: number;
    firstOccurredAt: string;
  }[];
  verdict: {
    promotable: boolean;
    failures: { check: string; message: string }[];
    warnings: string[];
    occurrenceRatio: number | null;
  };
}

const RELEASE = /^\d+(\.\d+)*$/;

function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Default pair for the comparison form: the newest current beta, and the newest release seen on
 * the stable channel (what promote-daemon.yml compares it with is GitHub's latest stable, which is
 * that release once stable daemons have updated). Null fields when there is nothing to propose.
 */
export function defaultComparisonPair(overview: FleetOverview | null | undefined): { beta: string | null; stable: string | null } {
  const beta = overview?.betas[0]?.daemonVersion ?? null;
  const stable =
    overview?.versions
      .filter((row) => row.channel === "stable" && RELEASE.test(row.daemonVersion) && row.daemonVersion !== beta)
      .map((row) => row.daemonVersion)
      .sort((a, b) => compareVersions(b, a))[0] ?? null;
  return { beta, stable };
}

/** "3 j 4 h" / "17 h" / "—" for an exposure in hours. */
export function formatExposure(hours: number | null): string {
  if (hours === null) return "—";
  const whole = Math.floor(hours);
  const days = Math.floor(whole / 24);
  return days > 0 ? `${days} j ${whole % 24} h` : `${whole} h`;
}

/** Errors per active player, two decimals, "—" when not computable. */
export function formatRate(rate: number | null): string {
  return rate === null ? "—" : rate.toFixed(2);
}
