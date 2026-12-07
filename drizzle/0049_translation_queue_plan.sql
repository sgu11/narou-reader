ALTER TABLE translation_sessions
  ADD COLUMN episode_plan uuid[],
  ADD COLUMN skipped_indexes integer[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
-- Existing active (including paused) sessions retain their original order and cursor.
-- Successive deliveries all carry the same ordered plan.
UPDATE translation_sessions s
SET episode_plan = (
  SELECT ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(j.payload_json->'episodeIds'))
  FROM job_runs j
  WHERE j.entity_type = 'novel' AND j.entity_id = s.novel_id::text
    AND j.job_type IN ('translation.session-advance', 'translation.session-summary')
    AND j.payload_json->>'sessionId' = s.id::text
    AND jsonb_typeof(j.payload_json->'episodeIds') = 'array'
  ORDER BY j.created_at DESC
  LIMIT 1
)
WHERE s.status IN ('active', 'paused_budget');
