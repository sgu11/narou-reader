ALTER TABLE "translations" ADD COLUMN "replaces_translation_id" uuid;
--> statement-breakpoint
DROP INDEX "translations_standalone_identity_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX "translations_standalone_identity_idx" ON "translations" (
  "episode_id", "target_language", "provider", "model_name", "prompt_version",
  "source_checksum", "prompt_fingerprint"
) WHERE "session_id" IS NULL AND "replaces_translation_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "translations_replacement_identity_idx" ON "translations" (
  "episode_id", "target_language", "provider", "model_name", "prompt_version",
  "source_checksum", "prompt_fingerprint", "replaces_translation_id"
) WHERE "session_id" IS NULL AND "replaces_translation_id" IS NOT NULL;
