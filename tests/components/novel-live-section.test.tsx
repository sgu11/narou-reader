// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NovelLiveSection } from '@/components/novel-live-section';
import type { BatchDownloadSummary, Episode } from '@/components/episode-list';
import { beginOfflineProfileTransition, markOfflineProfileReady } from '@/lib/offline/profile';

const mocks = vi.hoisted(() => ({
  downloadEpisode: vi.fn(),
  refresh: vi.fn(),
  refetch: vi.fn(),
  getOfflineEpisodesByNovel: vi.fn(),
  live: vi.fn(),
  queryClient: { invalidateQueries: vi.fn() },
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    refetch: mocks.refetch,
    data: queryKey.at(-1) === 'live-status' ? mocks.live() : undefined,
  }),
  useQueryClient: () => mocks.queryClient,
}));
vi.mock('@/lib/offline/download-episode', () => ({ downloadEpisode: mocks.downloadEpisode }));
vi.mock('@/lib/offline/db', () => ({
  openOfflineDB: async () => ({ close() {} }),
  getOfflineEpisodesByNovel: mocks.getOfflineEpisodesByNovel,
}));
vi.mock('@/components/episode-list', () => ({
  EpisodeList: ({
    initialEpisodes,
    onBatchDownload,
    batchDownloading,
    batchSummary,
    onCancelBatchDownload,
  }: {
    initialEpisodes: Episode[];
    onBatchDownload: (episodes: Episode[], options?: { skipSaved?: boolean }) => Promise<void>;
    batchDownloading: boolean;
    batchSummary: BatchDownloadSummary | null;
    onCancelBatchDownload: () => void;
  }) => (
    <>
      <button disabled={batchDownloading} onClick={() => void onBatchDownload(initialEpisodes)}>
        Download batch
      </button>
      <button onClick={() => void onBatchDownload(initialEpisodes, { skipSaved: true })}>
        Skip saved
      </button>
      <button onClick={onCancelBatchDownload}>Cancel</button>
      {batchSummary && <p role="status">{batchSummary.message}</p>}
    </>
  ),
}));

const episodes = [1, 2].map((episodeNumber): Episode => ({
  id: `episode-${episodeNumber}`,
  episodeNumber,
  titleJa: null,
  titleKo: null,
  hasTranslation: true,
  latestTranslationId: `translation-${episodeNumber}`,
  fetchStatus: 'fetched',
  translationStatus: 'available',
  translationModel: null,
  paragraphShortfall: null,
  publishedAt: null,
}));
const section = () =>
  render(<NovelLiveSection novelId="novel" initialEpisodes={episodes} totalCount={2} />);

describe('novel stalled session recovery', () => {
  beforeEach(() => {
    mocks.refetch.mockReset();
    mocks.live.mockReturnValue({
      activeSession: {
        id: 'stalled-session',
        modelName: 'worker',
        status: 'stalled',
        completedEpisodes: 1,
        failedEpisodes: 0,
        totalEpisodes: 4,
        remainingEpisodes: 3,
      },
    });
  });
  afterEach(() => {
    cleanup();
    mocks.live.mockReset();
    vi.unstubAllGlobals();
  });

  it('recovers directly from the novel banner, disables duplicate requests and refreshes live work', async () => {
    const pending = Promise.withResolvers<Response>();
    const fetchMock = vi.fn(() => pending.promise);
    vi.stubGlobal('fetch', fetchMock);
    render(
      <NovelLiveSection novelId="novel" initialEpisodes={episodes} totalCount={2} workspace />
    );
    expect(screen.getByRole('link', { name: '번역 대기열' })).toHaveAttribute('href', '/queue');
    fireEvent.click(screen.getByRole('button', { name: '세션 복구' }));
    const button = screen.getByRole('button', { name: '복구 중…' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/translations/queue/sessions/stalled-session/recover',
      expect.objectContaining({ method: 'POST' })
    );
    pending.resolve(Response.json({ status: 'resumed', remaining: 3 }, { status: 202 }));
    expect(await screen.findByText('남은 3화의 번역 세션을 다시 시작했습니다.')).toBeVisible();
    expect(mocks.refetch).toHaveBeenCalledWith({ cancelRefetch: false });
  });

  it('reports recovery failure and leaves the retry control available', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 }))
    );
    render(
      <NovelLiveSection novelId="novel" initialEpisodes={episodes} totalCount={2} workspace />
    );
    fireEvent.click(screen.getByRole('button', { name: '세션 복구' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('세션을 복구하지 못했습니다.');
    expect(screen.getByRole('button', { name: '세션 복구' })).toBeEnabled();
  });
});

