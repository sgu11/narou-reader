import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { jobStatusEnum } from "./enums";

export const jobRuns = pgTable(
  "job_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    jobType: text("job_type").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    status: jobStatusEnum().notNull().default("queued"),
    attemptCount: integer("attempt_count").notNull().default(0),
    payloadJson: jsonb("payload_json"),
    resultJson: jsonb("result_json"),
    dedupeKey: text("dedupe_key"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("job_runs_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
    index("job_runs_entity_created_idx").on(
      table.entityType,
      table.entityId,
      table.createdAt,
    ),
    index("job_runs_status_updated_idx").on(
      table.status,
      table.updatedAt,
    ),
    index("job_runs_due_queue_idx")
      .on(table.status, table.scheduledAt, table.createdAt)
      .where(sql`${table.status} = 'queued'`),
    index("job_runs_lease_expiry_idx")
      .on(table.status, table.leaseExpiresAt)
      .where(sql`${table.status} = 'running'`),
    uniqueIndex("job_runs_active_dedupe_key_idx")
      .on(table.dedupeKey)
      .where(sql`${table.dedupeKey} is not null and ${table.status} in ('queued', 'running')`),
  ],
);
