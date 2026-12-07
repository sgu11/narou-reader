import { sql, type SQLWrapper } from 'drizzle-orm';
import { jobRuns, translationSessions } from '@/lib/db/schema';
import { TRANSLATION_QUEUE_PRIORITY as priority } from '../domain/translation-queue';

export function episodeQueuePriority(episodeId: SQLWrapper, isCorrection: SQLWrapper) {
  return sql`case when ${isCorrection} then ${priority.correction}::int
    when exists (
      select 1 from (select ${episodeId} as id) ep
      where ep.id is not null and not exists (
        select 1 from translations existing
        where existing.episode_id = ep.id and existing.target_language = 'ko'
          and existing.status = 'available'
      )
    ) then ${priority.new}::int else ${priority.retranslation}::int end`;
}

export function sessionQueuePriority(
  plan: SQLWrapper,
  skipped: SQLWrapper,
  cursor: SQLWrapper,
  correction: SQLWrapper
) {
  return episodeQueuePriority(
    sql`(select (${plan})[i + 1]
      from generate_series(${cursor}, cardinality(${plan}) - 1) i
      where i <> all(${skipped}) order by i limit 1)`,
    correction
  );
}

export function isCorrectionJob(payload: SQLWrapper) {
  return sql`(${payload}->>'correction' = 'true' or ${payload}->>'residueRepair' is not null)`;
}

function readJobUuid(value: SQLWrapper) {
  return sql`case when pg_input_is_valid(${value}, 'uuid') then (${value})::uuid end`;
}

export const jobQueuePriority = sql`case ${jobRuns.jobType}
  when 'translation.episode' then ${episodeQueuePriority(
    readJobUuid(jobRuns.entityId),
    isCorrectionJob(jobRuns.payloadJson)
  )}
  when 'translation.bulk-translate-all' then ${priority.new}::int
  when 'translation.session-advance' then coalesce((select ${sessionQueuePriority(
    translationSessions.episodePlan,
    translationSessions.skippedIndexes,
    translationSessions.expectedNextIndex,
    translationSessions.isCorrection
  )} from ${translationSessions}
    where ${translationSessions.id} = ${readJobUuid(sql`${jobRuns.payloadJson}->>'sessionId'`)}), ${priority.retranslation}::int)
  when 'translation.session-summary' then coalesce((select ${sessionQueuePriority(
    translationSessions.episodePlan,
    translationSessions.skippedIndexes,
    sql`${translationSessions.expectedNextIndex} + 1`,
    translationSessions.isCorrection
  )} from ${translationSessions}
    where ${translationSessions.id} = ${readJobUuid(sql`${jobRuns.payloadJson}->>'sessionId'`)}), ${priority.retranslation}::int)
  else ${priority.retranslation}::int end`;
