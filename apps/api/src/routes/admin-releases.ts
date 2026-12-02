import type { User } from "@hots-stats/db";
import { Hono } from "hono";
import { z } from "zod";
import { isReleaseVersion } from "../lib/daemon-version";
import { authSession, requireUser } from "../middleware/auth-session";
import { requireAdmin } from "../middleware/require-admin";
import {
  cancelRetraction,
  getFleetOverview,
  retractDaemonVersion,
} from "../services/daemon-fleet.service";
import { compareReleases, getCurrentBetas } from "../services/release-gate.service";

type Env = { Variables: { user?: User } };

const releaseVersion = z
  .string()
  .trim()
  .transform((v) => v.replace(/^v/, ""))
  .refine(isReleaseVersion, "expected a release version such as 1.0.74");

const overviewQuerySchema = z.object({ minDaemonVersion: releaseVersion.optional() });
const compareQuerySchema = z.object({ beta: releaseVersion, stable: releaseVersion });
const retractBodySchema = z.object({ daemonVersion: releaseVersion, reason: z.string().trim().min(3).max(500) });

/**
 * Admin view of daemon releases (session cookie + `requireAdmin`), backs
 * apps/web/app/pages/admin/releases.vue: the installed base per version and channel with a
 * `MIN_DAEMON_VERSION` what-if, recent 426s, the beta-vs-stable comparison of the release gate,
 * and retractions (the first step of the "Retrait d'une bêta" procedure, CLAUDE.md).
 */
export const adminReleasesRoute = new Hono<Env>()
  .use("*", authSession, requireUser, requireAdmin)
  .get("/", async (c) => {
    const query = overviewQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return c.json({ error: query.error.flatten() }, 400);
    }
    const [overview, betas] = await Promise.all([getFleetOverview(query.data), getCurrentBetas()]);
    return c.json({ ...overview, betas: betas.map((b) => ({ ...b, firstSeenAt: b.firstSeenAt.toISOString() })) });
  })
  .get("/compare", async (c) => {
    const query = compareQuerySchema.safeParse(c.req.query());
    if (!query.success || query.data.beta === query.data.stable) {
      return c.json({ error: query.success ? "beta and stable must differ" : query.error.flatten() }, 400);
    }
    return c.json(await compareReleases(query.data));
  })
  .post("/retractions", async (c) => {
    const body = retractBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: body.error.flatten() }, 400);
    }
    await retractDaemonVersion(body.data.daemonVersion, body.data.reason, c.get("user")?.id ?? null);
    return c.json({ retracted: body.data.daemonVersion }, 201);
  })
  .delete("/retractions/:version", async (c) => {
    const version = releaseVersion.safeParse(c.req.param("version"));
    if (!version.success) {
      return c.json({ error: version.error.flatten() }, 400);
    }
    const existed = await cancelRetraction(version.data);
    return existed ? c.json({ cancelled: version.data }) : c.json({ error: "Not retracted" }, 404);
  });
