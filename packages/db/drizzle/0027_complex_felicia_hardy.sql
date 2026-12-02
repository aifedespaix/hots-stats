CREATE TABLE "ingested_builds" (
	"base_build" integer PRIMARY KEY NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"upload_count" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
DROP INDEX "daemon_ingest_errors_user_replay_idx";--> statement-breakpoint
CREATE INDEX "daemon_ingest_errors_status_last_idx" ON "daemon_ingest_errors" USING btree ("status","last_occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "daemon_ingest_errors_user_replay_idx" ON "daemon_ingest_errors" USING btree ("user_id","replay_hash") WHERE "daemon_ingest_errors"."fingerprint" IS NULL;--> statement-breakpoint
-- Backfill from what is already stored, so `latestSeenBaseBuild` is meaningful right after deploy.
INSERT INTO "ingested_builds" ("base_build", "first_seen_at", "last_seen_at", "upload_count")
SELECT "base_build", min("seen_at"), max("seen_at"), count(*)::integer FROM (
	SELECT split_part("game_version", '.', 4)::integer AS "base_build", "created_at" AS "seen_at"
	FROM "matches" WHERE "game_version" ~ '^\d+\.\d+\.\d+\.\d{1,9}$'
	UNION ALL
	SELECT "base_build", "received_at" AS "seen_at" FROM "raw_replays_quarantine"
) AS "seen"
GROUP BY "base_build"
ON CONFLICT ("base_build") DO NOTHING;
