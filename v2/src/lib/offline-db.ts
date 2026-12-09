import Dexie, { liveQuery, type Table } from 'dexie';
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError, apiFetch, v2Api } from '@v2/lib/api';
import type { V2LibraryIndexResponse, V2ReaderEpisodeResponse } from '@v2/types/api';

export interface SavedLibraryIndex {
  profileId: string;
  data: V2LibraryIndexResponse;
}

export interface DownloadedEpisode {
  profileId: string;
  episodeId: string;
  novelId: string;
  edition: string;
  savedAt: number;
  data: V2ReaderEpisodeResponse;
}

export interface PendingProgress {
  profileId: string;
  novelId: string;
  episodeId: string;
  episodeNumber: number;
  episodeTitleKo: string | null;
  episodeTitleJa: string | null;
  language: 'ja' | 'ko';
  scrollAnchor: string | null;
  progressPercent: number;
  clientUpdatedAt: string;
}

class NarouOfflineDatabase extends Dexie {
  declare libraryIndex: Table<SavedLibraryIndex, string>;
  declare downloadedEpisodes: Table<DownloadedEpisode, [string, string, string]>;
  declare pendingProgress: Table<PendingProgress, [string, string]>;

  constructor() {
    super('narou-reader-v2');
    this.version(1).stores({
      libraryIndex: 'profileId',
      downloadedEpisodes: '[profileId+episodeId+edition], profileId, [profileId+episodeId]',
      pendingProgress: '[profileId+novelId], profileId',
    });
  }
}

export const offlineDb = new NarouOfflineDatabase();
type Cached<T> = T & { fromOffline?: true };

export const offlineProfileStorageKey = 'narou-v2-offline-profile';
const libraryIndexKey = ['v2', 'library-index'] as const;
const readerEpisodeKey = ['v2', 'reader-episode'] as const;
export const bootstrapKey = ['v2', 'bootstrap'] as const;
const profileDomains = new Set([
  'library-index',
  'reader-episode',
  'novel-detail',
  'settings',
  'ranking',
  'inspector-glossary',
]);

function isProfileQuery({ queryKey }: { queryKey: readonly unknown[] }) {
  return queryKey[0] === 'v2' && profileDomains.has(String(queryKey[1]));
}

function isSharedSettingsQuery({ queryKey }: { queryKey: readonly unknown[] }) {
  return (
    queryKey[0] === 'v2' &&
    (queryKey[1] === 'translation-settings' || queryKey[1] === 'translation-models')
  );
}

export function cancelProfileQueries(client: QueryClient) {
  return client.cancelQueries({
    predicate: (query) => isProfileQuery(query) || isSharedSettingsQuery(query),
  });
}

export function invalidateProfileQueries(client: QueryClient, profileId: string) {
  return Promise.all([
    client.invalidateQueries({
      predicate: (query) => isProfileQuery(query) && query.queryKey[2] !== profileId,
      refetchType: 'none',
    }),
    client.invalidateQueries(
      {
        predicate: (query) =>
          (isProfileQuery(query) && query.queryKey[2] === profileId) ||
          isSharedSettingsQuery(query),
      },
      { cancelRefetch: false }
    ),
  ]);
}

export async function refreshServerProfile(client: QueryClient) {
  await Promise.all([
    cancelProfileQueries(client),
    client.cancelQueries({ queryKey: bootstrapKey }),
  ]);
  await client.invalidateQueries({ queryKey: bootstrapKey, refetchType: 'none' });
  const bootstrap = await client.fetchQuery({
    queryKey: bootstrapKey,
    queryFn: v2Api.getBootstrap,
  });
  await invalidateProfileQueries(client, bootstrap.activeProfile?.id ?? 'guest');
}

function cachedProfile() {
  try {
    return localStorage.getItem(offlineProfileStorageKey) ?? 'guest';
  } catch {
    return 'guest';
  }
}

function subscribeOnline(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

export function useOnline() {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true
  );
}

export function useOfflineProfile() {
  const online = useOnline();
  const bootstrap = useQuery({
    queryKey: bootstrapKey,
    queryFn: v2Api.getBootstrap,
    staleTime: 60_000,
  });
  const profileId = bootstrap.data
    ? (bootstrap.data.activeProfile?.id ?? 'guest')
    : !online || bootstrap.isError
      ? cachedProfile()
      : null;

  useEffect(() => {
    if (!bootstrap.data || !profileId) return;
    try {
      localStorage.setItem(offlineProfileStorageKey, profileId);
    } catch {
      // Profile-scoped IndexedDB remains available.
    }
  }, [bootstrap.data, profileId]);

  return profileId;
}

