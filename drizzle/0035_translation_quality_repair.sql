ALTER TABLE translations
ADD COLUMN IF NOT EXISTS "quality_repair" jsonb;
