-- Keep database-created translation settings aligned with the CPA Muse
-- application default. Existing user selections remain unchanged.
ALTER TABLE "translation_settings"
  ALTER COLUMN "model_name" SET DEFAULT 'muse-spark-1.3-contributor';
