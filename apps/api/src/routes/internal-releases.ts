import { Hono } from "hono";
import { z } from "zod";
import { isReleaseVersion } from "../lib/daemon-version";
import { internalReadOnlySecret } from "../middleware/internal-secret";
import { listRetractions } from "../services/daemon-fleet.service";
import { compareReleases } from "../services/release-gate.service";

const releaseVersion = z
  .string()
  .trim()
  .transform((v) => v.replace(/^v/, ""))
  .refine(isReleaseVersion, "expected a release version such as 1.0.74");

const compareQuerySchema = z.object({ beta: releaseVersion, stable: releaseVersion });

/**
 * `/_internal/releases/*` -- the release gate, read-only (`internalReadOnlySecret`: the full internal
 * secret, or `INTERNAL_READONLY_SECRET` for GETs). Mounted in index.ts *before* `/_internal`, so
 * these routes answer before routes/internal.ts' full-secret middleware is reached.
 *
 * - `GET /compare?beta=1.0.75&stable=1.0.74`: a beta vs. the previous stable (exposure, beta players,
 *   same-window errors per active player, new error signatures) and the gate's verdict
 *   (`verdict.promotable`, `verdict.failures`). promote-daemon.yml fails unless promotable.
 * - `GET /retractions`: retracted releases (retract-daemon.yml checks the API knows before pulling
 *   a release from the GitHub feed).
 */
export const internalReleasesRoute = new Hono()
  .use("*", internalReadOnlySecret)
  .get("/compare", async (c) => {
    const query = compareQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return c.json({ error: query.error.flatten() }, 400);
    }
    if (query.data.beta === query.data.stable) {
      return c.json({ error: "beta and stable must differ" }, 400);
    }
    return c.json(await compareReleases(query.data));
  })
  .get("/retractions", async (c) => c.json({ retractions: await listRetractions() }));
