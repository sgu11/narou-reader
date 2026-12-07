import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sourceSiteEnum } from "./enums";

export const rankingRankSnapshots = pgTable(
  "ranking_rank_snapshots",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    sourceSite: sourceSiteEnum("source_site").notNull(),
    period: text("period").notNull(),
    sourceId: text("source_id").notNull(),
    /** 1-based rank within (source_site, period) at fetch time. */
    rank: integer("rank").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("ranking_snapshots_site_period_id_fetched_idx").on(
      table.sourceSite,
      table.period,
      table.sourceId,
      table.fetchedAt,
    ),
    index("ranking_snapshots_site_period_fetched_idx").on(
      table.sourceSite,
      table.period,
      table.fetchedAt,
    ),
  ],
);

export const MAX_SNAPSHOTS_PER_KEY = 7;
