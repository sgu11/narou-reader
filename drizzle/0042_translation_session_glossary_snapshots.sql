-- Freeze the exact glossary/system-prefix evidence used by a bulk session.
-- Nullable columns preserve pre-existing sessions; newly created sessions
-- always write both snapshots before their first durable advance job.
ALTER TABLE "translation_sessions"
  ADD COLUMN IF NOT EXISTS "glossary_snapshot" text;
--> statement-breakpoint
ALTER TABLE "translation_sessions"
  ADD COLUMN IF NOT EXISTS "runtime_profile_snapshot" jsonb;
--> statement-breakpoint

-- Preserve automatic competing Korean renderings on the suggested row so a
-- reviewer can compare provenance instead of losing the alternate candidate.
ALTER TABLE "novel_glossary_entries"
  ADD COLUMN IF NOT EXISTS "suggestion_history" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint

-- Historical builds permitted parallel active sessions. Do not silently pick
-- a winner or cancel user work during DDL. Fail closed so an operator can
-- inspect and resolve the exact sessions before retrying this migration.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "translation_sessions"
    WHERE "status" = 'active'
    GROUP BY "novel_id"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      '0042 requires at most one active translation session per novel; resolve duplicate active sessions before retrying';
  END IF;
END
$$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "translation_sessions_one_active_per_novel_idx"
  ON "translation_sessions" ("novel_id")
  WHERE "status" = 'active';
--> statement-breakpoint
DROP INDEX IF EXISTS "translations_identity_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "translations_standalone_identity_idx" ON "translations" (
  "episode_id",
  "target_language",
  "provider",
  "model_name",
  "prompt_version",
  "source_checksum",
  "prompt_fingerprint"
) WHERE "session_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "translations_session_identity_idx" ON "translations" (
  "episode_id",
  "target_language",
  "provider",
  "model_name",
  "prompt_version",
  "source_checksum",
  "prompt_fingerprint",
  "session_id"
) WHERE "session_id" IS NOT NULL;
