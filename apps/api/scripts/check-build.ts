#!/usr/bin/env bun
import { verifyQuarantinedBuild } from "../src/services/build-verification.service";

/**
 * `bun run check-build <buildId>` -- thin CLI wrapper around
 * `verifyQuarantinedBuild` (see `build-verification.service.ts` for the
 * actual logic, shared with `POST /_internal/quarantine/:buildId/verify`).
 */
async function main() {
  const buildArg = process.argv[2];
  const baseBuild = Number.parseInt(buildArg ?? "", 10);
  if (!buildArg || Number.isNaN(baseBuild)) {
    console.error("Usage: bun run check-build <buildId>");
    process.exit(1);
  }

  const result = await verifyQuarantinedBuild(baseBuild);
  if (result === null) {
    console.log(`No pending quarantined replays for build ${baseBuild}.`);
    return;
  }

  console.log(`Tested ${result.testedCount} quarantined replay(s) for build ${baseBuild}.`);
  console.log(`Inserted ${result.insertedCount}, failed ${result.failures.length}.`);

  for (const failure of result.failures) {
    console.error(`\nReplay ${failure.id}:`);
    console.error(JSON.stringify(failure.issues, null, 2));
  }

  if (result.insertedCount === 0 && result.failures.length > 0) {
    console.error(`\n✗ No replay of build ${baseBuild} parsed with its adapter -- a custom adapter is likely required.`);
    process.exit(1);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => process.exit(0));
