ALTER TABLE translations
ADD COLUMN IF NOT EXISTS "context_pack_used" text;
