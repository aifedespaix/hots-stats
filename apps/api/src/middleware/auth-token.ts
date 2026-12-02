import { type User, db, personalAccessTokens, users } from "@hots-stats/db";
import { and, eq, isNull } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import {
  DAEMON_CHANNEL_HEADER,
  DAEMON_VERSION_HEADER,
  declaredDaemonVersion,
  resolveDaemonChannel,
} from "../lib/daemon-version";
import { hashToken } from "../lib/tokens";
import { planTokenUse, recordTokenUse } from "../services/daemon-fleet.service";

type Env = { Variables: { user: User } };

/**
 * Authenticates the daemon via `Authorization: Bearer <personal access token>`, and records which
 * daemon release / channel the token runs (`X-Daemon-Version` / `X-Daemon-Channel`, the installed
 * base of services/daemon-fleet.service.ts). Throttled: `last_used_at` and the daemon sighting are
 * written at most once per `DAEMON_SIGHTING_THROTTLE_MINUTES` per token, or at once when the version
 * or channel changed -- the row read for authentication already carries what's needed to decide.
 */
export const authToken = createMiddleware<Env>(async (c, next) => {
  const header = c.req.header("Authorization");
  if (!header?.startsWith("Bearer ")) {
    return c.json({ error: "Missing bearer token" }, 401);
  }

  const tokenHash = hashToken(header.slice("Bearer ".length));

  const [row] = await db
    .select({
      tokenId: personalAccessTokens.id,
      lastUsedAt: personalAccessTokens.lastUsedAt,
      lastDaemonVersion: personalAccessTokens.lastDaemonVersion,
      lastDaemonChannel: personalAccessTokens.lastDaemonChannel,
      lastDaemonSeenAt: personalAccessTokens.lastDaemonSeenAt,
      user: users,
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(users.id, personalAccessTokens.userId))
    .where(and(eq(personalAccessTokens.tokenHash, tokenHash), isNull(personalAccessTokens.revokedAt)))
    .limit(1);

  if (!row) {
    return c.json({ error: "Invalid or revoked token" }, 401);
  }

  const observed = {
    version: declaredDaemonVersion(c.req.header(DAEMON_VERSION_HEADER)),
    channel: resolveDaemonChannel(c.req.header(DAEMON_CHANNEL_HEADER)),
  };
  const now = new Date();
  try {
    await recordTokenUse({ tokenId: row.tokenId, userId: row.user.id }, observed, planTokenUse(row, observed, now), now);
  } catch (err) {
    // Bookkeeping only: never fail an upload because the adoption counters couldn't be written.
    console.warn("[auth-token] could not record the token's use", err);
  }

  c.set("user", row.user);
  await next();
});
