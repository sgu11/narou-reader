import { sql } from 'drizzle-orm';

export const activeTranslationWork = sql`(
  t.status in ('queued','processing') or
  (t.status='failed' and t.error_code in ('TRANSLATION_ERROR','STALE_RECOVERY')
    and t.id::text in (
      select j.payload_json->>'translationId' from job_runs j
      where j.job_type='translation.episode' and j.status in ('queued','running')
    ))
)`;
