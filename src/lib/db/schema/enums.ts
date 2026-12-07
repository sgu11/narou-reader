import { pgEnum } from "drizzle-orm/pg-core";

export const sourceSiteEnum = pgEnum("source_site", [
  "syosetu",
  "nocturne",
  "kakuyomu",
  "alphapolis",
]);

export const fetchStatusEnum = pgEnum("fetch_status", [
  "pending",
  "fetching",
  "fetched",
  "failed",
]);

export const translationStatusEnum = pgEnum("translation_status", [
  "queued",
  "processing",
  "available",
  "failed",
]);

export const uiLocaleEnum = pgEnum("ui_locale", ["en", "ko"]);

export const contentLanguageEnum = pgEnum("content_language", ["ja", "ko"]);

export const themeEnum = pgEnum("theme", ["light", "dark", "system"]);

export const jobStatusEnum = pgEnum("job_status", [
  "queued",
  "running",
  "completed",
  "failed",
]);

export const sessionStatusEnum = pgEnum("session_status", [
  "active",
  "completed",
  "cancelled",
  "paused_budget",
]);

export const glossaryEntryStatusEnum = pgEnum("glossary_entry_status", [
  "confirmed",
  "suggested",
  "rejected",
]);

export const glossaryEntryCategoryEnum = pgEnum("glossary_entry_category", [
  "character",
  "place",
  "term",
  "skill",
  "honorific",
]);
