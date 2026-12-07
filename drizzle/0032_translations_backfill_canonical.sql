-- Backfill: mark the latest available translation per (episode, language)
-- as canonical so superseded retranslation rows can be pruned.
UPDATE translations t
SET is_canonical = true
FROM (
  SELECT DISTINCT ON (episode_id, target_language) id
  FROM translations
  WHERE status = 'available'
  ORDER BY episode_id, target_language, created_at DESC
) latest
WHERE t.id = latest.id AND t.is_canonical = false;
