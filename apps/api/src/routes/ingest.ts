import type { User } from "@hots-stats/db";
import { daemonErrorReportInputSchema, matchLookupInputSchema } from "@hots-stats/shared-types";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  API_VERSION,
  LATEST_DAEMON_PROTOCOL_BUILD,
  MIN_DAEMON_VERSION,
  MIN_HEROPROTOCOL_VERSION,
  MIN_PARSER_VERSION,
} from "../constants";
import { resolveScope } from "../lib/account-scope";
import {
  DAEMON_VERSION_HEADER,
  daemonOutdatedMessage,
  isDaemonOutdated,
  resolveDaemonVersion,
} from "../lib/daemon-version";
import { type ErrorLogContext, setErrorLogContext } from "../lib/error-handler";
import { authToken } from "../middleware/auth-token";
import { recordDaemonError } from "../services/daemon-errors.service";
import { listRetractedDaemonVersions, recordOutdatedResponse } from "../services/daemon-fleet.service";
import { getLatestSeenBaseBuild } from "../services/ingested-builds.service";
import { lookupMatches } from "../services/match-lookup.service";
import { listAccounts } from "../services/player-accounts.service";
import { ingestReplayPayload } from "../services/replay-ingest.service";
import { getStatsSummary } from "../services/stats.service";

type Env = { Variables: { user: User; errorLogContext?: ErrorLogContext } };

/**
 * Largest request body accepted from the daemon. The biggest real payload
 * measured across the 62 replays in `debug/` (spatial block included) is
 * ~250 KB, so this leaves ~20x headroom while keeping a forged multi-hundred-MB
 * body from ever being buffered and JSON-parsed in memory on the Raspberry Pi.
 */
export const MAX_INGEST_BODY_BYTES = 5 * 1024 * 1024;

/**
 * POST /ingest, POST /ingest/matches/lookup, GET /ingest/summary, GET /ingest/version — called by the
 * Python daemon, authenticated via Personal Access Token (Bearer), not the
 * session cookie (unlike every other route, which the web dashboard calls
 * with a cookie via `authSession`).
 */