function canUseCache(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500;
}

export function libraryIndexOptions(profileId: string | null) {
  return queryOptions<Cached<V2LibraryIndexResponse>>({
    queryKey: [...libraryIndexKey, profileId],
    enabled: profileId !== null,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    staleTime: (query) => (query.state.data?.fromOffline ? 0 : 30_000),
    queryFn: async ({ signal }): Promise<Cached<V2LibraryIndexResponse>> => {
      if (!profileId) throw new Error('서재 프로필을 확인할 수 없습니다.');
      if (navigator.onLine) {
        try {
          const data = await v2Api.getLibraryIndex();
          signal.throwIfAborted();
          await offlineDb
            .transaction('rw', offlineDb.libraryIndex, offlineDb.pendingProgress, async () => {
              const pending = await offlineDb.pendingProgress
                .where('profileId')
                .equals(profileId)
                .toArray();
              signal.throwIfAborted();
              pending.forEach((progress) => updateIndexProgress(data, progress));
              await offlineDb.libraryIndex.put({ profileId, data });
            })
            .catch(() => undefined);
          signal.throwIfAborted();
          return data;
        } catch (error) {
          signal.throwIfAborted();
          if (!canUseCache(error)) throw error;
          const saved = await offlineDb.libraryIndex.get(profileId).catch(() => undefined);
          if (saved) return { ...saved.data, fromOffline: true };
          throw error;
        }
      }
      const saved = await offlineDb.libraryIndex.get(profileId);
      if (saved) return { ...saved.data, fromOffline: true };
      throw new Error('오프라인에서 열 수 있는 서재가 없습니다.');
    },
  });
}

export function useLibraryIndex() {
  return useQuery(libraryIndexOptions(useOfflineProfile()));
}

export function useDownloadedEpisodes(profileId: string | null) {
  const [snapshot, setSnapshot] = useState<{ profileId: string; rows: DownloadedEpisode[] }>();
  useEffect(() => {
    if (!profileId) return;
    const subscription = liveQuery(() =>
      offlineDb.downloadedEpisodes.where('profileId').equals(profileId).toArray()
    ).subscribe({
      next: (rows) => setSnapshot({ profileId, rows }),
      error: () => setSnapshot({ profileId, rows: [] }),
    });
    return () => subscription.unsubscribe();
  }, [profileId]);

  return snapshot?.profileId === profileId ? snapshot?.rows : undefined;
}

export async function getDownloadedEpisode(profileId: string, episodeId: string, primary?: string) {
  const exact = await offlineDb.downloadedEpisodes.get([
    profileId,
    episodeId,
    primary ?? 'default',
  ]);
  if (exact) return exact;
  const editions = await offlineDb.downloadedEpisodes
    .where('[profileId+episodeId]')
    .equals([profileId, episodeId])
    .toArray();
  if (primary) return editions.find((row) => row.data.translation?.id === primary.toLowerCase());
  return editions.reduce<DownloadedEpisode | undefined>(
    (latest, row) => (!latest || row.savedAt > latest.savedAt ? row : latest),
    undefined
  );
}

export function readerEpisodeOptions(
  profileId: string | null,
  episodeId: string,
  primary?: string
) {
  return queryOptions<Cached<V2ReaderEpisodeResponse>>({
    queryKey: [...readerEpisodeKey, profileId, episodeId, primary ?? 'default'],
    enabled: profileId !== null,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    staleTime: (query) => (query.state.data?.fromOffline ? 0 : 45_000),
    queryFn: async ({ signal }): Promise<Cached<V2ReaderEpisodeResponse>> => {
      if (!profileId) throw new Error('독서 프로필을 확인할 수 없습니다.');
      if (navigator.onLine) {
        try {
          const data = await v2Api.getReaderEpisode(episodeId, primary ? { primary } : undefined);
          signal.throwIfAborted();
          if (!primary || data.translation?.id === primary.toLowerCase()) return data;
          const saved = await getDownloadedEpisode(profileId, episodeId, primary).catch(
            () => undefined
          );
          if (saved) return { ...saved.data, fromOffline: true };
          throw new ApiError('선택한 번역판을 찾을 수 없습니다.', 404);
        } catch (error) {
          signal.throwIfAborted();
          if (!canUseCache(error)) throw error;
          const saved = await getDownloadedEpisode(profileId, episodeId, primary).catch(
            () => undefined
          );
          if (saved) return { ...saved.data, fromOffline: true };
          throw error;
        }
      }
      const saved = await getDownloadedEpisode(profileId, episodeId, primary);
      if (saved) return { ...saved.data, fromOffline: true };
      throw new Error('오프라인에서 읽으려면 이 회차를 먼저 저장해 주세요.');
    },
  });
}

