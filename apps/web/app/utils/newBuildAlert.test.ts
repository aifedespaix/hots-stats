import { describe, expect, test } from "vitest";
import { type NewBuildAlert, newBuildBanner } from "./newBuildAlert";

const alert = (over: Partial<NewBuildAlert> = {}): NewBuildAlert => ({
  latestSeenBaseBuild: 97771,
  latestDaemonProtocolBuild: 96477,
  ahead: true,
  fallbackMatchCount: 12,
  unknownProvenanceMatchCount: 0,
  ...over,
});

describe("newBuildBanner", () => {
  test("flags a build newer than the published daemon's decoder, with its fallback count", () => {
    const banner = newBuildBanner(alert());
    expect(banner?.title).toBe("Build 97771 plus récent que le daemon publié");
    expect(banner?.description).toContain("le plus récent du dernier daemon publié est 96477");
    expect(banner?.description).toContain("12 matchs de ce build sont stockés via le fallback.");
    expect(banner?.description).not.toContain("sans décodeur connu");
  });

  test("singular, zero and unknown-provenance wording", () => {
    expect(newBuildBanner(alert({ fallbackMatchCount: 1 }))?.description).toContain("1 match de ce build est stocké");
    expect(newBuildBanner(alert({ fallbackMatchCount: 0 }))?.description).toContain(
      "Aucun match de ce build n'est encore stocké via le fallback.",
    );
    expect(newBuildBanner(alert({ unknownProvenanceMatchCount: 3 }))?.description).toContain(
      "3 matchs sans décodeur connu (parser < 1.21).",
    );
  });

  test("nothing to show when the daemon is up to date, or nothing was uploaded yet", () => {
    expect(newBuildBanner(alert({ latestSeenBaseBuild: 96477, ahead: false }))).toBeNull();
    expect(newBuildBanner(alert({ latestSeenBaseBuild: 95000, ahead: false }))).toBeNull();
    expect(newBuildBanner(alert({ latestSeenBaseBuild: null, ahead: false }))).toBeNull();
    expect(newBuildBanner(null)).toBeNull();
    expect(newBuildBanner(undefined)).toBeNull();
    // Inconsistent response: never a wrong banner.
    expect(newBuildBanner(alert({ latestSeenBaseBuild: 96000, ahead: true }))).toBeNull();
  });
});
