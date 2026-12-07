import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROFILE_A = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  getOfflineEpisode: vi.fn(),
  openOfflineDB: vi.fn(),
  isOfflineStorageSupported: vi.fn(),
  storeOfflineEpisode: vi.fn(),
  captureOfflineProfileSnapshot: vi.fn(),
  createOfflineProfileAbortScope: vi.fn(),
  isOfflineProfileSnapshotCurrent: vi.fn(),
  sendServiceWorkerMessage: vi.fn(),
  isServiceWorkerSupported: vi.fn(),
}));

vi.mock('@/lib/offline/db', () => ({
  getOfflineEpisode: mocks.getOfflineEpisode,
  openOfflineDB: mocks.openOfflineDB,
  isOfflineStorageSupported: mocks.isOfflineStorageSupported,
  storeOfflineEpisode: mocks.storeOfflineEpisode,
}));

vi.mock('@/lib/offline/profile', () => ({
  captureOfflineProfileSnapshot: mocks.captureOfflineProfileSnapshot,
  createOfflineProfileAbortScope: mocks.createOfflineProfileAbortScope,
  isOfflineProfileSnapshotCurrent: mocks.isOfflineProfileSnapshotCurrent,
}));

vi.mock('@/lib/offline/sw-client', () => ({
  sendServiceWorkerMessage: mocks.sendServiceWorkerMessage,
  isServiceWorkerSupported: mocks.isServiceWorkerSupported,
}));

import { downloadEpisode } from '@/lib/offline/download-episode';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('downloadEpisode profile fence', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue({ close: vi.fn() });
    mocks.isOfflineStorageSupported.mockReturnValue(true);
    mocks.isServiceWorkerSupported.mockReturnValue(true);
    mocks.captureOfflineProfileSnapshot.mockReturnValue({ profileKey: PROFILE_A, generation: 3 });
    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(true);
    mocks.createOfflineProfileAbortScope.mockReturnValue({
      signal: new AbortController().signal,
      dispose: vi.fn(),
    });
    vi.stubGlobal('navigator', {});
    mocks.sendServiceWorkerMessage.mockResolvedValue({
      success: true,
      apiOk: true,
      pageOk: true,
      apiSizeBytes: 100,
      pageSizeBytes: 200,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('removes partially-cached SW entries when the IndexedDB metadata write fails', async () => {
    mocks.openOfflineDB.mockResolvedValue({
      close: vi.fn(),
    });
    mocks.storeOfflineEpisode.mockRejectedValue(new Error('quota exceeded'));

    const result = await downloadEpisode('episode-a', 'novel-a', 1, '第1話', '제1화', true);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Failed to store offline metadata');
    const removeCall = mocks.sendServiceWorkerMessage.mock.calls[1]?.[0];
    expect(removeCall).toMatchObject({
      type: 'REMOVE_EPISODES',
      profileKey: PROFILE_A,
      episodes: [{ apiUrl: '/api/reader/episodes/episode-a', readerUrl: '/reader/episode-a' }],
    });
  });

  it('does not write A metadata after a slow worker download crosses a profile switch', async () => {
    const workerReply = deferred<{
      success: true;
      apiSizeBytes: number;
      pageSizeBytes: number;
      apiOk: true;
      pageOk: true;
    }>();
    const controller = new AbortController();
    const dispose = vi.fn();
    mocks.createOfflineProfileAbortScope.mockReturnValue({ signal: controller.signal, dispose });
    mocks.sendServiceWorkerMessage.mockReturnValue(workerReply.promise);

    const download = downloadEpisode('episode-a', 'novel-a', 1, '第1話', '제1화', true);
    await vi.waitFor(() => expect(mocks.sendServiceWorkerMessage).toHaveBeenCalledTimes(1));

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    controller.abort();
    workerReply.resolve({
      success: true,
      apiSizeBytes: 100,
      pageSizeBytes: 200,
      apiOk: true,
      pageOk: true,
    });

    await expect(download).resolves.toMatchObject({
      success: false,
      error: 'Profile changed during offline download; retry from the active profile',
      apiSizeBytes: 0,
      pageSizeBytes: 0,
      totalSizeBytes: 0,
    });
    expect(mocks.getOfflineEpisode).toHaveBeenCalledTimes(1);
    expect(mocks.storeOfflineEpisode).not.toHaveBeenCalled();
    expect(mocks.sendServiceWorkerMessage).toHaveBeenCalledWith(
      expect.objectContaining({ profileKey: PROFILE_A }),
      expect.objectContaining({ signal: controller.signal })
    );
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
