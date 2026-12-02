CREATE TABLE "daemon_error_daily_counts" (
	"error_id" uuid NOT NULL,
	"daemon_version" text NOT NULL,
	"day" date NOT NULL,
	"occurrences" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "daemon_error_daily_counts_error_id_daemon_version_day_pk" PRIMARY KEY("error_id","daemon_version","day")
);
--> statement-breakpoint
CREATE TABLE "daemon_outdated_responses" (
	"hour" timestamp with time zone NOT NULL,
	"daemon_version" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "daemon_outdated_responses_hour_daemon_version_pk" PRIMARY KEY("hour","daemon_version")
);
--> statement-breakpoint
CREATE TABLE "daemon_release_retractions" (
	"daemon_version" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"retracted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retracted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "daemon_version_sightings" (
	"token_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"daemon_version" text NOT NULL,
	"channel" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daemon_version_sightings_token_id_daemon_version_pk" PRIMARY KEY("token_id","daemon_version")
);
--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD COLUMN "last_daemon_version" text;--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD COLUMN "last_daemon_channel" text;--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD COLUMN "last_daemon_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "daemon_error_daily_counts" ADD CONSTRAINT "daemon_error_daily_counts_error_id_daemon_ingest_errors_id_fk" FOREIGN KEY ("error_id") REFERENCES "public"."daemon_ingest_errors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daemon_release_retractions" ADD CONSTRAINT "daemon_release_retractions_retracted_by_users_id_fk" FOREIGN KEY ("retracted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daemon_version_sightings" ADD CONSTRAINT "daemon_version_sightings_token_id_personal_access_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."personal_access_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daemon_version_sightings" ADD CONSTRAINT "daemon_version_sightings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "daemon_error_daily_counts_version_day_idx" ON "daemon_error_daily_counts" USING btree ("daemon_version","day");--> statement-breakpoint
CREATE INDEX "daemon_version_sightings_version_idx" ON "daemon_version_sightings" USING btree ("daemon_version");--> statement-breakpoint
CREATE INDEX "daemon_version_sightings_last_seen_idx" ON "daemon_version_sightings" USING btree ("last_seen_at");--> statement-breakpoint
-- Backfill: per-release totals reported before this table existed are attributed, whole, to the
-- day of their last occurrence (the only date known).
INSERT INTO "daemon_error_daily_counts" ("error_id", "daemon_version", "day", "occurrences")
SELECT "error_id", "daemon_version", ("last_occurred_at" AT TIME ZONE 'UTC')::date, "occurrence_count"
FROM "daemon_ingest_error_versions";
