import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

/** Request facts worth having next to a stack trace -- never anything a player didn't already send. */
export type ErrorLogContext = Record<string, string | number | null | undefined>;

const CONTEXT_KEY = "errorLogContext";

/**
 * Attaches facts about the request being handled (e.g. `replayHash`, `baseBuild` on `POST /ingest`)
 * so that, if the handler later throws, `handleUnhandledError` logs them with the stack. Merges
 * into what an earlier middleware may already have set.
 */
export function setErrorLogContext(c: Context<any>, context: ErrorLogContext): void {
  const existing = (c.get(CONTEXT_KEY) as ErrorLogContext | undefined) ?? {};
  c.set(CONTEXT_KEY, { ...existing, ...context });
}

/**
 * `app.onError`: an uncaught error becomes a generic JSON 500 (the shape every route already uses
 * for its own errors, and what the daemon's `_safe_json` logs) carrying only an opaque
 * `errorId`. Everything needed to reproduce -- method, path, user id, the context set with
 * `setErrorLogContext`, and the stack -- goes to the server log under that same id, never into
 * the response. The daemon gives up on a payload after 3 such 5xx (PayloadRejectedError), so this
 * log line is the only trace of why that replay never made it.
 */
export function handleUnhandledError(err: Error, c: Context<any>): Response {
  if (err instanceof HTTPException) return err.getResponse();
  const errorId = crypto.randomUUID().slice(0, 8);
  const user = c.get("user") as { id?: string } | undefined;
  const context = {
    errorId,
    method: c.req.method,
    path: c.req.path,
    userId: user?.id ?? null,
    ...((c.get(CONTEXT_KEY) as ErrorLogContext | undefined) ?? {}),
  };
  console.error(`Unhandled error ${JSON.stringify(context)}\n${describeError(err)}`);
  return c.json({ error: "Internal server error", errorId }, 500);
}

/**
 * Stack of `err` plus its `cause` chain: Drizzle wraps every database failure in a
 * `DrizzleQueryError` ("Failed query: ...") whose own message never says *why* -- the Postgres
 * error (constraint, trigger, out-of-range value...) is only on `cause`.
 */
export function describeError(err: unknown, depth = 0): string {
  const text = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
  const cause = err instanceof Error ? err.cause : undefined;
  if (cause === undefined || depth >= 5) return text;
  return `${text}\nCaused by: ${describeError(cause, depth + 1)}`;
}