describe('novel offline batch download', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([]);
    mocks.downloadEpisode.mockResolvedValue({ success: true });
  });
  afterEach(cleanup);

  it('stops on profile change and only starts a new batch on another click', async () => {
    let finishDownload!: (value: { success: boolean }) => void;
    mocks.downloadEpisode
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishDownload = resolve;
          })
      )
      .mockResolvedValue({ success: true });
    section();
    const button = screen.getByRole('button', { name: 'Download batch' }) as HTMLButtonElement;
    fireEvent.click(button);
    expect(button.disabled).toBe(true);

    await act(async () => {
      beginOfflineProfileTransition();
      markOfflineProfileReady();
      finishDownload({ success: false });
    });
    expect(mocks.downloadEpisode).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);

    fireEvent.click(button);
    await vi.waitFor(() =>
      expect(mocks.downloadEpisode.mock.calls.map(([id]) => id)).toEqual([
        'episode-1',
        'episode-1',
        'episode-2',
      ])
    );
  });

  it('skips a saved alternate edition and requests the canonical ID for a new download', async () => {
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([
      { episodeId: 'episode-1', hasTranslation: true, translationId: 'chosen-version' },
    ]);
    section();
    fireEvent.click(screen.getByRole('button', { name: 'Skip saved' }));
    expect((await screen.findByRole('status')).textContent).toContain('1화 저장 완료, 1화 건너뜀');
    expect(mocks.downloadEpisode.mock.calls).toEqual([
      ['episode-2', 'novel', 2, null, null, true, 'translation-2'],
    ]);
  });

  it('upgrades a legacy original-only save and preserves a translated save without an edition ID', async () => {
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([
      { episodeId: 'episode-1', hasTranslation: false },
      { episodeId: 'episode-2', hasTranslation: true },
    ]);
    section();
    fireEvent.click(screen.getByRole('button', { name: 'Skip saved' }));
    expect((await screen.findByRole('status')).textContent).toContain('1화 저장 완료, 1화 건너뜀');
    expect(mocks.downloadEpisode.mock.calls).toEqual([
      ['episode-1', 'novel', 1, null, null, true, 'translation-1'],
    ]);
  });

  it('does not replace existing downloads when the saved inventory cannot be read', async () => {
    mocks.getOfflineEpisodesByNovel.mockRejectedValue(new Error('IDB unavailable'));
    section();
    fireEvent.click(screen.getByRole('button', { name: 'Skip saved' }));
    await screen.findByRole('status');
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
  });

  it('stops on a quota failure and displays recovery guidance', async () => {
    mocks.downloadEpisode.mockResolvedValue({ success: false, error: 'Storage nearly full' });
    section();
    fireEvent.click(screen.getByRole('button', { name: 'Download batch' }));
    expect((await screen.findByRole('status')).textContent).toContain('공간을 확보');
    expect(mocks.downloadEpisode).toHaveBeenCalledTimes(1);
  });

  it('cancels before the next episode and reports the count already saved', async () => {
    section();
    fireEvent.click(screen.getByRole('button', { name: 'Download batch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((await screen.findByRole('status')).textContent).toContain('취소했습니다 (1화 저장');
    expect(mocks.downloadEpisode).toHaveBeenCalledTimes(1);
  });

  it('drops a pending saved-inventory result after unmount', async () => {
    let finishRead!: (value: unknown[]) => void;
    mocks.getOfflineEpisodesByNovel.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        })
    );
    const { unmount } = section();
    fireEvent.click(screen.getByRole('button', { name: 'Skip saved' }));
    await vi.waitFor(() => expect(mocks.getOfflineEpisodesByNovel).toHaveBeenCalled());
    unmount();
    await act(async () => finishRead([]));
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
  });
});
