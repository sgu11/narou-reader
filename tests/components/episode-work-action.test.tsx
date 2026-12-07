// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { EpisodeWorkAction } from '@/components/episode-work-action';
import { EpisodeListRow } from '@/components/episode-list-row';
import { LocaleContext } from '@/lib/i18n/client';
import type { EpisodeListItem } from '@/modules/catalog/api/schemas';

const episode: EpisodeListItem = {
  id: 'e',
  episodeNumber: 4,
  titleJa: '四',
  titleKo: null,
  fetchStatus: 'pending',
  hasTranslation: false,
  translationStatus: null,
  translationModel: null,
  paragraphShortfall: null,
  publishedAt: null,
};
it('collects a missing original, admits translation for a fetched episode and removes the action for scheduled work', async () => {
  const fetchMock = vi.fn(async () => Response.json({ status: 'fetched' }));
  vi.stubGlobal('fetch', fetchMock);
  const changed = vi.fn(async () => {});
  const view = (ep: EpisodeListItem) => (
    <LocaleContext.Provider value="en">
      <EpisodeWorkAction episode={ep} novelId="n" onChanged={changed} />
    </LocaleContext.Provider>
  );
  const { rerender } = render(view(episode));
  fireEvent.click(screen.getByRole('button', { name: 'Get original for episode 4' }));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith('/api/novels/n/episodes/e/collect', { method: 'POST' });
  rerender(view({ ...episode, fetchStatus: 'fetched' }));
  fireEvent.click(screen.getByRole('button', { name: 'Translate episode 4' }));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect(fetchMock).toHaveBeenLastCalledWith(
    '/api/translations/episodes/e/request',
    expect.objectContaining({ body: JSON.stringify({ onlyIfMissing: true }) })
  );
  rerender(view({ ...episode, fetchStatus: 'fetched', translationWorkStatus: 'queued' }));
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps workbench edits and downloads available without per-chapter residue tools', () => {
  render(
    <LocaleContext.Provider value="en">
      <EpisodeListRow
        episode={{
          ...episode,
          fetchStatus: 'fetched',
          hasTranslation: true,
          translationStatus: 'available',
        }}
        novelId="n"
        readingOnly={false}
        readingHref="/reader/e"
        reviewHref="/reader/e?review=workbench"
        virtualized={false}
        onEditTitle={() => {}}
      />
    </LocaleContext.Provider>
  );
  expect(screen.getByRole('link')).toHaveAttribute('href', '/reader/e');
  expect(screen.getByRole('button', { name: 'Download for offline reading' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /inspect remaining Japanese/i })).toBeNull();
});

it('shows visible feedback when an episode is already scheduled in an active session', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ code: 'already_scheduled' }, { status: 409 }))
  );
  const changed = vi.fn(async () => {});
  render(
    <LocaleContext.Provider value="en">
      <EpisodeWorkAction
        episode={{ ...episode, fetchStatus: 'fetched' }}
        novelId="n"
        onChanged={changed}
      />
    </LocaleContext.Provider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Translate episode 4' }));
  expect(await screen.findByText('Already scheduled in an active session.')).toBeVisible();
  expect(changed).toHaveBeenCalledTimes(1);
});
