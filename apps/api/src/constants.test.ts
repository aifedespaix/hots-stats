import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LAST_HEADERLESS_DAEMON_VERSION,
  LATEST_DAEMON_PROTOCOL_BUILD,
  MIN_DAEMON_VERSION,
  MIN_HEROPROTOCOL_VERSION,
} from "./constants";
import {
  DAEMON_CHANNELS,
  DAEMON_CHANNEL_HEADER,
  DAEMON_VERSION_HEADER,
  isDaemonOutdated,
  resolveDaemonChannel,
  resolveDaemonVersion,
} from "./lib/daemon-version";
import { isVersionAtLeast } from "./lib/parser-version";

const DAEMON_SRC = join(import.meta.dir, "..", "..", "..", "daemon-python", "src");

/** `KNOWN_PROTOCOL_BUILDS` of daemon-python/src/_protocol_versions.py, the decoders the daemon bundles. */
function daemonProtocolBuilds(): number[] {
  const source = readFileSync(join(DAEMON_SRC, "_protocol_versions.py"), "utf-8");
  const tuple = source.match(/KNOWN_PROTOCOL_BUILDS[^=]*=\s*\(([\s\S]*?)\)/);
  if (!tuple) throw new Error("KNOWN_PROTOCOL_BUILDS not found in _protocol_versions.py");
  return tuple[1]!.split(",").map((s) => s.trim()).filter(Boolean).map(Number);
}

describe("LATEST_DAEMON_PROTOCOL_BUILD", () => {
  test("is the newest decoder the daemon bundles (update both with a heroprotocol upgrade)", () => {
    const builds = daemonProtocolBuilds();
    expect(builds.length).toBeGreaterThan(100);
    expect(builds.every(Number.isInteger)).toBe(true);
    expect(LATEST_DAEMON_PROTOCOL_BUILD).toBe(Math.max(...builds));
  });

  test("is at least the build of the oldest heroprotocol the daemon may run with", () => {
    expect(LATEST_DAEMON_PROTOCOL_BUILD).toBeGreaterThanOrEqual(Number(MIN_HEROPROTOCOL_VERSION.split(".").at(-1)));
  });
});

/** A `NAME = "value"` string constant of a daemon-python/src module. */
function daemonConstant(file: string, name: string): string {
  const source = readFileSync(join(DAEMON_SRC, file), "utf-8");
  const match = source.match(new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, "m"));
  if (!match) throw new Error(`${name} not found in ${file}`);
  return match[1]!;
}

describe("MIN_DAEMON_VERSION", () => {
  const appVersion = daemonConstant("constants.py", "APP_VERSION");

  test("never exceeds the daemon's current APP_VERSION (it must name a release that exists)", () => {
    expect(appVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(MIN_DAEMON_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(isVersionAtLeast(appVersion, MIN_DAEMON_VERSION)).toBe(true);
  });

  test("the daemon sends the header the API reads", () => {
    expect(daemonConstant("api_client.py", "DAEMON_VERSION_HEADER")).toBe(DAEMON_VERSION_HEADER);
  });

  test("the daemon sends the channel header the API reads, with a channel it knows", () => {
    expect(daemonConstant("api_client.py", "DAEMON_CHANNEL_HEADER")).toBe(DAEMON_CHANNEL_HEADER);
    const client = readFileSync(join(DAEMON_SRC, "api_client.py"), "utf-8");
    for (const channel of DAEMON_CHANNELS) expect(client).toContain(`"${channel}"`);
    expect(resolveDaemonChannel(" Beta ")).toBe("beta");
    expect(resolveDaemonChannel("nightly")).toBeNull();
    expect(resolveDaemonChannel(undefined)).toBeNull();
  });

  test("the last header-less release is not ahead of the daemon of this repository", () => {
    // Equal on the commit that adds the header: build-daemon.yml bumps APP_VERSION when it releases it.
    expect(isVersionAtLeast(appVersion, LAST_HEADERLESS_DAEMON_VERSION)).toBe(true);
  });
});

describe("daemon version gate", () => {
  test("a header-less request is the last header-less release", () => {
    expect(resolveDaemonVersion(undefined)).toBe(LAST_HEADERLESS_DAEMON_VERSION);
    expect(resolveDaemonVersion("  ")).toBe(LAST_HEADERLESS_DAEMON_VERSION);
    expect(resolveDaemonVersion("1.0.80")).toBe("1.0.80");
  });

  test("compares numerically, part by part", () => {
    expect(isDaemonOutdated("1.0.9", "1.0.10")).toBe(true);
    expect(isDaemonOutdated("1.0.10", "1.0.10")).toBe(false);
    expect(isDaemonOutdated("1.1.0", "1.0.10")).toBe(false);
    expect(isDaemonOutdated("0.0.0-dev.abc1234", "1.0.0")).toBe(true);
    expect(isDaemonOutdated("garbage", "1.0.0")).toBe(true);
  });
});

describe("release gate thresholds", () => {
  test("are sane", async () => {
    const c = await import("./constants");
    expect(c.PROMOTION_MIN_EXPOSURE_HOURS).toBeGreaterThan(0);
    expect(c.PROMOTION_MIN_BETA_PLAYERS).toBeGreaterThanOrEqual(1);
    expect(c.PROMOTION_MAX_NEW_SIGNATURES).toBeGreaterThanOrEqual(0);
    expect(c.PROMOTION_MAX_OCCURRENCE_RATIO).toBeGreaterThan(1);
    expect(c.PROMOTION_MIN_OCCURRENCES_FOR_RATIO).toBeGreaterThan(0);
    // An unpromoted beta is flagged only once it could have been promoted.
    expect(c.STALE_BETA_DAYS * 24).toBeGreaterThan(c.PROMOTION_MIN_EXPOSURE_HOURS);
    expect(c.OUTDATED_SPIKE_RATIO).toBeGreaterThan(1);
    expect(c.ACTIVE_DAEMON_WINDOW_DAYS * 24 * 60).toBeGreaterThan(c.DAEMON_SIGHTING_THROTTLE_MINUTES);
  });
});
