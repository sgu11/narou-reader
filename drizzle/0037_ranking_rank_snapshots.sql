-- V5.12 P2: per-fetch ranking snapshots for rank movement (▲ 2 / ▼ 1 / ─).
--
-- Each successful ranking fan-out appends one row per (source_site, period,
-- source_id) seen. The reader/writer lives in
-- src/modules/catalog/application/ranking-snapshots.ts; the writer prunes
-- to the most recent MAX_SNAPSHOTS_PER_KEY (=7) rows per key after each
-- insert so the table stays bounded.
--
-- Both indexes use plain (non-concurrent) creation: this is a brand-new
-- table with zero rows, so there is no production traffic to block.
CREATE TABLE "ranking_rank_snapshots" (
  "id" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "source_site" "source_site" NOT NULL,
  "period" text NOT NULL,
  "source_id" text NOT NULL,
  "rank" integer NOT NULL,
  "fetched_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "ranking_snapshots_site_period_id_fetched_idx"
  ON "ranking_rank_snapshots" ("source_site", "period", "source_id", "fetched_at");

CREATE INDEX "ranking_snapshots_site_period_fetched_idx"
  ON "ranking_rank_snapshots" ("source_site", "period", "fetched_at");
