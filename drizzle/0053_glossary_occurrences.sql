ALTER TABLE translations ADD COLUMN glossary_occurrences jsonb;
--> statement-breakpoint
ALTER TABLE novel_glossary_entries ADD COLUMN place_base_id uuid
  REFERENCES novel_glossary_entries(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX novel_glossary_entries_place_base_idx ON novel_glossary_entries(place_base_id);
