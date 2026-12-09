import type {
  V2BootstrapResponse,
  V2GlossaryItem,
  V2LibraryIndexResponse,
  V2NovelDetailResponse,
  V2ReaderEpisodeResponse,
} from '@v2/types/api';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body && !(init.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let msg = `요청 실패 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      if (data?.error || data?.message) msg = data.error ?? data.message ?? msg;
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiError(msg, res.status);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const v2Api = {
  getBootstrap: () => apiFetch<V2BootstrapResponse>('/api/v2/bootstrap'),
  getLibraryIndex: () => apiFetch<V2LibraryIndexResponse>('/api/v2/library/index'),
  getReaderEpisode: (episodeId: string, params?: { primary?: string }) => {
    const qs = params?.primary ? `?primary=${encodeURIComponent(params.primary)}` : '';
    return apiFetch<V2ReaderEpisodeResponse>(
      `/api/v2/reader/episodes/${encodeURIComponent(episodeId)}${qs}`
    );
  },
  getNovelDetail: (novelId: string) =>
    apiFetch<V2NovelDetailResponse>(`/api/v2/novels/${encodeURIComponent(novelId)}`),
  collectEpisode: (novelId: string, episodeId: string) =>
    apiFetch<{ status: 'fetched' | 'fetching' }>(
      `/api/novels/${encodeURIComponent(novelId)}/episodes/${encodeURIComponent(episodeId)}/collect`,
      { method: 'POST' }
    ),

  saveProgress: (
    body: {
      episodeId: string;
      language: 'ja' | 'ko';
      scrollAnchor?: string | null;
      progressPercent?: number | null;
      clientUpdatedAt?: string;
    },
    profileHeader?: string
  ) =>
    apiFetch<{ ok: boolean }>('/api/progress', {
      method: 'PUT',
      headers: profileHeader ? { 'X-Shosetu-Offline-Profile': profileHeader } : undefined,
      body: JSON.stringify(body),
    }),

  requestEpisodeTranslation: (
    episodeId: string,
    options: { modelName: string; replacesTranslationId?: string }
  ) =>
    apiFetch<{
      translationId: string;
      status: NonNullable<V2ReaderEpisodeResponse['translationAttempt']>['status'];
      reused?: boolean;
    }>(`/api/translations/episodes/${encodeURIComponent(episodeId)}/request`, {
      method: 'POST',
      body: JSON.stringify(options),
      signal: AbortSignal.timeout(30_000),
    }),

  discardEpisodeEdition: (episodeId: string, translationId: string) =>
    apiFetch<{ deletedCount: number }>(
      `/api/translations/episodes/${encodeURIComponent(episodeId)}/discard`,
      { method: 'DELETE', body: JSON.stringify({ translationId }) }
    ),

  discardNovelTranslations: (novelId: string, scope: { modelName: string } | { all: true }) =>
    apiFetch<{ deletedCount: number }>(
      `/api/novels/${encodeURIComponent(novelId)}/translations/discard`,
      { method: 'DELETE', body: JSON.stringify('modelName' in scope ? scope : {}) }
    ),

  retranslateNovel: (novelId: string) =>
    apiFetch<{ queued?: number; total?: number; reused?: boolean }>(
      `/api/novels/${encodeURIComponent(novelId)}/bulk-retranslate`,
      { method: 'POST' }
    ),

  confirmGlossaryEntry: (
    novelId: string,
    entryId: string,
    patch: { status?: 'confirmed' | 'rejected'; termKo?: string; notes?: string }
  ) =>
    apiFetch<{ entry: V2GlossaryItem }>(
      `/api/novels/${encodeURIComponent(novelId)}/glossary/entries/${encodeURIComponent(entryId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      }
    ),

  addGlossaryEntry: (
    novelId: string,
    body: { termJa: string; termKo: string; reading?: string; category: string; notes?: string }
  ) =>
    apiFetch<{ entry?: unknown }>(`/api/novels/${encodeURIComponent(novelId)}/glossary/entries`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteGlossaryEntry: (novelId: string, entryId: string) =>
    apiFetch<{ ok?: boolean }>(
      `/api/novels/${encodeURIComponent(novelId)}/glossary/entries/${encodeURIComponent(entryId)}`,
      {
        method: 'DELETE',
      }
    ),

  getQueue: (limit = 50, offset = 0) =>
    apiFetch<Record<string, unknown>>(`/api/translations/queue?limit=${limit}&offset=${offset}`),

  recoverStalledSession: (sessionId: string) =>
    apiFetch<{ ok?: boolean }>(
      `/api/translations/queue/sessions/${encodeURIComponent(sessionId)}/recover`,
      {
        method: 'POST',
      }
    ),

  cancelQueue: (
    body: { all: true } | { items: Array<{ kind: string; id: string; episodeId?: string }> }
  ) =>
    apiFetch<{ ok?: boolean }>('/api/translations/queue/cancel', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  ingestNovelAll: (novelId: string) =>
    apiFetch<{ jobId?: string }>(`/api/novels/${encodeURIComponent(novelId)}/ingest-all`, {
      method: 'POST',
    }),

  bulkTranslateNovel: (novelId: string, count?: number) =>
    apiFetch<{ jobId?: string }>(
      count
        ? `/api/novels/${encodeURIComponent(novelId)}/bulk-translate`
        : `/api/novels/${encodeURIComponent(novelId)}/bulk-translate-all`,
      {
        method: 'POST',
        body: count ? JSON.stringify({ count }) : JSON.stringify({}),
      }
    ),

  repairNovelResidue: (novelId: string) =>
    apiFetch<{
      scanned?: number;
      queued?: number;
      skippedUnrepairable?: number;
      alreadyQueued?: number;
    }>(`/api/novels/${encodeURIComponent(novelId)}/residue/repair`, { method: 'POST' }),

  getRanking: (scope: string, period: string, limit = 30) =>
    apiFetch<Record<string, unknown>>(
      `/api/ranking?scope=${encodeURIComponent(scope)}&period=${encodeURIComponent(period)}&format=sections&limit=${limit}`
    ),

  registerNovel: (url: string) =>
    apiFetch<{ novel?: { id: string }; novelId?: string; id?: string }>('/api/novels/register', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  getSettings: () =>
    apiFetch<{ locale: 'ko' | 'en'; adultContentEnabled: boolean }>('/api/settings'),
  updateSettings: (body: { locale?: 'ko' | 'en'; adultContentEnabled?: boolean }) =>
    apiFetch<{ ok: boolean }>('/api/settings', { method: 'PUT', body: JSON.stringify(body) }),

  getTranslationSettings: () => apiFetch<Record<string, unknown>>('/api/translation-settings'),
  updateTranslationSettings: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean }>('/api/translation-settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  getTranslationModels: () => apiFetch<Record<string, unknown>>('/api/translation-models'),

  switchProfile: (profileId: string) =>
    apiFetch<{ ok?: boolean }>('/api/profiles/active', {
      method: 'PUT',
      body: JSON.stringify({ profileId }),
    }),

  createProfile: (name: string) =>
    apiFetch<{ id: string; name: string }>('/api/profiles', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
};
