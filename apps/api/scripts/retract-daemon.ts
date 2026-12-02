#!/usr/bin/env bun
import { isReleaseVersion } from "../src/lib/daemon-version";
import { cancelRetraction, retractDaemonVersion } from "../src/services/daemon-fleet.service";

/**
 * `bun run retract-daemon <version> "<reason>"` / `bun run retract-daemon --cancel <version>` --
 * step 1 of the "Retrait d'une bêta" procedure (CLAUDE.md), same as /admin/releases' "Retirer":
 * records the retraction that `GET /ingest/version` announces to every daemon. Step 2 is
 * .github/workflows/retract-daemon.yml (pulls the release from the GitHub feed).
 */
async function main() {
  const args = process.argv.slice(2);
  const cancel = args[0] === "--cancel";
  const version = (cancel ? args[1] : args[0])?.replace(/^v/, "");
  const reason = args.slice(1).join(" ").trim();
  if (!version || !isReleaseVersion(version) || (!cancel && reason.length < 3)) {
    console.error('Usage: bun run retract-daemon <version> "<reason>"  |  bun run retract-daemon --cancel <version>');
    process.exit(1);
  }
  if (cancel) {
    const existed = await cancelRetraction(version);
    console.log(existed ? `✓ Retraction of v${version} cancelled.` : `v${version} was not retracted.`);
    return;
  }
  await retractDaemonVersion(version, reason, null);
  console.log(`✓ v${version} retracted. Daemons on it go back to the latest stable at their next API check (<= 10 min).`);
  console.log("  Next: run the 'Retract Daemon' workflow to pull it from the GitHub feed.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => process.exit(0));
