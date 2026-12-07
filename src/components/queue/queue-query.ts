'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  TranslationQueue,
  TranslationQueueChildren,
} from '@/modules/translation/domain/translation-queue';
import type { RecoverStalledSessionResult } from '@/modules/translation/application/recover-stalled-session';

export async function recoverQueueSession(
  id: string
): Promise<Exclude<RecoverStalledSessionResult, { status: 'not_found' }>> {
  const response = await fetch(`/api/translations/queue/sessions/${id}/recover`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('Failed to recover stalled session');
  return response.json();
}

async function readQueue<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!response.ok) throw new Error('Queue unavailable');
  return response.json();
}

export function useTranslationQueue(limit: number, offset = 0) {
  return useQuery({
    queryKey: ['translation-queue', 'overview', limit, offset],
    queryFn: ({ signal }) =>
      readQueue<TranslationQueue>(
        `/api/translations/queue?limit=${limit}&offset=${offset}`,
        signal
      ),
    refetchInterval: (query) =>
      query.state.data?.total || (limit > 0 && query.state.data?.backgroundJobs?.length)
        ? 5_000
        : 30_000,
    refetchOnWindowFocus: true,
    staleTime: 3_000,
  });
}

export function useQueueChapters(id: string, offset: number | null, limit: number) {
  return useQuery({
    queryKey: ['translation-queue', 'session', id, offset, limit],
    queryFn: ({ signal }) =>
      readQueue<TranslationQueueChildren>(
        `/api/translations/queue/sessions/${id}?limit=${limit}${offset === null ? '' : '&offset=' + offset}`,
        signal
      ),
    refetchInterval: 5_000,
    refetchOnWindowFocus: true,
    staleTime: 3_000,
  });
}