function updateIndexProgress(data: V2LibraryIndexResponse, progress: PendingProgress) {
  const {
    novelId,
    episodeId,
    episodeNumber,
    episodeTitleKo,
    episodeTitleJa,
    language,
    progressPercent,
    clientUpdatedAt,
  } = progress;
  const item = data.items.find((novel) => novel.novelId === novelId);
  if (!item || (item.lastReadAt && item.lastReadAt >= clientUpdatedAt)) return;
  if (!item.currentEpisodeId) data.filterCounts.reading += 1;
  Object.assign(item, {
    currentEpisodeId: episodeId,
    currentEpisodeNumber: episodeNumber,
    currentEpisodeTitleKo: episodeTitleKo,
    currentEpisodeTitleJa: episodeTitleJa,
    currentLanguage: language,
    progressPercent,
    lastReadAt: clientUpdatedAt,
  });
  if (!data.continueReading?.lastReadAt || data.continueReading.lastReadAt <= clientUpdatedAt) {
    data.continueReading = item;
  }
}

export async function queueReadingProgress(progress: PendingProgress) {
  const {
    profileId,
    novelId,
    episodeId,
    language,
    scrollAnchor,
    progressPercent,
    clientUpdatedAt,
  } = progress;
  await offlineDb.transaction(
    'rw',
    offlineDb.pendingProgress,
    offlineDb.libraryIndex,
    offlineDb.downloadedEpisodes,
    async () => {
      const previous = await offlineDb.pendingProgress.get([profileId, novelId]);
      if (previous && previous.clientUpdatedAt > clientUpdatedAt) return;
      await offlineDb.pendingProgress.put(progress);
      await offlineDb.downloadedEpisodes
        .where('[profileId+episodeId]')
        .equals([profileId, episodeId])
        .modify((saved) => {
          if (saved.data.progress?.lastReadAt && saved.data.progress.lastReadAt > clientUpdatedAt)
            return;
          saved.data.progress = {
            currentLanguage: language,
            scrollAnchor,
            progressPercent,
            lastReadAt: clientUpdatedAt,
          };
        });
      const saved = await offlineDb.libraryIndex.get(profileId);
      if (saved) {
        updateIndexProgress(saved.data, progress);
        await offlineDb.libraryIndex.put(saved);
      }
    }
  );
}

function sendProgress({
  profileId,
  episodeId,
  language,
  scrollAnchor,
  progressPercent,
  clientUpdatedAt,
}: PendingProgress) {
  return apiFetch<{ ok: boolean }>('/api/progress', {
    method: 'PUT',
    headers: { 'X-Shosetu-Offline-Profile': profileId },
    keepalive: true,
    body: JSON.stringify({ episodeId, language, scrollAnchor, progressPercent, clientUpdatedAt }),
  });
}

const activeSyncs = new Map<string, Promise<number>>();

export function syncPendingProgress(profileId = cachedProfile()): Promise<number> {
  if (!navigator.onLine) return Promise.resolve(0);
  const active = activeSyncs.get(profileId);
  if (active) return active.then(() => syncPendingProgress(profileId));

  const sync = (async () => {
    const pending = await offlineDb.pendingProgress
      .where('profileId')
      .equals(profileId)
      .sortBy('clientUpdatedAt');
    let sent = 0;
    for (const row of pending) {
      try {
        await sendProgress(row);
        sent += 1;
      } catch (error) {
        if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 404)) break;
      }
      await offlineDb.transaction('rw', offlineDb.pendingProgress, async () => {
        const key = [profileId, row.novelId] as [string, string];
        const current = await offlineDb.pendingProgress.get(key);
        if (current?.clientUpdatedAt === row.clientUpdatedAt)
          await offlineDb.pendingProgress.delete(key);
      });
    }
    return sent;
  })().finally(() => activeSyncs.delete(profileId));
  activeSyncs.set(profileId, sync);
  return sync;
}

export async function persistReadingProgress(progress: PendingProgress) {
  try {
    await queueReadingProgress(progress);
  } catch (error) {
    if (!navigator.onLine) throw error;
    await sendProgress(progress);
    return;
  }
  await syncPendingProgress(progress.profileId);
}
