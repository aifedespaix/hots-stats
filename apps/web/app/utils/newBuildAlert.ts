/**
 * Shape of GET /admin/errors/new-build (apps/api/src/services/decoder-provenance.service.ts,
 * `getNewBuildAlert`): the newest replay build players upload vs. the newest `heroprotocol`
 * decoder bundled by the latest published daemon.
 */
export interface NewBuildAlert {
  latestSeenBaseBuild: number | null;
  latestDaemonProtocolBuild: number;
  ahead: boolean;
  fallbackMatchCount: number;
  unknownProvenanceMatchCount: number;
}

export interface NewBuildBanner {
  title: string;
  description: string;
}

function matchesLabel(count: number): string {
  return `${count} match${count > 1 ? "s" : ""}`;
}

/**
 * The /admin banner, or null when there is nothing to flag (no upload yet, or the latest daemon
 * already has the exact decoder for the newest build). Re-checks the comparison itself rather
 * than trusting `ahead` alone, so a stale or partial response never shows a wrong banner.
 */
export function newBuildBanner(alert: NewBuildAlert | null | undefined): NewBuildBanner | null {
  if (!alert || alert.latestSeenBaseBuild === null) return null;
  if (!alert.ahead || alert.latestSeenBaseBuild <= alert.latestDaemonProtocolBuild) return null;
  const build = alert.latestSeenBaseBuild;
  const decoded =
    alert.fallbackMatchCount === 0
      ? "Aucun match de ce build n'est encore stocké via le fallback."
      : `${matchesLabel(alert.fallbackMatchCount)} de ce build ${alert.fallbackMatchCount > 1 ? "sont stockés" : "est stocké"} via le fallback.`;
  const unknown =
    alert.unknownProvenanceMatchCount > 0
      ? ` ${matchesLabel(alert.unknownProvenanceMatchCount)} sans décodeur connu (parser < 1.21).`
      : "";
  return {
    title: `Build ${build} plus récent que le daemon publié`,
    description:
      `Des joueurs envoient des replays du build ${build}, alors que le décodeur le plus récent du dernier daemon ` +
      `publié est ${alert.latestDaemonProtocolBuild} : ces replays sont décodés par fallback. ${decoded}${unknown}`,
  };
}
