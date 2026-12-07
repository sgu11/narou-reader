import { and, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes } from '@/lib/db/schema/episodes';
import { novels } from '@/lib/db/schema/novels';
import { translations } from '@/lib/db/schema/translations';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import type { QualityWarning } from './quality-validation';

import {
  hasMatchingWarning,
  selectedKoreanEditionId,
  warningArray,
  type Severity,
} from './quality-warning-sql';

export type { Severity } from './quality-warning-sql';

export interface WarningSummaryRow {
  code: string;
  severity: Severity;
  count: number;
  lastSeenAt: string | null;
}

export interface WarningSummary {
  total: number;
  bySeverity: { info: number; warning: number; error: number };
  byCode: WarningSummaryRow[];
}

export interface WarningListItem {
  translationId: string;
  episodeId: string;
  episodeNumber: number;
  episodeTitleJa: string;
  episodeTitleKo: string | null;
  novelId: string;
  novelTitleJa: string;
  modelName: string;
  completedAt: string | null;
  warnings: QualityWarning[];
}

export interface ListWarningsOptions {
  novelId?: string;
  code?: string;
  severity?: Severity;
  since?: Date;
  includeNonCanonical?: boolean;
  limit: number;
  offset: number;
}

function parseWarnings(raw: unknown): QualityWarning[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (w): w is QualityWarning =>
      w !== null &&
      typeof w === 'object' &&
      typeof (w as QualityWarning).code === 'string' &&
      typeof (w as QualityWarning).severity === 'string'
  );
}

export async function getWarningSummary(opts: {
  novelId?: string;
  since?: Date;
  includeNonCanonical?: boolean;
}): Promise<WarningSummary> {
  const db = getDb();

  const conditions = [
    sql`t.quality_warnings IS NOT NULL`,
    sql`jsonb_typeof(t.quality_warnings) = 'array'`,
  ];
  if (!opts.includeNonCanonical) {
    if (opts.novelId)
      conditions.push(sql`e.orphaned_at IS NULL AND t.id = ${selectedKoreanEditionId(sql`e.id`)}`);
    else conditions.push(sql`t.is_canonical = true AND t.status = 'available'`);
  }
  if (opts.since) conditions.push(sql`t.completed_at >= ${opts.since}`);
  if (opts.novelId) conditions.push(sql`e.novel_id = ${opts.novelId}`);

  interface SummaryRow {
    [key: string]: unknown;
    code: string | null;
    severity: string | null;
    count: number;
    last_seen_at: string | Date | null;
  }

  const rows = await db.execute<SummaryRow>(sql`
    SELECT
      w->>'code' AS code,
      w->>'severity' AS severity,
      count(*)::int AS count,
      max(t.completed_at) AS last_seen_at
    FROM translations t
    JOIN episodes e ON e.id = t.episode_id
    CROSS JOIN LATERAL jsonb_array_elements(${warningArray(sql`t.quality_warnings`)}) AS w
    WHERE ${sql.join(conditions, sql` AND `)}
    GROUP BY w->>'code', w->>'severity'
    ORDER BY count(*) DESC
  `);

  const byCodeMap = new Map<
    string,
    { severity: Severity; count: number; lastSeenAt: string | null }
  >();
  const bySeverity = { info: 0, warning: 0, error: 0 };
  let total = 0;

  for (const row of rows) {
    const code = row.code ?? 'UNKNOWN';
    const severity: Severity =
      row.severity === 'info' || row.severity === 'warning' || row.severity === 'error'
        ? row.severity
        : 'warning';
    const count = Number(row.count ?? 0);
    const lastSeenAt = row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null;

    total += count;
    bySeverity[severity] += count;

    const existing = byCodeMap.get(code);
    if (existing) {
      existing.count += count;
      if (severity === 'error' || existing.severity === 'info') existing.severity = severity;
      if (lastSeenAt && (!existing.lastSeenAt || lastSeenAt > existing.lastSeenAt)) {
        existing.lastSeenAt = lastSeenAt;
      }
    } else {
      byCodeMap.set(code, { severity, count, lastSeenAt });
    }
  }

  const byCode: WarningSummaryRow[] = Array.from(byCodeMap.entries())
    .map(([code, v]) => ({
      code,
      severity: v.severity,
      count: v.count,
      lastSeenAt: v.lastSeenAt,
    }))
    .sort((a, b) => b.count - a.count);

  return { total, bySeverity, byCode };
}

