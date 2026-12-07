-- V5.12 P2: free-text update cadence for the reader footer.
--
-- Sources don't reliably surface update frequency (syosetu's
-- general_lastup is a timestamp, not a schedule), so this is a
-- user-curated free-text field rendered verbatim in the reader
-- footer between prev/next. Null collapses the cadence line.
ALTER TABLE "novels" ADD COLUMN IF NOT EXISTS "update_schedule_text" text;
