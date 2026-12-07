import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { discoverEpisodes } from '@/modules/catalog/application/ingest-episodes';
import { activeTranslationWork } from './active-translation-sql';
import { listReadingWindow, needsReadingPreparation } from './reading-window';
import { getPlannedEpisodeIds } from './planned-episodes';
import { recoverStalledSession } from './recover-stalled-session';
import {
  ActiveTranslationSessionError,
  createTranslationSession,
  NoUntranslatedEpisodesError,
} from './translation-sessions';
import { failedSessionEpisodes, sessionDelivery } from './translation-queue';
import type {
  ReadingNextEpisode,
  ReadingPreparation,
  ReadingPreparationPreview,
  ReadingWindow,
} from '../domain/reading-preparation';

async function readPreparationStatus(novelId: string, after: number) {
  return getDb().execute<{
    completedNovel: boolean;
    next: ReadingNextEpisode | null;
    remaining: number;
  }>(sql`
    select coalesce(n.is_completed,false) as "completedNovel",
      (select count(*)::int from episodes pending
        where pending.novel_id=n.id and pending.episode_number>${after} and pending.orphaned_at is null
          and ${needsReadingPreparation(sql`pending.id`, sql`pending.fetch_status`)}
      ) as remaining,
      case when e.id is not null then jsonb_build_object(
        'id', e.id, 'number', e.episode_number, 'hasSource', e.fetch_status='fetched', 'sessionId',s.id,
        'state', case
          when e.fetch_status='fetched' and ts.ready then 'ready'
          when e.fetch_status='fetching' then 'collecting'
          when ts.processing then 'translating'
          when s.id is not null and (s.lease_expires_at>now() or sd.state is not null) then 'queued'
          when s.id is not null then 'failed'
          when ts.pending then 'queued'
          when e.fetch_status='failed' or ts.failed then 'failed'
          else 'idle' end
      ) end as next
    from novels n
    left join lateral (
      select id, episode_number, fetch_status from episodes
      where novel_id=n.id and episode_number>${after} and orphaned_at is null
      order by episode_number,id limit 1
    ) e on true
    left join translation_sessions s on s.novel_id=n.id and s.status='active'
      and e.id=any(s.episode_plan[s.expected_next_index+1:])
      and array_position(s.episode_plan,e.id)-1 <> all(s.skipped_indexes)
    left join lateral (${sessionDelivery}) sd on true
    left join lateral (
      select bool_or(t.status='available') as ready,
        bool_or(t.status='processing' and t.processing_lease_expires_at>now()) as processing,
        bool_or(${activeTranslationWork}) as pending,
        bool_or(t.status='failed' and t.error_code is distinct from 'CANCELLED') as failed
      from translations t where t.episode_id=e.id and t.target_language='ko'
    ) ts on true
    where n.id=${novelId}
  `);
}

export async function getReadingPreparation(
  novelId: string,
  after: number
): Promise<ReadingPreparation | null> {
  const [nextRows, summaries] = await Promise.all([
    readPreparationStatus(novelId, after),
    getDb().execute<Pick<ReadingPreparation, 'run' | 'active'>>(sql`
      select exists (select 1 from translation_sessions current where current.novel_id=${novelId} and current.status='active') as active,
        (select jsonb_build_object(
          'id',s.id,'state',case when s.status<>'active' then s.status::text
            when s.lease_expires_at>now() then 'running' else coalesce(sd.state,'stalled') end,
          'total',cardinality(s.episode_plan),'failed',${failedSessionEpisodes},
          'sourceFailed',cardinality(s.source_failed_indexes),
          'ready',(select count(*)::int from episodes e
            where e.id=any(s.episode_plan) and e.fetch_status='fetched' and exists (
              select 1 from translations t where t.episode_id=e.id and t.target_language='ko' and t.status='available'
            ))
        ) from translation_sessions s
        left join lateral (${sessionDelivery}) sd on true
        where s.novel_id=${novelId} and s.prepare_reading
        order by (s.status='active') desc,s.created_at desc,s.id desc limit 1) as run
    `),
  ]);
  const [row] = nextRows;
  return row ? { ...row, ...summaries[0] } : null;
}

export async function previewReadingPreparation(
  novelId: string,
  window: ReadingWindow
): Promise<ReadingPreparationPreview> {
  let episodes = await listReadingWindow(getDb(), novelId, window);
  if (window.through === undefined && (window.scope === 'all' || episodes.length < window.scope)) {
    await discoverEpisodes(novelId);
    episodes = await listReadingWindow(getDb(), novelId, window);
  }
  return {
    through: episodes.at(-1)?.number ?? window.after,
    total: episodes.length,
    collect: episodes.filter((episode) => episode.fetchStatus !== 'fetched').length,
    translate: episodes.filter((episode) => !episode.available && !episode.pending).length,
  };
}

export async function startReadingPreparation(novelId: string, window: ReadingWindow) {
  const preview = await previewReadingPreparation(novelId, window);
  const bounded = { ...window, through: preview.through };
  if (preview.collect || preview.translate) {
    try {
      await createTranslationSession(novelId, { reading: bounded });
    } catch (error) {
      if (error instanceof ActiveTranslationSessionError) {
        const current = await getReadingPreparation(novelId, window.after);
        const [members, planned] = await Promise.all([
          listReadingWindow(getDb(), novelId, bounded),
          getPlannedEpisodeIds(getDb(), novelId),
        ]);
        if (
          !members.every(
            (episode) =>
              planned.has(episode.id) ||
              (episode.fetchStatus === 'fetched' && (episode.available || episode.pending))
          )
        )
          throw error;
        if (current?.run?.id === error.sessionId && current.run.state === 'stalled') {
          await recoverStalledSession(error.sessionId);
        } else return current;
      } else if (!(error instanceof NoUntranslatedEpisodesError)) {
        throw error;
      }
    }
  }
  const current = await getReadingPreparation(novelId, window.after);
  if (current && !preview.collect && !preview.translate) {
    if (current.run?.state === 'stalled' && current.next?.sessionId === current.run.id) {
      await recoverStalledSession(current.run.id);
      return getReadingPreparation(novelId, window.after);
    }
    return {
      ...current,
      noAdditionalWork:
        !current.active &&
        current.next?.state !== 'queued' &&
        current.next?.state !== 'translating',
    };
  }
  return current;
}
