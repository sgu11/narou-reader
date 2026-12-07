// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ArchivedEpisodes } from '@/components/novel/archived-episodes';

const { locale } = vi.hoisted(() => ({ locale: vi.fn() }));
vi.mock('@/lib/i18n', async () => ({
  ...(await import('@/lib/i18n/dictionaries')),
  getLocale: locale,
}));
vi.mock('@/modules/translation/application/translation-archive', () => ({
  ARCHIVE_PAGE_SIZE: 20,
  getArchivedEpisodes: async () => [
    { id: 'ep1', number: 1, title: '最初', titleKo: '첫 회차', edition: 'ed1', alternative: 'ed2' },
    { id: 'ep2', number: 2, title: '次章', titleKo: null, edition: 'ed3', alternative: null },
  ],
}));

afterEach(cleanup);

it('shows the cached Korean title in KO and individual missing titles in Japanese', async () => {
  locale.mockResolvedValue('ko');
  render(await ArchivedEpisodes({ novelId: 'novel', model: 'worker', page: 1 }));
  expect(screen.getByText('첫 회차')).toHaveAttribute('lang', 'ko');
  expect(screen.getByText('次章')).toHaveAttribute('lang', 'ja');
  expect(screen.getByRole('link', { name: /첫 회차/ })).toHaveAttribute(
    'href',
    '/reader/ep1?primary=ed1&review=editions'
  );
  expect(screen.queryByText('最初')).toBeNull();
});

it('shows Japanese titles in other UI locales', async () => {
  locale.mockResolvedValue('en');
  render(await ArchivedEpisodes({ novelId: 'novel', model: 'worker', page: 1 }));
  expect(screen.getByText('最初')).toHaveAttribute('lang', 'ja');
  expect(screen.queryByText('첫 회차')).toBeNull();
});