export async function listWarnings(
  opts: ListWarningsOptions
): Promise<{ items: WarningListItem[]; nextOffset: number | null }> {
  const db = getDb();

  const filters = [isNotNull(translations.qualityWarnings)];
  if (!opts.includeNonCanonical) {
    if (opts.novelId)
      filters.push(
        isNull(episodes.orphanedAt),
        eq(translations.id, selectedKoreanEditionId(episodes.id))
      );
    else filters.push(eq(translations.isCanonical, true), eq(translations.status, 'available'));
  }
  if (opts.since) filters.push(gte(translations.completedAt, opts.since));
  if (opts.novelId) filters.push(eq(episodes.novelId, opts.novelId));
  filters.push(hasMatchingWarning(translations.qualityWarnings, opts));

  const rows = await db
    .select({
      translationId: translations.id,
      episodeId: translations.episodeId,
      episodeNumber: episodes.episodeNumber,
      episodeTitleJa: episodes.titleJa,
      novelId: episodes.novelId,
      novelTitleJa: novels.titleJa,
      modelName: translations.modelName,
      completedAt: translations.completedAt,
      qualityWarnings: translations.qualityWarnings,
    })
    .from(translations)
    .innerJoin(episodes, eq(translations.episodeId, episodes.id))
    .innerJoin(novels, eq(episodes.novelId, novels.id))
    .where(and(...filters))
    .orderBy(desc(translations.completedAt), desc(translations.id))
    .limit(opts.limit + 1)
    .offset(opts.offset);

  const hasMore = rows.length > opts.limit;
  const pageRows = hasMore ? rows.slice(0, opts.limit) : rows;

  const titleSources = pageRows
    .map((row) => row.episodeTitleJa)
    .filter((title): title is string => Boolean(title?.trim()));
  const titleCache =
    titleSources.length > 0
      ? await lookupCachedTranslations(
          titleSources,
          opts.novelId ? { novelId: opts.novelId } : undefined
        )
      : new Map<string, string>();

  const items: WarningListItem[] = [];
  for (const row of pageRows) {
    let warnings = parseWarnings(row.qualityWarnings);
    if (opts.code) warnings = warnings.filter((w) => w.code === opts.code);
    if (opts.severity) warnings = warnings.filter((w) => w.severity === opts.severity);
    if (warnings.length === 0) continue;
    const titleJa = row.episodeTitleJa ?? '';
    items.push({
      translationId: row.translationId,
      episodeId: row.episodeId,
      episodeNumber: row.episodeNumber,
      episodeTitleJa: titleJa,
      episodeTitleKo: titleJa ? (titleCache.get(titleJa) ?? null) : null,
      novelId: row.novelId,
      novelTitleJa: row.novelTitleJa ?? '',
      modelName: row.modelName,
      completedAt: row.completedAt?.toISOString() ?? null,
      warnings,
    });
  }

  return {
    items,
    nextOffset: hasMore ? opts.offset + opts.limit : null,
  };
}

export async function getEpisodeIdsWithErrors(novelId: string): Promise<string[]> {
  const db = getDb();
  const rows = await db
    .select({
      episodeId: translations.episodeId,
      qualityWarnings: translations.qualityWarnings,
    })
    .from(translations)
    .innerJoin(episodes, eq(translations.episodeId, episodes.id))
    .where(
      and(
        eq(episodes.novelId, novelId),
        eq(translations.isCanonical, true),
        eq(translations.status, 'available'),
        isNotNull(translations.qualityWarnings)
      )
    );

  const episodeIds = new Set<string>();
  for (const row of rows) {
    const warnings = parseWarnings(row.qualityWarnings);
    if (warnings.some((w) => w.severity === 'error')) {
      episodeIds.add(row.episodeId);
    }
  }
  return [...episodeIds];
}
