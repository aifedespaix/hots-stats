CREATE TABLE "daemon_ingest_error_versions" (
	"error_id" uuid NOT NULL,
	"daemon_version" text NOT NULL,
	"occurrence_count" integer DEFAULT 0 NOT NULL,
	"first_occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daemon_ingest_error_versions_error_id_daemon_version_pk" PRIMARY KEY("error_id","daemon_version")
);
--> statement-breakpoint
CREATE TABLE "alert_deliveries" (
	"key" text PRIMARY KEY NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "error_alert_snapshots" (
	"key" text PRIMARY KEY NOT NULL,
	"occurrences" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "daemon_ingest_error_versions" ADD CONSTRAINT "daemon_ingest_error_versions_error_id_daemon_ingest_errors_id_fk" FOREIGN KEY ("error_id") REFERENCES "public"."daemon_ingest_errors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "daemon_ingest_error_versions_version_idx" ON "daemon_ingest_error_versions" USING btree ("daemon_version");--> statement-breakpoint
-- Backfill: rows reported before this table existed are attributed, whole, to the newest daemon
-- version they carry (the only one known).
INSERT INTO "daemon_ingest_error_versions" ("error_id", "daemon_version", "occurrence_count", "first_occurred_at", "last_occurred_at")
SELECT "id", COALESCE("daemon_version", 'unknown'), "occurrence_count", "first_occurred_at", "last_occurred_at"
FROM "daemon_ingest_errors";
