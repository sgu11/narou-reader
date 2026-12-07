ALTER TABLE "episodes"
  ADD COLUMN IF NOT EXISTS "fetch_lease_token" uuid;
--> statement-breakpoint
ALTER TABLE "episodes"
  ADD COLUMN IF NOT EXISTS "fetch_lease_expires_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "episodes_fetch_lease_expiry_idx"
  ON "episodes" ("novel_id", "fetch_lease_expires_at")
  WHERE "fetch_lease_token" IS NOT NULL;
