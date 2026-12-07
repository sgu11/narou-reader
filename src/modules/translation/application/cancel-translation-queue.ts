import { activeTranslationWork } from './active-translation-sql';
import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import { lockNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import type { TranslationQueueTarget } from '../domain/translation-queue';

export type QueueCancellation = { all: true } | { items: TranslationQueueTarget[] };

export async function cancelTranslationQueue(
  input: QueueCancellation
): Promise<{ cancelled: number }> {
  const all = 'all' in input;
  const targets = sql`select * from jsonb_to_recordset(${JSON.stringify(all ? [] : input.items)}::jsonb)
    as t(kind text,id uuid,"episodeId" uuid)`;
  const changed = await getDb().transaction(async (db) => {
    const books = await db.execute<{ id: string }>(sql`
      with selected as (${targets})
      select novel_id as id from (
        select s.novel_id from translation_sessions s where s.status='active' and
          (${all} or s.id in (select id from selected where kind in ('session','session-episode')))
        union
        select e.novel_id from translations t join episodes e on e.id=t.episode_id
          where t.session_id is null and t.target_language='ko' and ${activeTranslationWork}
          and (${all} or t.id in (select id from selected where kind='episode'))
        union
        select n.id from job_runs j join novels n on j.entity_id=n.id::text
          where j.entity_type='novel' and j.job_type='translation.bulk-translate-all'
          and j.status in ('queued','running') and (${all} or j.id in (select id from selected where kind='batch'))
      ) active order by novel_id
    `);
    const novelIds = books.map((row) => row.id);
    if (!novelIds.length) return { cancelled: 0, novelIds };
    for (const id of novelIds) await lockNovelWork(db, id);
    const booked = sql`select value::uuid as id from jsonb_array_elements_text(${JSON.stringify(novelIds)}::jsonb)`;
    const [stopped] = await db.execute<{ count: number }>(sql`
      with selected as (${targets}), books as (${booked}),
      sessions as (
        update translation_sessions s set status='cancelled', lease_token=null, lease_expires_at=null, updated_at=now()
        where status='active' and s.novel_id in (select id from books)
          and (${all} or s.id in (select id from selected where kind='session'))
        returning id,episode_plan[expected_next_index+1] as current_episode
      ), editions as (
        update translations t set status='failed', error_code='CANCELLED', error_message='cancelled by user',
          processing_token=null, processing_lease_expires_at=null,completed_at=now(), updated_at=now()
        from episodes e where t.episode_id=e.id and t.target_language='ko'
          and e.novel_id in (select id from books) and (
            exists (select 1 from sessions s where s.id=t.session_id and (
              t.status in ('queued','processing') or (s.current_episode=t.episode_id
                and t.status='failed' and t.error_code in ('TRANSLATION_ERROR','STALE_RECOVERY'))
            )) or (t.session_id is null and ${activeTranslationWork} and
              (${all} or t.id in (select id from selected where kind='episode')))
          ) returning t.id,t.session_id
      ), jobs as (
        update job_runs j set status='failed', result_json='{"errorMessage":"cancelled by user"}',
          lease_token=null, lease_expires_at=null,completed_at=now(),updated_at=now()
        where j.status in ('queued','running') and (
          (j.job_type in ('translation.session-advance','translation.session-summary')
            and j.payload_json->>'sessionId' in (select id::text from sessions))
          or (j.job_type='translation.episode'
            and j.payload_json->>'translationId' in (select id::text from editions))
          or (j.job_type='translation.bulk-translate-all' and j.entity_type='novel'
            and j.entity_id in (select id::text from books)
            and (${all} or j.id in (select id from selected where kind='batch')))
        ) returning job_type
      )
      select ((select count(*) from sessions)+(select count(*) from editions where session_id is null)
        +(select count(*) from jobs where job_type='translation.bulk-translate-all'))::int as count
    `);
    let cancelled = stopped.count;
    if (!all && input.items.some((item) => item.kind === 'session-episode')) {
      const [skipped] = await db.execute<{ count: number }>(sql`
        with selected as (${targets}), locked as materialized (
          select * from translation_sessions s where s.status='active'
            and s.id in (select id from selected where kind='session-episode')
            and s.novel_id in (${booked})
          order by s.id for update
        ), additions as (
          select s.id, array_agg(distinct i) as indexes
          from locked s join selected choice on choice.kind='session-episode' and choice.id=s.id
          cross join lateral (select array_position(s.episode_plan,choice."episodeId")-1 as i) pos
          where not (i=any(s.skipped_indexes)) and (i>s.expected_next_index or
            (i=s.expected_next_index and (s.lease_expires_at>now()) is not true and not exists (
              select 1 from translations t where t.session_id=s.id and t.episode_id=choice."episodeId"
            )))
          group by s.id
        ), next_state as (
          select
            s.id,
            s.skipped_indexes || additions.indexes as next_skipped,
            cardinality(additions.indexes) as n,
            (
              (s.lease_expires_at > now()) is not true
              and not exists (
                select 1 from job_runs j
                where j.status in ('queued','running')
                  and j.entity_type = 'novel'
                  and j.entity_id = s.novel_id::text
                  and j.job_type in ('translation.session-advance','translation.session-summary')
                  and j.payload_json->>'sessionId' = s.id::text
                  and j.payload_json->>'currentIndex' = s.expected_next_index::text
              )
              and not exists (
                select 1
                from generate_series(s.expected_next_index, coalesce(cardinality(s.episode_plan), 0) - 1) as rem
                where not (rem = any(s.skipped_indexes || additions.indexes))
              )
            ) as should_close,
            greatest(0, s.expected_next_index - (
              select count(*)::int from unnest(s.skipped_indexes || additions.indexes) idx where idx < s.expected_next_index
            )) > 0 as has_done
          from locked s
          join additions on additions.id = s.id
        ), updated as (
          -- Compute status in one UPDATE so PostgreSQL applies the new
          -- skipped_indexes and stalled-session closure atomically.
          update translation_sessions s set
            skipped_indexes = ns.next_skipped,
            status = case
              when ns.should_close and ns.has_done then 'completed'::session_status
              when ns.should_close then 'cancelled'::session_status
              else s.status
            end,
            lease_token = case when ns.should_close then null else s.lease_token end,
            lease_expires_at = case when ns.should_close then null else s.lease_expires_at end,
            updated_at = now()
          from next_state ns where s.id = ns.id returning ns.n
        ) select coalesce(sum(n),0)::int as count from updated
      `);
      cancelled += skipped.count;
    }
    return { cancelled, novelIds };
  });
  if (changed.cancelled) {
    await Promise.allSettled(
      changed.novelIds.map((novelId) =>
        publishNovelEvent(novelId, {
          type: 'novel.episodes.changed',
          novelId,
          reason: 'translation.progress',
          at: new Date().toISOString(),
        })
      )
    );
  }
  return { cancelled: changed.cancelled };
}
