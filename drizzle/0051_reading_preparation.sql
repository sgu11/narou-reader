ALTER TABLE translation_sessions ADD COLUMN prepare_reading boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE translation_sessions ADD COLUMN source_failed_indexes integer[] NOT NULL DEFAULT '{}'::integer[];
