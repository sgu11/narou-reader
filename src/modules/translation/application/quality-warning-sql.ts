import { sql, type SQLWrapper } from 'drizzle-orm';
import type { QualityWarning } from './quality-validation';

export type Severity = QualityWarning['severity'];

export function selectedKoreanEditionId(episodeId: SQLWrapper) {
  return sql<string>`(
    select edition.id from translations edition
    where edition.episode_id = ${episodeId}
      and edition.target_language = 'ko' and edition.status = 'available'
    order by edition.is_canonical desc, edition.created_at desc, edition.id desc
    limit 1
  )`;
}

export function warningArray(value: SQLWrapper) {
  return sql`case when jsonb_typeof(${value}) = 'array' then ${value} else '[]'::jsonb end`;
}

export function hasMatchingWarning(
  value: SQLWrapper,
  filter: { code?: string; severity?: Severity; actionable?: boolean }
) {
  const conditions = [
    sql`jsonb_typeof(warning->'code') = 'string'`,
    sql`jsonb_typeof(warning->'severity') = 'string'`,
  ];
  if (filter.code) conditions.push(sql`warning->>'code' = ${filter.code}`);
  if (filter.severity) conditions.push(sql`warning->>'severity' = ${filter.severity}`);
  if (filter.actionable) conditions.push(sql`warning->>'severity' in ('warning', 'error')`);
  return sql`exists (
    select 1 from jsonb_array_elements(${warningArray(value)}) as warning
    where ${sql.join(conditions, sql` and `)}
  )`;
}