export const ingestRoute = new Hono<Env>()
  .use("*", authToken)
  .use(
    "*",
    bodyLimit({
      maxSize: MAX_INGEST_BODY_BYTES,
      onError: (c) => c.json({ error: `Payload too large (max ${MAX_INGEST_BODY_BYTES} bytes)` }, 413),
    }),
  )
  // Lets the daemon's settings window list the accounts linked to its token
  // (multi-account support) without needing a browser session.
  .get("/accounts", async (c) => {
    const user = c.get("user");
    return c.json({ accounts: await listAccounts(user.id) });
  })
  .get("/summary", async (c) => {
    // Lets the daemon's settings window show "games recorded" without a
    // browser session — same summary as the web dashboard's /stats/summary,
    // just reachable with the token the daemon already has.
    const user = c.get("user");
    return c.json(await getStatsSummary(await resolveScope(user.id)));
  })
  .get("/version", async (c) => {
    // Checked by the daemon on every startup (see sync_state.py /
    // app.py's `_sync_api_version`) so *the API* -- not the daemon -- gets
    // to decide when previously-synced replays need reprocessing, and
    // shown as-is in the settings window (gui.py).
    //
    // `dataResetAt` is the same idea scoped to one account instead of every
    // daemon: null until this user ever hits "Réinitialiser mes données" in
    // Settings (see routes/auth.ts's POST /me/reset-data), after which the
    // daemon drops ALL of its local sync state (not just stale entries) so
    // every replay still on disk gets reparsed and re-uploaded from scratch.
    //
    // `latestSeenBaseBuild` is the largest replay build any daemon has uploaded (see
    // ingested_builds): above the daemon's newest bundled `heroprotocol` decoder, it means
    // replays of that build are being decoded through the parser's fallback right now.
    // `latestDaemonProtocolBuild` is that decoder's build in the latest published daemon.
    //
    // `minDaemonVersion`: below it, `POST /` answers 426 (see below); the daemon checks it here
    // too, so it can hold its queue and look for an update before even trying an upload.
    //
    // `retractedDaemonVersions`: releases pulled back (daemon_release_retractions, a bad beta). A
    // daemon running one goes back to the latest stable release (Velopack `AllowVersionDowngrade`,
    // daemon-python/src/updater.py) and none ever installs one again.
    const user = c.get("user");
    return c.json({
      apiVersion: API_VERSION,
      minParserVersion: MIN_PARSER_VERSION,
      minDaemonVersion: MIN_DAEMON_VERSION,
      minHeroprotocolVersion: MIN_HEROPROTOCOL_VERSION,
      latestSeenBaseBuild: await getLatestSeenBaseBuild(),
      latestDaemonProtocolBuild: LATEST_DAEMON_PROTOCOL_BUILD,
      retractedDaemonVersions: await listRetractedDaemonVersions(),
      dataResetAt: user.dataResetAt ? user.dataResetAt.toISOString() : null,
    });
  })
  .post("/", async (c) => {
    // Checked before the body is even parsed: a daemon below MIN_DAEMON_VERSION gets a 426 it
    // recognises (`code`), keeps the replay queued without spending a retry, and updates itself
    // (daemon-python/src/api_client.py's `DaemonOutdatedError`). Older daemons that don't know
    // the code just see a failed upload, retried after their own background update.
    const daemonVersion = resolveDaemonVersion(c.req.header(DAEMON_VERSION_HEADER));
    if (isDaemonOutdated(daemonVersion, MIN_DAEMON_VERSION)) {
      // Counted per hour and version: the adoption view's "426 servis" and the error-alert job's
      // "hausse des 426" (services/daemon-fleet.service.ts). Never lets bookkeeping fail the answer.
      await recordOutdatedResponse(daemonVersion).catch((err) =>
        console.warn("[ingest] could not count a 426", err),
      );
      return c.json(
        {
          error: daemonOutdatedMessage(daemonVersion, MIN_DAEMON_VERSION),
          code: "daemon_outdated",
          daemonVersion,
          minDaemonVersion: MIN_DAEMON_VERSION,
        },
        426,
      );
    }

    const body = await c.req.json().catch(() => null);
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const record = body as Record<string, unknown>;
    const user = c.get("user");
    // Logged with the stack if anything below throws (see lib/error-handler.ts): enough to find
    // the replay and the build again, nothing more of the body.
    setErrorLogContext(c, {
      replayHash: typeof record.replayHash === "string" ? record.replayHash.slice(0, 128) : null,
      baseBuild: typeof record.m_baseBuild === "number" ? record.m_baseBuild : null,
      parserVersion: typeof record.parserVersion === "string" ? record.parserVersion.slice(0, 32) : null,
    });
    const result = await ingestReplayPayload(record, user.id);

    switch (result.status) {
      case "invalid":
        return c.json({ error: result.detail }, 400);
      case "quarantined":
        return c.json({ quarantined: true, baseBuild: result.baseBuild }, 202);
      case "processed":
        return c.json(
          result.upserted
            ? { upserted: true, matchId: result.matchId }
            : { upserted: false, matchId: result.matchId, reason: result.reason },
          result.upserted ? 201 : 200,
        );
    }
  })
  .post("/matches/lookup", async (c) => {
    // Fills the daemon's Sync table for replays synced before it tracked display data locally
    // (see daemon-python/src/history_enricher.py); only ever returns the caller's own matches.
    const parsed = matchLookupInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }
    const user = c.get("user");
    return c.json({ matches: await lookupMatches(user.id, parsed.data) });
  })
  .post("/errors", async (c) => {
    // Best-effort report of a *local* ingestion failure the daemon already
    // recorded in its own sync_state.db (see ingestion.py's `_report_error`)
    // -- unlike the rest of this route, a bad body here doesn't mean a bad
    // replay, so it's surfaced with the same 400 shape rather than silently
    // dropped, but the daemon itself never lets a failure here interrupt
    // the sync loop (see api_client.py's `post_ingest_error`).
    const parsed = daemonErrorReportInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }
    const user = c.get("user");
    await recordDaemonError(user.id, parsed.data);
    return c.json({ status: "ok" }, 202);
  });
