import { beforeEach, describe, expect, it, vi } from 'vitest';

const PROFILE_A = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  openOfflineDB: vi.fn(),
  getOfflineEpisode: vi.fn(),
  getOfflineEpisodesByNovel: vi.fn(),
  getAllOfflineEpisodes: vi.fn(),
  removeOfflineEpisode: vi.fn(),
  reconcileOfflineMetadata: vi.fn(),
  rebuildOfflineNovel: vi.fn(),
  captureOfflineProfileSnapshot: vi.fn(),
  createOfflineProfileAbortScope: vi.fn(),
  isOfflineProfileSnapshotCurrent: vi.fn(),
  sendServiceWorkerMessage: vi.fn(),
}));

vi.mock('@/lib/offline/db', () => ({
  openOfflineDB: mocks.openOfflineDB,
  getOfflineEpisode: mocks.getOfflineEpisode,
  getOfflineEpisodesByNovel: mocks.getOfflineEpisodesByNovel,
  getAllOfflineEpisodes: mocks.getAllOfflineEpisodes,
  removeOfflineEpisode: mocks.removeOfflineEpisode,
  reconcileOfflineMetadata: mocks.reconcileOfflineMetadata,
  rebuildOfflineNovel: mocks.rebuildOfflineNovel,
}));

vi.mock('@/lib/offline/profile', () => ({
  captureOfflineProfileSnapshot: mocks.captureOfflineProfileSnapshot,
  createOfflineProfileAbortScope: mocks.createOfflineProfileAbortScope,
  isOfflineProfileSnapshotCurrent: mocks.isOfflineProfileSnapshotCurrent,
}));

vi.mock('@/lib/offline/sw-client', () => ({
  sendServiceWorkerMessage: mocks.sendServiceWorkerMessage,
}));

import { removeOfflineEpisode } from '@/lib/offline/remove-episode';
import { removeAllOfflineNovels, removeOfflineNovel } from '@/lib/offline/remove-novel';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('offline removal profile fence', () => {
  const db = { close: vi.fn() } as unknown as IDBDatabase;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue(db);
    mocks.captureOfflineProfileSnapshot.mockReturnValue({ profileKey: PROFILE_A, generation: 4 });
    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(true);
    const controller = new AbortController();
    mocks.createOfflineProfileAbortScope.mockReturnValue({
      signal: controller.signal,
      dispose: vi.fn(),
    });
  });

  it('does not delete or rebuild an episode after a slow worker removal crosses a profile switch', async () => {
    const slowWorker = deferred<{ success: true; removedCount: number }>();
    mocks.getOfflineEpisode.mockResolvedValue({
      episodeId: 'episode-a',
      novelId: 'novel-a',
      apiUrl: '/api/reader/episodes/episode-a',
      readerUrl: '/reader/episode-a',
    });
    mocks.sendServiceWorkerMessage.mockReturnValue(slowWorker.promise);

    const removal = removeOfflineEpisode('episode-a');
    await vi.waitFor(() => expect(mocks.sendServiceWorkerMessage).toHaveBeenCalledTimes(1));

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    slowWorker.resolve({ success: true, removedCount: 2 });

    await expect(removal).resolves.toBeUndefined();
    expect(mocks.removeOfflineEpisode).not.toHaveBeenCalled();
    expect(mocks.rebuildOfflineNovel).not.toHaveBeenCalled();
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('does not start a novel cache removal or metadata deletion after a slow A read becomes stale', async () => {
    const slowEpisodes = deferred<
      Array<{
        episodeId: string;
        apiUrl: string;
        readerUrl: string;
      }>
    >();
    mocks.getOfflineEpisodesByNovel.mockReturnValue(slowEpisodes.promise);

    const removal = removeOfflineNovel('novel-a');
    await vi.waitFor(() =>
      expect(mocks.getOfflineEpisodesByNovel).toHaveBeenCalledWith(db, PROFILE_A, 'novel-a')
    );

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    slowEpisodes.resolve([
      {
        episodeId: 'episode-a',
        apiUrl: '/api/reader/episodes/episode-a',
        readerUrl: '/reader/episode-a',
      },
    ]);

    await expect(removal).resolves.toBe(false);
    expect(mocks.sendServiceWorkerMessage).not.toHaveBeenCalled();
    expect(mocks.removeOfflineEpisode).not.toHaveBeenCalled();
    expect(mocks.reconcileOfflineMetadata).not.toHaveBeenCalled();
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('does not open IndexedDB when a profile transition is already pending', async () => {
    mocks.captureOfflineProfileSnapshot.mockReturnValue(null);

    await expect(removeOfflineEpisode('episode-a')).resolves.toBeUndefined();
    await expect(removeOfflineNovel('novel-a')).resolves.toBe(false);
    expect(mocks.openOfflineDB).not.toHaveBeenCalled();
  });

  it('preserves metadata and reports unsuccessful removal when the worker rejects a clear', async () => {
    mocks.getAllOfflineEpisodes.mockResolvedValue([
      {
        episodeId: 'episode-a',
        apiUrl: '/api/reader/episodes/episode-a',
        readerUrl: '/reader/episode-a',
      },
    ]);
    mocks.sendServiceWorkerMessage.mockResolvedValue({ success: false });

    await expect(removeAllOfflineNovels()).resolves.toBe(false);
    expect(mocks.sendServiceWorkerMessage).toHaveBeenCalledOnce();
    expect(mocks.reconcileOfflineMetadata).not.toHaveBeenCalled();
  });
});
