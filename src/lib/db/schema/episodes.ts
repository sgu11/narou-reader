import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { fetchStatusEnum } from "./enums";
import { novels } from "./novels";

export const episodes = pgTable(
  "episodes",
  {
    id: uuid().primaryKey().defaultRandom(),
    novelId: uuid("novel_id")
      .notNull()
      .references(() => novels.id, { onDelete: "cascade" }),
    sourceEpisodeId: text("source_episode_id").notNull(),
    episodeNumber: integer("episode_number").notNull(),
    titleJa: text("title_ja"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    updatedAtSource: timestamp("updated_at_source", { withTimezone: true }),
    sourceUrl: text("source_url").notNull(),
    rawHtmlChecksum: text("raw_html_checksum"),
    rawTextJa: text("raw_text_ja"),
    normalizedTextJa: text("normalized_text_ja"),
    bodyParagraphCount: integer("body_paragraph_count")
      .generatedAlwaysAs(sql`count_episode_body_paragraphs("normalized_text_ja")`)
      .notNull(),
    prefaceJa: text("preface_ja"),
    afterwordJa: text("afterword_ja"),
    fetchStatus: fetchStatusEnum("fetch_status").notNull().default("pending"),
    fetchLeaseToken: uuid("fetch_lease_token"),
    fetchLeaseExpiresAt: timestamp("fetch_lease_expires_at", { withTimezone: true }),
    lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }),
    orphanedAt: timestamp("orphaned_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("episodes_novel_number_idx").on(
      table.novelId,
      table.episodeNumber,
    ),
    index("episodes_novel_fetch_number_idx").on(
      table.novelId,
      table.fetchStatus,
      table.episodeNumber,
    ),
    index("episodes_fetch_lease_expiry_idx")
      .on(table.novelId, table.fetchLeaseExpiresAt)
      .where(sql`${table.fetchLeaseToken} IS NOT NULL`),
    uniqueIndex("episodes_novel_source_idx").on(
      table.novelId,
      table.sourceEpisodeId,
    ),
  ],
);
