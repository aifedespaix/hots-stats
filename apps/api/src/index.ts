import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { startDaemonErrorsRetentionJob } from "./jobs/daemon-errors-retention.job";
import { startErrorAlertsJob } from "./jobs/error-alerts.job";
import { startQuarantineRetentionJob } from "./jobs/quarantine-retention.job";
import { startQuarantineVerificationJob } from "./jobs/quarantine-verification.job";
import { env } from "./lib/env";
import { handleUnhandledError } from "./lib/error-handler";
import { adminErrorsRoute } from "./routes/admin-errors";
import { adminReleasesRoute } from "./routes/admin-releases";
import { adminSpatialRoute } from "./routes/admin-spatial";
import { authRoute } from "./routes/auth";
import { daemonAuthRoute } from "./routes/daemon-auth";
import { compareRoute } from "./routes/compare";
import { draftRoute } from "./routes/draft";
import { friendsRoute } from "./routes/friends";
import { healthRoute } from "./routes/health";
import { heroesRoute } from "./routes/heroes";
import { ingestRoute } from "./routes/ingest";
import { internalRoute } from "./routes/internal";
import { internalReleasesRoute } from "./routes/internal-releases";
import { mapsRoute } from "./routes/maps";
import { matchesRoute } from "./routes/matches";
import { playersRoute } from "./routes/players";
import { goalsRoute } from "./routes/goals";
import { publicRoute } from "./routes/public";
import { spatialAggregateRoute } from "./routes/spatial-aggregate";
import { spatialRoute } from "./routes/spatial";
import { statsRoute } from "./routes/stats";
import { talentAnalyzerRoute } from "./routes/talent-analyzer";
import { tokensRoute } from "./routes/tokens";
import { uploadsRoute } from "./routes/uploads";
import { weaknessesRoute } from "./routes/weaknesses";

const app = new Hono();

app.use(logger());
app.use(
  "*",
  cors({
    origin: env.WEB_ORIGIN,
    credentials: true,
  }),
);

app.route("/health", healthRoute);
app.route("/auth", authRoute);
app.route("/auth/daemon", daemonAuthRoute);
app.route("/tokens", tokensRoute);
app.route("/ingest", ingestRoute);
app.route("/uploads", uploadsRoute);
app.route("/matches", matchesRoute);
app.route("/stats", statsRoute);
app.route("/goals", goalsRoute);
app.route("/heroes", heroesRoute);
app.route("/players", playersRoute);
app.route("/friends", friendsRoute);
app.route("/compare", compareRoute);
app.route("/draft", draftRoute);
app.route("/weaknesses", weaknessesRoute);
app.route("/maps", mapsRoute);
app.route("/talent-analyzer", talentAnalyzerRoute);
app.route("/public", publicRoute);
// Before `/_internal`: the release gate accepts the read-only secret too (routes/internal-releases.ts),
// and answers before internalRoute's full-secret middleware is reached.
app.route("/_internal/releases", internalReleasesRoute);
app.route("/_internal", internalRoute);
// The dashboard /spatial router is mounted first so its exact routes win
// over the daemon router's use("*") Bearer middleware; the daemon's wildcard
// still guards every other /spatial path. See routes/spatial-aggregate.ts.
app.route("/spatial", spatialAggregateRoute);
app.route("/spatial", spatialRoute);
app.route("/admin/spatial", adminSpatialRoute);
app.route("/admin/errors", adminErrorsRoute);
app.route("/admin/releases", adminReleasesRoute);

// Uncaught errors become a JSON 500 with an opaque errorId; method, path, user,
// request context and stack go to the server log only (see lib/error-handler.ts).
app.onError(handleUnhandledError);

startQuarantineVerificationJob();
startDaemonErrorsRetentionJob();
startQuarantineRetentionJob();
startErrorAlertsJob();

export default {
  port: env.PORT,
  fetch: app.fetch,
};
