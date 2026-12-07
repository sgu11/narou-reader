// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '@/lib/i18n/client';
import { QueueLink } from '@/components/queue/queue-link';
import { TranslationQueueView } from '@/components/queue/translation-queue-view';
import { NovelLiveSection } from '@/components/novel-live-section';
import type { Episode } from '@/components/episode-list';

const mocks = vi.hoisted(() => ({
  downloadEpisode: vi.fn(),
  getOfflineEpisodesByNovel: vi.fn(),
  openOfflineDB: vi.fn(),
  isOfflineStorageSupported: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/offline/download-episode', () => ({ downloadEpisode: mocks.downloadEpisode }));
vi.mock('@/lib/offline/db', () => ({
  getOfflineEpisodesByNovel: mocks.getOfflineEpisodesByNovel,
  openOfflineDB: mocks.openOfflineDB,
  isOfflineStorageSupported: mocks.isOfflineStorageSupported,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.downloadEpisode.mockReset();
  mocks.getOfflineEpisodesByNovel.mockReset();
  mocks.openOfflineDB.mockReset();
  mocks.isOfflineStorageSupported.mockReset();
});

function withQuery(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    element: (
      <QueryClientProvider client={client}>
        <LocaleContext.Provider value="en">{ui}</LocaleContext.Provider>
      </QueryClientProvider>
    ),
  };
}

describe('Queue UX and stalled session recovery', () => {
  it('renders background jobs independently of translation requests with localized labels and progress', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          total: 0,
          queued: 0,
          running: 0,
          stalled: 0,
          remainingEpisodes: 0,
          items: [],
          backgroundJobs: [
            {
              id: 'j-1',
              jobType: 'catalog.ingest-all',
              novelId: 'n-1',
              novelTitleJa: '作品',
              novelTitleKo: '작품',
              status: 'running',
              stage: 'fetching',
              processed: 3,
              total: 8,
            },
            {
              id: 'j-2',
              jobType: 'translation.semantic-audit',
              novelId: 'n-2',
              novelTitleJa: '第二',
              novelTitleKo: null,
              status: 'queued',
              stage: null,
              processed: null,
              total: null,
            },
          ],
        })
      )
    );
    render(
      withQuery(
        <LocaleContext.Provider value="ko">
          <TranslationQueueView />
        </LocaleContext.Provider>
      ).element
    );
    const jobs = await screen.findByRole('region', { name: '진행 중인 보조 작업' });
    expect(within(jobs).getByText('원문 수집')).toBeVisible();
    expect(within(jobs).getByText('3/8 처리')).toBeVisible();
    expect(within(jobs).getByText('실행 중')).toBeVisible();
    expect(within(jobs).getByText('번역 의미 검사')).toBeVisible();
    expect(within(jobs).getByText('대기 중')).toBeVisible();
    expect(within(jobs).getByRole('link', { name: '작품' })).toHaveAttribute('href', '/novels/n-1');
    expect(within(jobs).getByRole('link', { name: '第二' })).toHaveAttribute('href', '/novels/n-2');
    expect(within(jobs).queryByRole('checkbox')).toBeNull();
  });

  it('renders QueueLink badge with bg-error when stalled requests exist', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          total: 1,
          queued: 0,
          running: 0,
          stalled: 1,
          remainingEpisodes: 14,
          items: [],
        })
      )
    );
    render(withQuery(<QueueLink />).element);
    const badge = await screen.findByText('14');
    expect(badge.className).toContain('bg-error');
  });

  it('confirms stalled recovery, disables other recover buttons, and prunes non-cancellable chapters', async () => {
    const calls: string[] = [];
    let chapterCancellable = true;
    const pendingRecovery = Promise.withResolvers<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (url.includes('/api/translations/queue/sessions/s-1/recover')) {
          return pendingRecovery.promise;
        }
        if (url.includes('/api/translations/queue/sessions/s-1')) {
          return Response.json({
            total: 2,
            offset: 0,
            items: [
              {
                episodeId: 'ep-1',
                episodeNumber: 1,
                titleJa: '一',
                titleKo: '첫 화',
                index: 0,
                status: chapterCancellable ? 'queued' : 'running',
                cancellable: chapterCancellable,
              },
            ],
          });
        }
        return Response.json({
          total: 2,
          queued: 0,
          running: 0,
          stalled: 2,
          remainingEpisodes: 4,
          items: ['s-1', 's-2'].map((id) => ({
            kind: 'session',
            id,
            novelId: 'n-1',
            novelTitleJa: '作品',
            novelTitleKo: '테스트 작품',
            episodeNumber: 1,
            modelName: 'muse',
            status: 'stalled',
            completedEpisodes: 0,
            skippedEpisodes: 0,
            remainingEpisodes: 2,
            totalEpisodes: 2,
            createdAt: '2026-12-01T00:00:00Z',
          })),
        });
      })
    );

    const { client, element } = withQuery(<TranslationQueueView />);
    render(element);
    expect(await screen.findAllByRole('button', { name: 'Cancel & re-queue' })).toHaveLength(2);

    fireEvent.click(screen.getAllByRole('button', { name: /Chapters/i })[0]!);
    const chapterCheckbox = await screen.findByRole('checkbox', { name: 'Select Chapter 1' });
    fireEvent.click(chapterCheckbox);
    expect(screen.getByRole('button', { name: 'Cancel selected (1)' })).toBeEnabled();

    chapterCancellable = false;
    await client.invalidateQueries({ queryKey: ['translation-queue'] });
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Cancel selected (0)' })).toBeDisabled()
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel & re-queue' })[0]!);
    expect(calls).not.toContain('POST /api/translations/queue/sessions/s-1/recover');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(calls).not.toContain('POST /api/translations/queue/sessions/s-1/recover');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel & re-queue' })[0]!);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel & re-queue' })
    );
    expect(await screen.findByRole('button', { name: 'Re-queueing…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel & re-queue' })).toBeDisabled();
    pendingRecovery.resolve(Response.json({ status: 'resumed', remaining: 5 }, { status: 202 }));
    expect(
      await screen.findByText('Cancelled stalled session and re-queued 5 remaining chapters.')
    ).toBeVisible();
    expect(calls).toContain('POST /api/translations/queue/sessions/s-1/recover');
    expect(calls).not.toContain('POST /api/translations/queue/cancel');
    expect(calls).not.toContain('POST /api/novels/n-1/bulk-translate-all');
  });
});

