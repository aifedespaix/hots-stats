import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { env } from "../lib/env";

function bearer(c: Context): string {
  const header = c.req.header("Authorization");
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

function matches(actual: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Guards `/_internal/*` routes (debugging/tooling endpoints, not the
 * daemon or the web app) via `Authorization: Bearer <CLAUDE_INTERNAL_SECRET>`.
 * Deliberately separate from `authToken`/`authSession`: there's no user
 * account behind this, just a single shared secret held by whoever runs
 * `bun run check-build` or inspects quarantined replays.
 */
export const internalSecret = createMiddleware(async (c, next) => {
  if (!matches(bearer(c), env.CLAUDE_INTERNAL_SECRET)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  await next();
});

/**
 * Like `internalSecret`, but also accepts `INTERNAL_READONLY_SECRET` -- for GET/HEAD only. Mounted on
 * `/_internal/releases` (routes/internal-releases.ts), whose routes only read: a CI workflow can
 * hold that secret without being able to verify builds or resolve errors with it.
 */
export const internalReadOnlySecret = createMiddleware(async (c, next) => {
  const token = bearer(c);
  const readOnly = c.req.method === "GET" || c.req.method === "HEAD";
  if (!matches(token, env.CLAUDE_INTERNAL_SECRET) && !(readOnly && matches(token, env.INTERNAL_READONLY_SECRET))) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  await next();
});
