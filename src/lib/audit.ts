import { logger } from "@/lib/logger";

export type AuditEvent =
  | "auth.sign_in"
  | "auth.sign_out"
  | "auth.sign_up"
  | "profile.create"
  | "profile.switch"
  | "profile.delete"
  | "novel.ingest"
  | "novel.delete"
  | "translation.request"
  | "translation.discard"
  | "glossary.import"
  | "glossary.entry.create"
  | "glossary.entry.update"
  | "glossary.entry.delete"
  | "library.subscribe"
  | "library.unsubscribe"
  | "admin.access"
  | "admin.jobs.retry";

export type AuditContext = {
  userId?: string;
  ip?: string;
  userAgent?: string;
};

export function auditLog(
  event: AuditEvent,
  context: AuditContext = {},
  details?: Record<string, unknown>,
) {
  const entry = {
    timestamp: new Date().toISOString(),
    event,
    ...context,
    ...(details && { details }),
  };

  logger.info("audit", entry);
}
