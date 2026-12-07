-- Keep the ORM contract consistent with the existing ON DELETE SET NULL
-- foreign key. PostgreSQL cannot set a NOT NULL column to NULL when an
-- episode is removed, so deletion otherwise fails for any reader progress
-- row that points at that episode.
ALTER TABLE "reading_progress"
  ALTER COLUMN "current_episode_id" DROP NOT NULL;
