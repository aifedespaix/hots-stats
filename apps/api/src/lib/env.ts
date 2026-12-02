import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  DATABASE_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(3001),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  // Publicly reachable URL of this API, used to build the Google OAuth redirect URI.
  API_PUBLIC_URL: z.string().url().default("http://localhost:3001"),
  // Domain attribute for the session cookie, e.g. ".mondomaine.fr". Required
  // whenever the web app and the API live on different subdomains of the
  // same parent domain — without it the cookie is scoped to the API's own
  // host only, so the web app's SSR (which forwards the browser's Cookie
  // header) never sees the session and keeps bouncing logged-in users back
  // to /login. Leave unset for same-host setups (e.g. local dev).
  COOKIE_DOMAIN: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  // Optional, unlike Google's: Battle.net login is only offered (see
  // GET /auth/providers) when both are set. Lets self-hosted instances skip
  // registering a Battle.net OAuth client entirely.
  BATTLENET_CLIENT_ID: z.string().min(1).optional(),
  BATTLENET_CLIENT_SECRET: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(32),
  // Internal-only Python microservice (apps/replay-parser) that turns a raw
  // `.StormReplay` upload from the web dropzone (POST /uploads) into the
  // same parsed JSON the daemon posts to POST /ingest. Reached over the
  // docker-compose internal network in production -- never exposed publicly.
  REPLAY_PARSER_URL: z.string().url().default("http://localhost:8090"),
  // Shared secret for the internal `/_internal/*` routes (e.g. quarantine
  // sample inspection) -- not tied to a user account, so it can't reuse
  // `authToken`/`authSession`. Not meant to be exposed to the daemon or web app.
  CLAUDE_INTERNAL_SECRET: z.string().min(32),
  // Read-only counterpart, accepted only by the GET routes of `/_internal/releases` (the release
  // gate read by .github/workflows/promote-daemon.yml / retract-daemon.yml, which hold it as the
  // `HOTS_API_READONLY_SECRET` repository secret). Can't verify builds or resolve errors. Unset =
  // those routes accept only CLAUDE_INTERNAL_SECRET.
  INTERNAL_READONLY_SECRET: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(32).optional()),
  // Incoming-webhook URL (Slack or Discord compatible, see services/error-alerts.service.ts) the
  // error-alert job posts new daemon error fingerprints, occurrence spikes and new HotS builds to.
  // Unset (or empty) = the job is disabled.
  ALERT_WEBHOOK_URL: z.preprocess((value) => (value === "" ? undefined : value), z.string().url().optional()),
  // Minutes between two alert passes.
  ALERT_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(24 * 60).default(15),
});

export const env = envSchema.parse(process.env);
