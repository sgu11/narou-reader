import { activeTranslationWork } from './active-translation-sql';
import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import {
  BACKGROUND_QUEUE_JOB_TYPES,
  TRANSLATION_QUEUE_PRIORITY,
  type TranslationQueue,
  type TranslationQueueChildren,
} from '../domain/translation-queue';
import {
  episodeQueuePriority,
  isCorrectionJob,
  sessionQueuePriority,
} from './translation-queue-priority';

export const sessionDelivery = sql`select case when bool_or(j.status='running' and j.lease_expires_at>now())
    then 'running' else 'queued' end as state,
    bool_or(j.job_type='translation.session-summary') as awaiting_summary
  from job_runs j where j.status in ('queued','running') and j.entity_type='novel'
    and j.entity_id=s.novel_id::text and j.job_type in ('translation.session-advance','translation.session-summary')
    and j.payload_json->>'sessionId'=s.id::text
    and j.payload_json->>'currentIndex'=s.expected_next_index::text having count(*)>0`;

export const failedSessionEpisodes = sql`(cardinality(s.source_failed_indexes) + (
  select count(*)::int
  from (
    select distinct on (t.episode_id) t.episode_id, t.status
    from translations t
    where t.session_id=s.id and t.episode_id=any(s.episode_plan[1:s.expected_next_index])
    order by t.episode_id, t.created_at desc, t.id desc
  ) last_attempt
  where status='failed' and episode_id <> all(array(
    select s.episode_plan[i+1] from unnest(s.skipped_indexes) i where i < s.expected_next_index
  ))
))`;

const activeRequests = sql`
  select 'session' as kind, s.id, s.novel_id, s.model_name, s.created_at,
    case when s.lease_expires_at > now() then 'running'
      when sd.state is null then 'stalled' else sd.state end as state,
    current_ep.episode_number,
    greatest(0, s.expected_next_index - (
      select count(*)::int from unnest(s.skipped_indexes) i where i < s.expected_next_index
    )) as done,
    cardinality(s.skipped_indexes) as skipped,
    coalesce(cardinality(s.episode_plan), s.expected_next_index) as total,
    ${sessionQueuePriority(
      sql`s.episode_plan`,
      sql`s.skipped_indexes`,
      sql`s.expected_next_index + case when sd.awaiting_summary then 1 else 0 end`,
      sql`s.is_correction`
    )} as priority
  from translation_sessions s
  left join episodes current_ep on current_ep.id = s.episode_plan[s.expected_next_index + 1]
  left join lateral (${sessionDelivery}) sd on true
  where s.status = 'active'
  union all
  select 'episode', t.id, e.novel_id, t.model_name, t.created_at,
    case when t.status='processing' and t.processing_lease_expires_at>now() then 'running'
      when ed.state is null then 'stalled' else ed.state end, e.episode_number, 0, 0, 1,
    ${episodeQueuePriority(sql`e.id`, sql`ed.is_correction`)}
  from translations t join episodes e on e.id = t.episode_id
  left join lateral (select case when bool_or(j.status='running' and j.lease_expires_at>now()) then 'running'
      else 'queued' end as state,
      bool_or(${isCorrectionJob(sql`j.payload_json`)}) as is_correction from job_runs j
      where j.status in ('queued','running') and j.job_type='translation.episode'
        and j.entity_type='episode' and j.entity_id=t.episode_id::text
        and j.payload_json->>'translationId'=t.id::text having count(*)>0) ed on true
  where t.session_id is null and t.target_language = 'ko' and ${activeTranslationWork}
  union all
  select 'batch', j.id, n.id, null, j.created_at, case when j.status='running' and j.lease_expires_at>now() then 'running' else 'queued' end, null,
    coalesce((j.result_json->>'processed')::int,0), 0,
    jsonb_array_length(coalesce(j.payload_json->'episodeIds','[]'::jsonb)), ${TRANSLATION_QUEUE_PRIORITY.new}::int
  from job_runs j join novels n on n.id::text = j.entity_id
  where j.entity_type = 'novel' and j.job_type = 'translation.bulk-translate-all'
    and j.status in ('queued','running')
`;

const activeBackgroundJobs = sql`
  select j.id, j.job_type as "jobType", n.id as "novelId",
    n.title_ja as "novelTitleJa", n.title_ko as "novelTitleKo", j.status, j.created_at as "createdAt",
    case when jsonb_typeof(j.result_json->'stage')='string' then j.result_json->>'stage' end as stage,
    case when jsonb_typeof(j.result_json->'processed')='number' then j.result_json->'processed'
      when j.job_type='translation.glossary-repair' then '0'::jsonb end as processed,
    case when jsonb_typeof(j.result_json->'total')='number' then j.result_json->'total'
      when j.job_type='translation.glossary-repair' and jsonb_typeof(j.payload_json->'episodes')='array'
        then to_jsonb(jsonb_array_length(j.payload_json->'episodes')) end as total
  from job_runs j
  left join episodes e on j.entity_type='episode' and e.id::text=j.entity_id
  join novels n on n.id::text = case when j.entity_type='novel' then j.entity_id else e.novel_id::text end
  where j.status in ('queued','running')
    and j.job_type in (${sql.join(
      BACKGROUND_QUEUE_JOB_TYPES.map((type) => sql`${type}`),
      sql`, `
    )})
`;

