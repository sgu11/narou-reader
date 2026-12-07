ALTER TABLE "translation_settings"
  DROP CONSTRAINT "translation_settings_provider_check",
  ADD CONSTRAINT "translation_settings_provider_check"
    CHECK ("provider" IN ('auto', 'deepseek-native', 'openrouter', 'cpa', 'opencode-go'));
