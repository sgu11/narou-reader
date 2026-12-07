// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LibraryFilters } from '@/components/library/library-filters';
import { LibraryShelfGrid } from '@/components/library/library-shelf-grid';
import type { LibraryItem } from '@/modules/library/api/schemas';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

vi.mock('@/components/library/shelf-offline-indicator', () => ({
  ShelfOfflineIndicator: () => null,
}));

function makeItem(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    novelId: '11111111-1111-4111-8111-111111111111',
    titleJa: '異世界転生記',
    titleKo: '이세계 전생기',
    coverImageUrl: null,
    titleNormalized: '이세계 전생기',
    authorName: '작가A',
    isCompleted: false,
    totalEpisodes: 40,
    subscribedAt: '2026-12-01T00:00:00.000Z',
    lastReadAt: '2026-12-02T00:00:00.000Z',
    currentEpisodeNumber: 12,
    currentLanguage: 'ko',
    hasNewEpisodes: false,
    statusOverview: {
      fetchedEpisodes: 20,
      translatedEpisodes: 10,
      activeTranslations: 2,
      translatedByModel: [],
      orphanedEpisodes: 0,
    },
    ...overrides,
  };
}

describe('LibraryFilters & LibraryShelfGrid', () => {
  it('renders the pending filter pill with its count and active state', () => {
    render(
      <LibraryFilters
        counts={{ all: 10, reading: 3, new: 1, completed: 2, pending: 4 }}
        current="pending"
      />
    );

    const pendingLink = screen.getByRole('link', { name: '대기 4' });
    expect(pendingLink).toHaveAttribute('href', '/library?filter=pending');
    expect(pendingLink).toHaveAttribute('aria-current', 'page');
  });

  it('displays translation coverage, active translation pill, search, and sort on shelf cards', async () => {
    const items = [
      makeItem({
        novelId: '11111111-1111-4111-8111-111111111111',
        titleKo: '하늘의 성',
        authorName: '김작가',
        hasNewEpisodes: false,
      }),
      makeItem({
        novelId: '22222222-2222-4222-8222-222222222222',
        titleKo: '가을의 여행',
        titleJa: '秋の旅',
        authorName: '이작가',
        hasNewEpisodes: true,
        statusOverview: {
          fetchedEpisodes: 15,
          translatedEpisodes: 15,
          activeTranslations: 0,
          translatedByModel: [],
          orphanedEpisodes: 0,
        },
      }),
    ];

    render(
      <LibraryShelfGrid
        items={items}
        counts={{ all: 60, new: 2, completed: 4, pending: 0, reading: 0 }}
        page={1}
        totalPages={2}
        view={{ filter: 'all', query: '', sort: 'recent' }}
      />
    );

    expect(screen.getByText('번역 10/20')).toBeInTheDocument();
    expect(screen.getByText('번역 중 2')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('작품 정렬'), { target: { value: 'title' } });
    expect(replace).toHaveBeenCalledWith('/library?sort=title', { scroll: false });

    fireEvent.change(screen.getByPlaceholderText('제목 또는 작가 검색...'), {
      target: { value: '김작가' },
    });
    expect(screen.getByRole('link', { name: '완결 4' })).toHaveAttribute(
      'href',
      `/library?filter=completed&q=${encodeURIComponent('김작가')}&sort=title`
    );
    expect(screen.getByRole('link', { name: '다음' })).toHaveAttribute(
      'href',
      `/library?q=${encodeURIComponent('김작가')}&sort=title&page=2`
    );
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        `/library?q=${encodeURIComponent('김작가')}&sort=title`,
        { scroll: false }
      )
    );
  });
  it('cancels the pending search when a user follows a link before navigation resolves', () => {
    vi.useFakeTimers();
    replace.mockClear();
    try {
      render(
        <>
          <a href="/settings" onClick={(event) => event.preventDefault()}>
            Settings test link
          </a>
          <LibraryShelfGrid
            items={[makeItem()]}
            counts={{ all: 1, new: 0, completed: 0, pending: 0, reading: 0 }}
            view={{ filter: 'all', query: '', sort: 'recent' }}
            page={1}
            totalPages={1}
          />
        </>
      );
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'title' } });
      fireEvent.click(screen.getByRole('link', { name: 'Settings test link' }));
      vi.runAllTimers();
      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
