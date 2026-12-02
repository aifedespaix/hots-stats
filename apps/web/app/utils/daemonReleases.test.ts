import { describe, expect, it } from "vitest";
import { type FleetOverview, defaultComparisonPair, formatExposure, formatRate } from "./daemonReleases";

function overview(partial: Partial<FleetOverview>): FleetOverview {
  return {
    activeWindowDays: 14,
    currentMinDaemonVersion: "1.0.0",
    activeInstalls: 0,
    activePlayers: 0,
    versions: [],
    blocked: { minDaemonVersion: "1.0.0", installs: 0, players: 0, playersFullyBlocked: 0 },
    outdatedResponses: { last24h: 0, previous24h: 0, last7d: 0, byVersion: [] },
    retractions: [],
    betas: [],
    ...partial,
  };
}

const row = (daemonVersion: string, channel: string) => ({
  daemonVersion,
  channel,
  installs: 1,
  players: 1,
  lastSeenAt: "2026-12-01T00:00:00.000Z",
});

describe("defaultComparisonPair", () => {
  it("proposes the newest beta against the newest stable-channel release", () => {
    const pair = defaultComparisonPair(
      overview({
        betas: [{ daemonVersion: "1.0.76", firstSeenAt: "2026-11-30T00:00:00.000Z", players: 2 }],
        versions: [
          row("1.0.76", "beta"),
          row("1.0.9", "stable"),
          row("1.0.10", "stable"),
          row("<=1.0.72", "unknown"),
          row("1.0.11", "unknown"),
        ],
      }),
    );
    expect(pair).toEqual({ beta: "1.0.76", stable: "1.0.10" });
  });

  it("returns nulls when there is nothing to propose", () => {
    expect(defaultComparisonPair(null)).toEqual({ beta: null, stable: null });
    expect(defaultComparisonPair(overview({}))).toEqual({ beta: null, stable: null });
  });
});

describe("formatters", () => {
  it("formats an exposure and a rate", () => {
    expect(formatExposure(null)).toBe("—");
    expect(formatExposure(17.9)).toBe("17 h");
    expect(formatExposure(76)).toBe("3 j 4 h");
    expect(formatRate(null)).toBe("—");
    expect(formatRate(1.234)).toBe("1.23");
  });
});