describe('Batch offline download cancel, skip-saved, and persistent summary', () => {
  const sampleEpisodes: Episode[] = [
    {
      id: 'ep-1',
      episodeNumber: 1,
      titleJa: '一',
      titleKo: '1화 제목',
      hasTranslation: true,
      fetchStatus: 'fetched',
      translationStatus: 'available',
      translationModel: 'muse',
      paragraphShortfall: null,
      publishedAt: null,
    },
    {
      id: 'ep-2',
      episodeNumber: 2,
      titleJa: '二',
      titleKo: '2화 제목',
      hasTranslation: true,
      fetchStatus: 'fetched',
      translationStatus: 'available',
      translationModel: 'muse',
      paragraphShortfall: null,
      publishedAt: null,
    },
  ];

  it('skips already-saved episodes when skipSaved is enabled and reports all-saved summary', async () => {
    mocks.isOfflineStorageSupported.mockReturnValue(true);
    mocks.openOfflineDB.mockResolvedValue({ close: vi.fn() });
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([
      { episodeId: 'ep-1', hasTranslation: true },
      { episodeId: 'ep-2', hasTranslation: true },
    ]);

    render(
      withQuery(
        <NovelLiveSection novelId="novel-1" initialEpisodes={sampleEpisodes} totalCount={2} />
      ).element
    );

    fireEvent.pointerDown(screen.getByRole('button', { name: /Save offline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save offline/i }));
    const item = await screen.findByRole('menuitem', { name: /All collected/i });
    fireEvent.click(item);

    expect(
      await screen.findByText('All selected episodes are already saved offline.')
    ).toBeVisible();
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
  });

  it('retains a dismissible failure summary after batch download failures', async () => {
    mocks.isOfflineStorageSupported.mockReturnValue(true);
    mocks.openOfflineDB.mockResolvedValue({ close: vi.fn() });
    mocks.getOfflineEpisodesByNovel.mockResolvedValue([]);
    mocks.downloadEpisode
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false });

    render(
      withQuery(
        <NovelLiveSection novelId="novel-1" initialEpisodes={sampleEpisodes} totalCount={2} />
      ).element
    );

    fireEvent.pointerDown(screen.getByRole('button', { name: /Save offline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save offline/i }));
    const item = await screen.findByRole('menuitem', { name: /All collected/i });
    fireEvent.click(item);

    expect(await screen.findByText('1 episode(s) failed to save (1 saved).')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('1 episode(s) failed to save (1 saved).')).toBeNull();
  });
});
