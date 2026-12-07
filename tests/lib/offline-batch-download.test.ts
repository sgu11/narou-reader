import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openOfflineDB: vi.fn(),
  getOfflineEpisodesByNovel: vi.fn(),
  downloadEpisode: vi.fn(),
  captureOfflineProfileSnapshot: vi.fn(),
  isOfflineProfileSnapshotCurrent: vi.fn(),
}));

vi.mock('@/lib/offline/db', () => ({
  openOfflineDB: mocks.openOfflineDB,
  getOfflineEpisodesByNovel: mocks.getOfflineEpisodesByNovel,
}));

vi.mock('@/lib/offline/download-episode', () => ({
  downloadEpisode: mocks.downloadEpisode,
}));

vi.mock('@/lib/offline/profile', () => ({
  captureOfflineProfileSnapshot: mocks.captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent: mocks.isOfflineProfileSnapshotCurrent,
}));

import { downloadEpisodeBatch, isOfflineEpisodeOutdated } from '@/lib/offline/batch-download';

describe('downloadEpisodeBatch', () => {
  const db = { close: vi.fn() } as unknown as IDBDatabase;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue(db);
    mocks.captureOfflineProfileSnapshot.mockReturnValue({ profileKey: 'guest', generation: 1 });
    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(true);
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([]);
    mocks.downloadEpisode.mockResolvedValue({ success: true });
  });

  it('detects outdated offline copies when translation status or translationId changes', () => {
    expect(
      isOfflineEpisodeOutdated(
        { hasTranslation: false, translationId: null },
        { hasTranslation: true, latestTranslationId: null }
      )
    ).toBe(true);
    expect(
      isOfflineEpisodeOutdated(
        { hasTranslation: true, translationId: 'tr-1' },
        { hasTranslation: true, latestTranslationId: 'tr-2' }
      )
    ).toBe(true);
    expect(
      isOfflineEpisodeOutdated(
        { hasTranslation: true, translationId: 'tr-2' },
        { hasTranslation: true, latestTranslationId: 'tr-2' }
      )
    ).toBe(false);
  });

  it('skips up-to-date episodes and refreshes outdated or unsaved episodes in outdated-or-unsaved mode', async () => {
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([
      { episodeId: 'ep-1', hasTranslation: true, translationId: 'tr-1' },
      { episodeId: 'ep-2', hasTranslation: false, translationId: null },
    ]);

    const result = await downloadEpisodeBatch({
      novelId: 'novel-1',
      mode: 'outdated-or-unsaved',
      delayMs: 0,
      episodes: [
        {
          id: 'ep-1',
          episodeNumber: 1,
          titleJa: '1',
          titleKo: '1',
          hasTranslation: true,
          latestTranslationId: 'tr-1',
        },
        {
          id: 'ep-2',
          episodeNumber: 2,
          titleJa: '2',
          titleKo: '2',
          hasTranslation: true,
          latestTranslationId: 'tr-2',
        },
        { id: 'ep-3', episodeNumber: 3, titleJa: '3', titleKo: null, hasTranslation: false },
      ],
    });

    expect(result).toEqual({
      current: 2,
      total: 2,
      downloaded: 2,
      skipped: 1,
      failed: 0,
      cancelled: false,
      done: true,
      quotaExceeded: false,
      failedEpisodeNumbers: [],
    });
    expect(mocks.downloadEpisode).toHaveBeenCalledTimes(2);
    expect(mocks.downloadEpisode).toHaveBeenNthCalledWith(
      1,
      'ep-2',
      'novel-1',
      2,
      '2',
      '2',
      true,
      'tr-2'
    );
  });

  it('supports cancellation via AbortSignal and stops early on quota exhaustion', async () => {
    const controller = new AbortController();
    mocks.downloadEpisode.mockImplementationOnce(async () => {
      controller.abort();
      return { success: true };
    });

    const cancelled = await downloadEpisodeBatch({
      novelId: 'novel-1',
      mode: 'all',
      delayMs: 0,
      signal: controller.signal,
      episodes: [
        { id: 'ep-1', episodeNumber: 1, titleJa: '1', titleKo: null, hasTranslation: false },
        { id: 'ep-2', episodeNumber: 2, titleJa: '2', titleKo: null, hasTranslation: false },
      ],
    });

    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.downloaded).toBe(1);
    expect(mocks.downloadEpisode).toHaveBeenCalledTimes(1);

    mocks.downloadEpisode.mockReset();
    mocks.downloadEpisode.mockResolvedValue({
      success: false,
      error: 'Storage nearly full — remove some downloads first',
    });

    const quota = await downloadEpisodeBatch({
      novelId: 'novel-1',
      mode: 'all',
      delayMs: 0,
      episodes: [
        { id: 'ep-1', episodeNumber: 1, titleJa: '1', titleKo: null, hasTranslation: false },
        { id: 'ep-2', episodeNumber: 2, titleJa: '2', titleKo: null, hasTranslation: false },
      ],
    });

    expect(quota.quotaExceeded).toBe(true);
    expect(quota.failed).toBe(1);
    expect(quota.failedEpisodeNumbers).toEqual([1]);
    expect(mocks.downloadEpisode).toHaveBeenCalledTimes(1);
  });
});
