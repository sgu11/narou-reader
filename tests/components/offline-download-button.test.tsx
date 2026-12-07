// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderModeProvider } from '@/components/reader/reader-mode';
import { EpisodeListRow } from '@/components/episode-list-row';
import { OfflineDownloadButton } from '@/components/offline-download-button';

const offline = vi.hoisted(() => ({
  isDownloaded: false,
  hasTranslation: false,
  translationId: null as string | null,
  downloadedAt: null as number | null,
  downloadEpisode: vi.fn(),
  removeOfflineEpisode: vi.fn(),
}));

vi.mock('motion/react', async () => {
  const React = await import('react');
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: {
      create: (Component: React.ComponentType<Record<string, unknown>>) =>
        function MotionComponent(props: Record<string, unknown>) {
          const rest = { ...props };
          delete rest.initial;
          delete rest.animate;
          delete rest.exit;
          delete rest.transition;
          return <Component {...rest} />;
        },
      span: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
        <span {...props}>{children}</span>
      ),
    },
    useReducedMotion: () => false,
  };
});

vi.mock('@/lib/offline/use-offline-status', () => ({
  useOfflineEpisodeStatus: () => ({
    isDownloaded: offline.isDownloaded,
    hasTranslation: offline.hasTranslation,
    translationId: offline.translationId,
    downloadedAt: offline.downloadedAt,
  }),
}));

vi.mock('@/lib/offline/download-episode', () => ({
  downloadEpisode: offline.downloadEpisode,
}));

vi.mock('@/lib/offline/remove-episode', () => ({
  removeOfflineEpisode: offline.removeOfflineEpisode,
}));

function renderButton() {
  return render(
    <OfflineDownloadButton
      episodeId="episode-1"
      novelId="novel-1"
      episodeNumber={1}
      titleJa="Episode"
      titleKo={null}
      hasTranslation={false}
      size="sm"
    />
  );
}

beforeEach(() => {
  offline.isDownloaded = false;
  offline.hasTranslation = false;
  offline.translationId = null;
  offline.downloadedAt = null;
  offline.downloadEpisode.mockReset();
  offline.removeOfflineEpisode.mockReset();
});

describe('OfflineDownloadButton', () => {
  it('keeps the download action working with motion state wrappers', async () => {
    offline.downloadEpisode.mockResolvedValue({ success: true });
    renderButton();

    fireEvent.click(screen.getByRole('button', { name: '오프라인 읽기용 저장' }));

    await waitFor(() => {
      expect(offline.downloadEpisode).toHaveBeenCalledWith(
        'episode-1',
        'novel-1',
        1,
        'Episode',
        null,
        false,
        undefined
      );
    });
  });

  it('saves the edition displayed in the reader', async () => {
    offline.downloadEpisode.mockResolvedValue({ success: true });
    render(
      <ReaderModeProvider
        episodeId="episode-1"
        initialMode="ko"
        initialTranslation={{
          id: 'selected-translation',
          modelName: 'older',
          translatedText: '선택한 판',
          translatedPreface: null,
          translatedAfterword: null,
        }}
      >
        <OfflineDownloadButton
          episodeId="episode-1"
          novelId="novel-1"
          episodeNumber={1}
          titleJa="Episode"
          titleKo={null}
          hasTranslation
          size="sm"
        />
      </ReaderModeProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: '오프라인 읽기용 저장' }));
    await waitFor(() =>
      expect(offline.downloadEpisode).toHaveBeenCalledWith(
        'episode-1',
        'novel-1',
        1,
        'Episode',
        null,
        true,
        'selected-translation'
      )
    );
  });

  it('keeps the remove action working for downloaded episodes', async () => {
    offline.isDownloaded = true;
    offline.downloadedAt = Date.now();
    const removal = Promise.withResolvers<void>();
    offline.removeOfflineEpisode.mockReturnValue(removal.promise);
    renderButton();

    fireEvent.click(screen.getByRole('button', { name: '저장본 관리' }));
    expect(offline.removeOfflineEpisode).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: '저장본 열기' })).toHaveAttribute(
      'href',
      '/offline/reader/episode-1'
    );
    fireEvent.click(screen.getByRole('button', { name: '오프라인 저장 삭제' }));
    expect(screen.getByRole('button', { name: '오프라인 저장 삭제 중…' })).toBeDisabled();
    removal.resolve();

    await waitFor(() => {
      expect(offline.removeOfflineEpisode).toHaveBeenCalledWith('episode-1');
    });
  });

  it('flags outdated downloads via latestTranslationId and exposes update action outside ReaderModeProvider', async () => {
    offline.isDownloaded = true;
    offline.hasTranslation = true;
    offline.translationId = 'old-translation';
    offline.downloadedAt = Date.now();
    offline.downloadEpisode.mockResolvedValue({ success: true });

    render(
      <OfflineDownloadButton
        episodeId="episode-1"
        novelId="novel-1"
        episodeNumber={1}
        titleJa="Episode"
        titleKo="1화"
        hasTranslation
        latestTranslationId="new-translation"
        size="sm"
      />
    );

    const button = screen.getByRole('button', { name: '저장본 관리' });
    expect(button).toHaveAttribute('data-offline-outdated', 'true');
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: '최신 번역본으로 업데이트' }));
    expect(screen.getByRole('button', { name: '오프라인 저장 중…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '오프라인 저장 삭제 중…' })).toBeNull();

    await waitFor(() => {
      expect(offline.downloadEpisode).toHaveBeenCalledWith(
        'episode-1',
        'novel-1',
        1,
        'Episode',
        '1화',
        true,
        'new-translation'
      );
    });
  });

  it('offers refresh saved copy even when already up to date', async () => {
    offline.isDownloaded = true;
    offline.hasTranslation = true;
    offline.translationId = 'tr-1';
    offline.downloadedAt = Date.now();
    offline.downloadEpisode.mockResolvedValue({ success: true });

    render(
      <OfflineDownloadButton
        episodeId="episode-1"
        novelId="novel-1"
        episodeNumber={1}
        titleJa="Episode"
        titleKo="1화"
        hasTranslation
        latestTranslationId="tr-1"
        size="sm"
      />
    );

    const button = screen.getByRole('button', { name: '저장본 관리' });
    expect(button).not.toHaveAttribute('data-offline-outdated');
    expect(button).toHaveClass('hover:bg-surface-strong');
    expect(button).not.toHaveClass('hover:bg-error/10');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: '저장본 다시 받기' })).toBeInTheDocument();
  });
  it('shows a visible download failure across the row below its action column', async () => {
    offline.downloadEpisode.mockResolvedValue({ success: false });
    render(
      <EpisodeListRow
        episode={{
          id: 'episode-1',
          episodeNumber: 1,
          titleJa: 'Title',
          titleKo: null,
          hasTranslation: true,
          fetchStatus: 'fetched',
          translationStatus: 'available',
          translationModel: null,
          paragraphShortfall: null,
          publishedAt: null,
        }}
        novelId="novel-1"
        readingOnly
        readingHref="/reader/episode-1"
        reviewHref="/reader/episode-1?review=quality"
        virtualized={false}
        onEditTitle={() => {}}
      />
    );
    const download = screen.getByRole('button', { name: '오프라인 읽기용 저장' });
    fireEvent.click(download);
    const error = await screen.findByRole('alert');
    expect(error).toHaveClass('col-span-full', 'row-start-3');
    expect(error.parentElement).toBe(screen.getByRole('article'));
    expect(download.parentElement).not.toContainElement(error);
  });
});
