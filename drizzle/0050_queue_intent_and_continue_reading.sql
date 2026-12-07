ALTER TABLE translation_sessions ADD COLUMN is_correction boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE reading_progress ADD COLUMN continue_hidden_at timestamptz;
