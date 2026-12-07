// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import Link from 'next/link';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EpisodeList } from '@/components/episode-list';
import { EpisodeDownloadMenu } from '@/components/episode-list-controls';
import { LocaleContext } from '@/lib/i18n/client';

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}));
const routeState = vi.hoisted(() => ({
  search: '',
}));
const virtualizer = vi.hoisted(() => ({
  measureElement: vi.fn(),
  scrollToIndex: vi.fn(),
  useWindowVirtualizer: vi.fn(({ count }: { count: number }) => ({
    getTotalSize: () => count * 92,
    getVirtualItems: () =>
      Array.from({ length: Math.min(12, count) }, (_, index) => ({
        index,
        key: `virtual-${index}`,
        start: index * 92,
        size: 92,
        end: (index + 1) * 92,
      })),
    measureElement: virtualizer.measureElement,
    scrollToIndex: virtualizer.scrollToIndex,
  })),
}));

vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  };
  const snapshot = () => routeState.search || window.location.search;
  return {
    useRouter: () => navigation,
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, snapshot)),
  };
});

vi.mock('@tanstack/react-virtual', () => ({
  useWindowVirtualizer: virtualizer.useWindowVirtualizer,
}));

vi.mock('@/components/offline-download-button', () => ({
  OfflineDownloadButton: ({ presentation }: { presentation?: 'toolbar' | 'menuItem' }) =>
    presentation === 'menuItem' ? (
      <div role="menuitem">Download for offline reading</div>
    ) : (
      <button type="button" aria-label="Download for offline reading">
        Download
      </button>
    ),
}));

type Episode = Parameters<typeof EpisodeList>[0]['initialEpisodes'][number];

function episode(index: number, overrides: Partial<Episode> = {}): Episode {
  return {
    id: `episode-${index}`,
    episodeNumber: index,
    titleJa: `Episode ${index}`,
    titleKo: null,
    fetchStatus: 'fetched',
    hasTranslation: false,
    translationStatus: null,
    translationModel: null,
    paragraphShortfall: null,
    translationProgressPercent: null,
    publishedAt: null,
    ...overrides,
  };
}

