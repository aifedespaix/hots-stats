import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LATEST_DAEMON_PROTOCOL_BUILD, MIN_HEROPROTOCOL_VERSION } from "./constants";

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
