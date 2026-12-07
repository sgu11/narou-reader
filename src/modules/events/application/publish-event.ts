import { novelEventChannel, publishToChannel } from '@/lib/redis/pubsub';

/** Events signal subscribers to refetch novel state. They carry no per-episode change data. */
export type NovelEvent =
  | {
      type: 'novel.episodes.changed';
      novelId: string;
      reason:
        | 'ingest.progress'
        | 'ingest.completed'
        | 'translation.progress'
        | 'translation.completed'
        | 'translation.failed'
        | 'translations.discarded'
        | 'title.translated';
      at: string;
    }
  | {
      type: 'novel.job.changed';
      novelId: string;
      jobId: string;
      jobType: string;
      status: 'queued' | 'running' | 'completed' | 'failed';
      at: string;
    }
  | {
      type: 'heartbeat';
      at: string;
    };

export async function publishNovelEvent(novelId: string, event: NovelEvent): Promise<void> {
  await publishToChannel(novelEventChannel(novelId), event);
}
