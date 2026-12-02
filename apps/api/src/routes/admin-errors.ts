import type { User } from "@hots-stats/db";
import { daemonErrorTypeEnum } from "@hots-stats/db";
import { Hono } from "hono";
import { z } from "zod";
import { authSession, requireUser } from "../middleware/auth-session";
import { requireAdmin } from "../middleware/require-admin";
import {
  DAEMON_ERROR_SORTS,
  getDaemonErrorVersionBreakdown,
  listDaemonErrorsByFingerprint,
  markDaemonErrorsResolved,
} from "../services/daemon-errors.service";
import { getDecoderProvenanceOverview, getNewBuildAlert } from "../services/decoder-provenance.service";
import { getLatestSeenBaseBuild } from "../services/ingested-builds.service";

type Env = { Variables: { user?: User } };

const listQuerySchema = z.object({
  errorType: z.enum(daemonErrorTypeEnum.enumValues).optional(),
  sort: z.enum(DAEMON_ERROR_SORTS).default("lastSeen"),
  limit: z.coerce.number().int().positive().max(500).default(200),
});

const resolveBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
});

/**
 * Admin view of daemon-reported errors (`POST /ingest/errors`), aggregated by fingerprint --
 * session cookie + `requireAdmin`, like `/admin/spatial`. Backs apps/web/app/pages/admin/errors.vue.
 * `/_internal/errors` (shared-secret, grouped by message) stays for scripted triage.
 */
export const adminErrorsRoute = new Hono<Env>()
  .use("*", authSession, requireUser, requireAdmin)
  .get("/", async (c) => {
    const query = listQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return c.json({ error: query.error.flatten() }, 400);
    }
    const errors = await listDaemonErrorsByFingerprint(query.data);
    return c.json({ errorTypes: daemonErrorTypeEnum.enumValues, errors });
  })
  // Errors per daemon release (daemon_ingest_error_versions): spots a regression a release shipped.
  .get("/versions", async (c) => c.json({ versions: await getDaemonErrorVersionBreakdown() }))
  // Stored matches decoded through the daemon's protocol fallback, per (baseBuild, protocolBuild).
  .get("/decoders", async (c) => c.json(await getDecoderProvenanceOverview()))
  // Newest uploaded build vs. the latest published daemon's newest decoder (banner on /admin).
  .get("/new-build", async (c) => c.json(await getNewBuildAlert(await getLatestSeenBaseBuild())))
  .post("/resolve", async (c) => {
    const body = resolveBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: body.error.flatten() }, 400);
    }
    return c.json({ resolved: await markDaemonErrorsResolved(body.data.ids) });
  });
