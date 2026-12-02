import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users";

export const personalAccessTokens = pgTable("personal_access_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  // SHA-256 hash of the token; the raw token is only ever shown once at creation time.
  tokenHash: text("token_hash").notNull().unique(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  // Installed base (apps/api/src/services/daemon-fleet.service.ts): the daemon release
  // (`X-Daemon-Version`) and update channel (`X-Daemon-Channel`: stable/beta, null when the daemon
  // predates the header) last seen on this token, and when. Like `lastUsedAt`, written at most once
  // per `DAEMON_SIGHTING_THROTTLE_MINUTES` unless the version or channel changed (auth-token.ts).
  lastDaemonVersion: text("last_daemon_version"),
  lastDaemonChannel: text("last_daemon_channel"),
  lastDaemonSeenAt: timestamp("last_daemon_seen_at", { withTimezone: true }),
});

export type PersonalAccessToken = typeof personalAccessTokens.$inferSelect;
export type NewPersonalAccessToken = typeof personalAccessTokens.$inferInsert;
