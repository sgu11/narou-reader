import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useOnline } from '@v2/lib/offline-db';
import type { V2ReaderEpisodeResponse } from '@v2/types/api';

export function useV2Events() {
  const client = useQueryClient();
  const online = useOnline();

  useEffect(() => {
    if (!online || typeof EventSource === 'undefined') return;
    const stream = new EventSource('/api/v2/events/stream');
    const novelIds = new Set<string>();
    let refreshAll = false;
    let timer: number | undefined;

    function invalidate() {
      timer = undefined;
      void client.invalidateQueries(
        {
          predicate: ({ queryKey, state }) => {
            if (queryKey[0] !== 'v2') return false;
            const scope = String(queryKey[1]);
            if (/queue|library-index|bootstrap/.test(scope)) return true;
            if (!/novel-detail|reader-episode|inspector-glossary/.test(scope)) return false;
            if (refreshAll) return true;
            if (scope === 'reader-episode') {
              const episode = state.data as V2ReaderEpisodeResponse | undefined;
              return Boolean(episode && novelIds.has(episode.novel.id));
            }
            return novelIds.has(String(queryKey.at(-1)));
          },
        },
        { cancelRefetch: false }
      );
      novelIds.clear();
      refreshAll = false;
    }

    function onEvent(event: MessageEvent<string>) {
      if (event.type === 'ready') {
        refreshAll = true;
      } else {
        try {
          const { novelId } = JSON.parse(event.data) as { novelId?: string };
          if (novelId) novelIds.add(novelId);
        } catch {
          return;
        }
      }
      timer ??= window.setTimeout(invalidate, 180);
    }

    stream.addEventListener('ready', onEvent);
    stream.addEventListener('novel.episodes.changed', onEvent);
    stream.addEventListener('novel.job.changed', onEvent);
    return () => {
      window.clearTimeout(timer);
      stream.close();
    };
  }, [client, online]);
}