export async function getTranslationQueue(
  limit: number,
  offset: number
): Promise<TranslationQueue> {
  const [row] = await getDb().execute<TranslationQueue & Record<string, unknown>>(sql`
    with requests as materialized (${activeRequests}),
    page as (
      select r.kind, r.id, r.novel_id as "novelId", n.title_ja as "novelTitleJa",
        n.title_ko as "novelTitleKo", r.episode_number as "episodeNumber", r.model_name as "modelName",
        r.state as status, r.priority,
        case when r.kind='session' then ${failedSessionEpisodes} else 0 end as "failedEpisodes",
        r.done as "completedEpisodes", r.skipped as "skippedEpisodes", r.total as "totalEpisodes",
        greatest(0,r.total-r.done-r.skipped) as "remainingEpisodes", r.created_at as "createdAt"
      from requests r join novels n on n.id=r.novel_id
      left join translation_sessions s on r.kind='session' and s.id=r.id
      order by (r.state='running') desc, (r.state='stalled'), r.priority, r.created_at, r.id
      limit ${limit} offset ${offset}
    )
    select count(*)::int as total, count(*) filter (where state='queued')::int as queued,
      count(*) filter (where state='running')::int as running,
      count(*) filter (where state='stalled')::int as stalled,
      coalesce(sum(greatest(0,total-done-skipped)),0)::int as "remainingEpisodes",
      (select coalesce(jsonb_agg(to_jsonb(page) order by (status='running') desc,
        (status='stalled'),priority,"createdAt",id),'[]') from page) as items,
      (select coalesce(jsonb_agg(to_jsonb(background) order by (status='running') desc,"createdAt",id),'[]')
        from (${activeBackgroundJobs}) background) as "backgroundJobs"
    from requests
  `);
  return row;
}

export async function getTranslationQueueChildren(
  id: string,
  limit: number,
  offset: number | null
): Promise<TranslationQueueChildren | null> {
  const [row] = await getDb().execute<TranslationQueueChildren & Record<string, unknown>>(sql`
    with session as (
      select s.*, sd.state as delivery,
        least(coalesce(${offset}::int, s.expected_next_index),coalesce(cardinality(s.episode_plan),0)) as page_offset
      from translation_sessions s
      left join lateral (${sessionDelivery}) sd on true
      where s.id=${id} and s.status='active'
    )
    select coalesce(cardinality(s.episode_plan),0) as total, s.page_offset as offset,
      (select coalesce(jsonb_agg(to_jsonb(ch) order by ch.index),'[]') from (
        select s.episode_plan[i+1] as "episodeId", e.episode_number as "episodeNumber",
          e.title_ja as "titleJa", coalesce(scoped_title.title_ko, title.title_ko) as "titleKo", i as index,
          case when i=any(s.skipped_indexes) then 'skipped'
            when i<s.expected_next_index then 'finished'
            when i=s.expected_next_index and s.lease_expires_at > now() then 'running'
            when i=s.expected_next_index then coalesce(s.delivery,'stalled')
            else 'queued' end as status,
          case when i<s.expected_next_index and not (i=any(s.skipped_indexes)) and attempt.status in ('available','failed')
            then attempt.status when i=any(s.source_failed_indexes) then 'failed' end as outcome,
          not (i=any(s.skipped_indexes)) and (
            i>s.expected_next_index or
            (i=s.expected_next_index and (s.lease_expires_at > now()) is not true and attempt.status is null)
          ) as cancellable
        from generate_series(s.page_offset,least(cardinality(s.episode_plan),s.page_offset+${limit})-1) as i
        left join episodes e on e.id = s.episode_plan[i+1] and e.novel_id=s.novel_id
        left join title_translation_cache title on title.title_ja=e.title_ja
        left join title_translation_cache scoped_title on scoped_title.title_ja=('novel:' || s.novel_id::text || '::' || e.title_ja)
        left join lateral (select t.status from translations t
          where i<=s.expected_next_index and t.session_id=s.id and t.episode_id=e.id
          order by t.created_at desc, t.id desc limit 1) attempt on true
      ) ch) as items
    from session s
  `);
  return row ?? null;
}

export interface ActiveNovelSessionSummary {
  id: string;
  modelName: string;
  status: 'queued' | 'running' | 'stalled';
  completedEpisodes: number;
  failedEpisodes: number;
  skippedEpisodes: number;
  remainingEpisodes: number;
  totalEpisodes: number;
}

export async function getActiveNovelSessionSummary(
  novelId: string
): Promise<ActiveNovelSessionSummary | null> {
  const [row] = await getDb().execute<ActiveNovelSessionSummary & Record<string, unknown>>(sql`
    select
      s.id,
      s.model_name as "modelName",
      case when s.lease_expires_at > now() then 'running'
        when sd.state is null then 'stalled' else sd.state end as status,
      greatest(0, s.expected_next_index - (
        select count(*)::int from unnest(s.skipped_indexes) i where i < s.expected_next_index
      )) as "completedEpisodes",
      ${failedSessionEpisodes} as "failedEpisodes",
      cardinality(s.skipped_indexes)::int as "skippedEpisodes",
      greatest(0, coalesce(cardinality(s.episode_plan), s.expected_next_index) - greatest(0, s.expected_next_index - (
        select count(*)::int from unnest(s.skipped_indexes) i where i < s.expected_next_index
      )) - cardinality(s.skipped_indexes))::int as "remainingEpisodes",
      coalesce(cardinality(s.episode_plan), s.expected_next_index)::int as "totalEpisodes"
    from translation_sessions s
    left join lateral (${sessionDelivery}) sd on true
    where s.novel_id = ${novelId} and s.status = 'active'
    order by s.created_at desc
    limit 1
  `);
  return row ?? null;
}