function renderList(count: number) {
  return render(
    <LocaleContext.Provider value="en">
      <EpisodeList
        novelId="novel-1"
        initialEpisodes={Array.from({ length: count }, (_, index) => episode(index + 1))}
        totalCount={count}
      />
    </LocaleContext.Provider>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  routeState.search = '';
  window.history.replaceState(null, '', '/novels/novel-1');
  const pushState = window.history.pushState.bind(window.history);
  vi.spyOn(window.history, 'pushState').mockImplementation((state, unused, url) => {
    pushState(state, unused, url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  navigation.push.mockClear();
  navigation.replace.mockClear();
  virtualizer.measureElement.mockClear();
  virtualizer.scrollToIndex.mockClear();
  virtualizer.useWindowVirtualizer.mockClear();
  window.scrollTo = vi.fn();
});

it('shows the quality link in the normal toolbar and limits the quality filter to actionable editions and shortfalls', () => {
  const entries = [
    episode(1, { latestTranslationId: 'e1' }),
    episode(2, { latestTranslationId: 'e2' }),
    episode(3, { paragraphShortfall: { sourceParagraphs: 2, translatedParagraphs: 1 } }),
    episode(4, { latestTranslationId: 'new-edition' }),
  ];
  render(
    <LocaleContext.Provider value="en">
      <EpisodeList
        novelId="novel-1"
        initialEpisodes={entries}
        totalCount={entries.length}
        workspace
        qualityFlags={[
          { episodeId: entries[0].id, editionId: 'e1', hasActionableWarning: true },
          { episodeId: entries[1].id, editionId: 'e2', hasActionableWarning: false },
          { episodeId: entries[3].id, editionId: 'old-edition', hasActionableWarning: true },
        ]}
      />
    </LocaleContext.Provider>
  );
  expect(screen.getByRole('link', { name: 'Translation quality' })).toHaveAttribute(
    'href',
    '/novels/novel-1/quality'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Quality check 2' }));
  expect(screen.getByText('Episode 1')).toBeInTheDocument();
  expect(screen.getByText('Episode 3')).toBeInTheDocument();
  expect(screen.queryByText('Episode 2')).toBeNull();
  expect(screen.queryByText('Episode 4')).toBeNull();
});

it('toggles the download preference through the menu checkbox without closing the menu', async () => {
  const chapters = [episode(1)];
  const download = vi.fn();
  render(
    <LocaleContext.Provider value="en">
      <EpisodeDownloadMenu
        pageEpisodes={chapters}
        translatedEpisodes={[]}
        fetchedEpisodes={chapters}
        busy={false}
        onDownload={download}
      />
    </LocaleContext.Provider>
  );
  fireEvent.keyDown(screen.getByRole('button', { name: /save offline/i }), { key: 'ArrowDown' });
  const option = await screen.findByRole('menuitemcheckbox', { name: /skip saved/i });
  expect(option).toHaveAttribute('aria-checked', 'true');
  fireEvent.keyDown(option, { key: ' ' });
  expect(option).toHaveAttribute('aria-checked', 'false');
  fireEvent.click(screen.getByRole('menuitem', { name: /current page/i }));
  expect(download).toHaveBeenCalledWith(chapters, { skipSaved: false });
});

describe('EpisodeList virtualization', () => {
  it('keeps small episode lists on the normal DOM path', () => {
    const { container } = renderList(79);

    expect(container.querySelector('[data-virtual-list]')).not.toBeInTheDocument();
    expect(virtualizer.useWindowVirtualizer).not.toHaveBeenCalled();
    expect(screen.getAllByRole('link')).toHaveLength(79);
    expect(screen.getByRole('link', { name: /Episode 79/ })).toHaveAttribute(
      'href',
      '/reader/episode-79'
    );
  });

  it('virtualizes long episode lists while preserving normal reader anchors', () => {
    const { container } = renderList(100);
    const links = screen.getAllByRole('link');

    expect(container.querySelector('[data-virtual-list]')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-virtual-item]').length).toBeGreaterThan(0);
    expect(links).toHaveLength(12);
    for (const link of links) {
      expect(link).toHaveAttribute('href', expect.stringMatching(/^\/reader\/episode-\d+$/));
    }
  });

  it('shows Korean episode titles first with Japanese as the secondary line', () => {
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[
            episode(1, {
              titleJa: '思い出の雌奴隷',
              titleKo: '추억의 암노예',
            }),
          ]}
          totalCount={1}
        />
      </LocaleContext.Provider>
    );

    const link = screen.getByRole('link', { name: /추억의 암노예/ });
    const titleKo = screen.getByText('추억의 암노예');
    const titleJa = screen.getByText('思い出の雌奴隷');

    expect(link).toHaveTextContent(/추억의 암노예[\s\S]*思い出の雌奴隷/);
    expect(titleKo).toHaveClass('text-sm');
    expect(titleJa).toHaveClass('text-xs');
    expect(titleJa).toHaveClass('text-muted/60');
  });

  it('does not show an active item ring before the virtual list is focused', () => {
    const { container } = renderList(100);
    const firstItem = container.querySelector('[data-index="0"]');

    expect(container.querySelector('[data-virtual-item][data-active]')).not.toBeInTheDocument();
    expect(firstItem).not.toHaveClass('ring-2');
    expect(firstItem).not.toHaveClass('ring-accent');
  });

  it('follows page changes from the URL after the list is already mounted', () => {
    const episodes = Array.from({ length: 200 }, (_, index) => episode(index + 1));
    const view = render(
      <LocaleContext.Provider value="en">
        <EpisodeList novelId="novel-1" initialEpisodes={episodes} totalCount={episodes.length} />
      </LocaleContext.Provider>
    );

    expect(document.querySelector('a[href="/reader/episode-1"]')).toBeInTheDocument();

    routeState.search = 'page=2';
    view.rerender(
      <LocaleContext.Provider value="en">
        <EpisodeList novelId="novel-1" initialEpisodes={episodes} totalCount={episodes.length} />
      </LocaleContext.Provider>
    );

    expect(document.querySelector('a[href="/reader/episode-101"]')).toBeInTheDocument();
  });

  it('leaves nested controls in charge of their own keyboard events', () => {
    renderList(100);
    const nested = screen.getAllByRole('link')[1];
    fireEvent.keyDown(nested, { key: 'Enter' });
    fireEvent.keyDown(nested, { key: 'ArrowDown' });
    expect(navigation.push).not.toHaveBeenCalled();
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
  });

  it('supports keyboard navigation and activation in the virtualized list', () => {
    const { container } = renderList(100);
    const list = container.querySelector('[data-virtual-list]');
    if (!(list instanceof HTMLElement)) throw new Error('Virtual list not found');

    fireEvent.focus(list);
    expect(container.querySelector('[data-active=""]')).toHaveTextContent('Episode 1');
    expect(container.querySelector('[data-active=""]')).toHaveClass('ring-accent');

    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });

    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(1, { align: 'auto' });
    expect(navigation.push).toHaveBeenCalledWith('/reader/episode-2');
  });

  it('handles virtual list keyboard paging keys and space activation', () => {
    const { container } = renderList(100);
    const list = container.querySelector('[data-virtual-list]');
    if (!(list instanceof HTMLElement)) throw new Error('Virtual list not found');

    fireEvent.keyDown(list, { key: 'End' });
    fireEvent.keyDown(list, { key: 'PageDown' });
    fireEvent.keyDown(list, { key: 'PageUp' });
    fireEvent.keyDown(list, { key: 'Home' });
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    fireEvent.keyDown(list, { key: ' ' });

    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(99, { align: 'auto' });
    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(89, { align: 'auto' });
    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(0, { align: 'auto' });
    expect(navigation.push).toHaveBeenCalledWith('/reader/episode-1');
  });

  it('does not activate a disabled virtual episode', () => {
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[
            episode(1, { fetchStatus: 'pending' }),
            ...Array.from({ length: 99 }, (_, index) => episode(index + 2)),
          ]}
          totalCount={100}
        />
      </LocaleContext.Provider>
    );
    const list = document.querySelector('[data-virtual-list]');
    if (!(list instanceof HTMLElement)) throw new Error('Virtual list not found');

    fireEvent.keyDown(list, { key: 'Enter' });

    expect(navigation.push).not.toHaveBeenCalled();
  });

  it('skips disabled virtual episodes during keyboard navigation', () => {
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[
            episode(1),
            episode(2, { fetchStatus: 'pending' }),
            ...Array.from({ length: 98 }, (_, index) => episode(index + 3)),
          ]}
          totalCount={100}
        />
      </LocaleContext.Provider>
    );
    const list = document.querySelector('[data-virtual-list]');
    if (!(list instanceof HTMLElement)) throw new Error('Virtual list not found');

    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });

    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(2, { align: 'auto' });
    expect(navigation.push).toHaveBeenCalledWith('/reader/episode-3');
  });

  it('exposes virtual item position and list size to assistive technology', () => {
    const { container } = renderList(100);

    expect(container.querySelector('[data-index="0"]')).toHaveAttribute('aria-posinset', '1');
    expect(container.querySelector('[data-index="0"]')).toHaveAttribute('aria-setsize', '100');
  });

  it('filters the episode workspace from toolbar status controls', () => {
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[
            episode(1, { titleKo: 'Ready title' }),
            episode(2, { fetchStatus: 'pending' }),
            episode(3, {
              titleKo: 'Translated title',
              translationStatus: 'available',
              hasTranslation: true,
              translationModel: 'google/gemini-2.5-pro',
            }),
            episode(4, { translationStatus: 'queued' }),
          ]}
          totalCount={4}
        />
      </LocaleContext.Provider>
    );

    fireEvent.click(screen.getByRole('button', { name: /^translated\b/i }));

    expect(document.querySelector('a[href="/reader/episode-3"]')).toBeInTheDocument();
    expect(document.querySelector('a[href="/reader/episode-1"]')).not.toBeInTheDocument();
    expect(screen.getByText('Translated title')).toBeInTheDocument();
    expect(screen.queryByText('Ready title')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^untranslated\b/i }));
    expect(screen.getByText('Ready title')).toBeVisible();
    expect(screen.queryByText('Translated title')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^all/i }));

    expect(document.querySelector('a[href="/reader/episode-1"]')).toBeInTheDocument();
  });

  it('shows episode row actions as standalone buttons', () => {
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[
            episode(1, {
              titleKo: 'Translated title',
              translationStatus: 'available',
              hasTranslation: true,
              translationModel: 'openrouter/test-model',
            }),
          ]}
          totalCount={1}
        />
      </LocaleContext.Provider>
    );

    expect(screen.queryByRole('button', { name: /episode 1 actions/i })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /download for offline reading/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /edit korean title/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /edit korean title/i }));
    expect(navigation.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/korean title/i)).toBeInTheDocument();
  });

  it('shows quality status in the workbench episode toolbar', () => {
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[episode(1)]}
          totalCount={1}
          toolbarStatus={<Link href="/novels/novel-1/quality">Quality 2 warnings</Link>}
        />
      </LocaleContext.Provider>
    );

    const toolbar = screen.getByRole('toolbar', { name: /episode list controls/i });

    expect(within(toolbar).getByRole('link', { name: /quality 2 warnings/i })).toHaveAttribute(
      'href',
      '/novels/novel-1/quality'
    );
  });

  it('groups batch offline actions and downloads only the chosen range', async () => {
    const onBatchDownload = vi.fn();
    render(
      <LocaleContext.Provider value="en">
        <EpisodeList
          novelId="novel-1"
          initialEpisodes={[
            episode(1),
            episode(2, {
              titleKo: 'Translated title',
              translationStatus: 'available',
              hasTranslation: true,
            }),
            episode(3, { fetchStatus: 'pending' }),
          ]}
          totalCount={3}
          onBatchDownload={onBatchDownload}
        />
      </LocaleContext.Provider>
    );

    const menuButton = screen.getByRole('button', { name: 'Save offline' });
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    fireEvent.keyDown(menuButton, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Current page (2)' })).toBeInTheDocument();
    expect(
      within(menu).getByRole('menuitem', { name: 'All collected episodes (2)' })
    ).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Translated episodes (1)' }));

    expect(onBatchDownload).toHaveBeenCalledTimes(1);
    expect(onBatchDownload.mock.calls[0][0]).toHaveLength(1);
    expect(onBatchDownload.mock.calls[0][0][0].id).toBe('episode-2');
  });

  it('keeps Korean available while the newest work has failed', () => {
    const props = {
      novelId: 'novel-1',
      initialEpisodes: [
        episode(1, {
          hasTranslation: true,
          translationStatus: 'available',
          translationWorkStatus: 'failed',
        }),
      ],
      totalCount: 1,
    };
    const { rerender } = render(
      <LocaleContext.Provider value="en">
        <EpisodeList {...props} />
      </LocaleContext.Provider>
    );
    expect(screen.getByRole('link', { name: /Episode 1/ })).toBeInTheDocument();
    expect(screen.getByText('KO')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();

    rerender(
      <LocaleContext.Provider value="en">
        <EpisodeList {...props} readingOnly />
      </LocaleContext.Provider>
    );
    expect(screen.queryByText('KO')).not.toBeInTheDocument();
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit korean title/i })).not.toBeInTheDocument();
  });
});
