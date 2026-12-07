-- Durable queue scheduling and fencing leases. Redis remains a delivery hint;
-- PostgreSQL is the source of truth for job ownership and not-before timing.
ALTER TABLE "job_runs"
  ADD COLUMN IF NOT EXISTS "dedupe_key" text,
  ADD COLUMN IF NOT EXISTS "scheduled_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "lease_token" uuid,
  ADD COLUMN IF NOT EXISTS "lease_expires_at" timestamp with time zone;

--> statement-breakpoint
-- A pre-lease worker cannot be fenced safely after a rolling deployment. Do
-- not auto-run it beside a new worker: preserve the diagnostic and require an
-- explicit retry once the old process has drained.
UPDATE "job_runs"
SET status = 'failed',
    result_json = COALESCE(result_json, '{}'::jsonb) || jsonb_build_object(
      'errorMessage', 'Pre-lease running job requires manual retry after rolling deploy',
      'recovery', 'manual-retry-required'
    ),
    completed_at = now(),
    lease_token = NULL,
    lease_expires_at = NULL,
    updated_at = now()
WHERE status = 'running'
  AND lease_token IS NULL;

--> statement-breakpoint
ALTER TABLE "translations"
  ADD COLUMN IF NOT EXISTS "processing_token" uuid,
  ADD COLUMN IF NOT EXISTS "processing_lease_expires_at" timestamp with time zone;

--> statement-breakpoint
ALTER TABLE "translation_sessions"
  ADD COLUMN IF NOT EXISTS "lease_token" uuid,
  ADD COLUMN IF NOT EXISTS "lease_expires_at" timestamp with time zone;

--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_runs_due_queue_idx"
  ON "job_runs" ("status", "scheduled_at", "created_at")
  WHERE "status" = 'queued';

--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_runs_lease_expiry_idx"
  ON "job_runs" ("status", "lease_expires_at")
  WHERE "status" = 'running';

--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "translations_processing_lease_idx"
  ON "translations" ("status", "processing_lease_expires_at")
  WHERE "status" = 'processing';

--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "translation_sessions_lease_expiry_idx"
  ON "translation_sessions" ("status", "lease_expires_at");

--> statement-breakpoint
-- Canonical is meaningful only for available text. Older versions could leave
-- failed rows canonical and could promote two concurrent successful rows.
UPDATE translations
SET is_canonical = false,
    updated_at = now()
WHERE is_canonical = true
  AND status <> 'available';

--> statement-breakpoint
-- Keep the most recently completed available text before enforcing the
-- canonical invariant.
WITH ranked AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY episode_id, target_language
      ORDER BY
        completed_at DESC NULLS LAST,
        created_at DESC,
        id DESC
    ) AS position
  FROM translations
  WHERE is_canonical = true
    AND status = 'available'
)
UPDATE translations AS translation
SET is_canonical = false,
    updated_at = now()
FROM ranked
WHERE translation.id = ranked.id
  AND ranked.position > 1;

--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "translations_canonical_per_episode_language_idx"
  ON "translations" ("episode_id", "target_language")
  WHERE "is_canonical";

--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "job_runs_active_dedupe_key_idx"
  ON "job_runs" ("dedupe_key")
  WHERE "dedupe_key" IS NOT NULL
    AND "status" IN ('queued', 'running');
