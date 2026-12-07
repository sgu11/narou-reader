-- Persist the provider routing preference alongside the selected model. Legacy
-- rows deliberately become `auto`, preserving the pre-preference behavior.
ALTER TABLE "translation_settings"
  ADD COLUMN IF NOT EXISTS "provider" text NOT NULL DEFAULT 'auto';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'translation_settings_provider_check'
      AND conrelid = 'translation_settings'::regclass
  ) THEN
    ALTER TABLE "translation_settings"
      ADD CONSTRAINT "translation_settings_provider_check"
      CHECK ("provider" IN ('auto', 'deepseek-native', 'openrouter', 'cpa'));
  END IF;
END
$$;
