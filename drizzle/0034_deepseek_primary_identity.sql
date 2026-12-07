-- DeepSeek-primary translation identity hardening.
--
-- Make prompt_fingerprint part of the translation identity so prompt,
-- glossary, provider, and session-mode changes cannot silently reuse stale
-- translation rows.

--> statement-breakpoint
ALTER TABLE "translations"
ALTER COLUMN "prompt_fingerprint" SET DEFAULT 'legacy';

--> statement-breakpoint
UPDATE "translations"
SET "prompt_fingerprint" = 'legacy'
WHERE "prompt_fingerprint" IS NULL;

--> statement-breakpoint
ALTER TABLE "translations"
ALTER COLUMN "prompt_fingerprint" SET NOT NULL;

--> statement-breakpoint
DROP INDEX IF EXISTS "translations_identity_idx";

--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "translations_identity_idx" ON "translations" (
  "episode_id",
  "target_language",
  "provider",
  "model_name",
  "prompt_version",
  "source_checksum",
  "prompt_fingerprint"
);

--> statement-breakpoint
ALTER TABLE "translation_sessions"
ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'openrouter' NOT NULL;

--> statement-breakpoint
ALTER TABLE "translation_settings"
ALTER COLUMN "model_name" SET DEFAULT 'deepseek/deepseek-v4-flash';
