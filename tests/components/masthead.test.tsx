// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryProvider } from '@/components/query-provider';
import { Masthead } from '@/components/masthead';
import { LocaleContext } from '@/lib/i18n/client';

let mockPathname = '/library';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ refresh: vi.fn() }),
}));

function renderMasthead(locale: 'en' | 'ko' = 'en') {
  return render(
    <LocaleContext.Provider value={locale}>
      <QueryProvider>
        <Masthead />
      </QueryProvider>
    </LocaleContext.Provider>
  );
}

beforeEach(() => {
  mockPathname = '/library';
  vi.unstubAllGlobals();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) =>
      Response.json(
        String(url).includes('/translations/queue')
          ? { remainingEpisodes: 2, total: 1, stalled: 0 }
          : { activeProfileId: null, profile: null }
      )
    )
  );
});

describe('Masthead', () => {
  it('renders a single-row, locale-driven nav without ops chrome', () => {
    renderMasthead('en');

    expect(screen.getByRole('link', { name: 'Library' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'MQM review' })).not.toBeInTheDocument();

    expect(screen.queryByText(/jobs/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/rev /i)).not.toBeInTheDocument();
    expect(screen.queryByText(/자동 번역/)).not.toBeInTheDocument();
  });

  it('links the remaining chapter count to the shared queue', async () => {
    mockPathname = '/queue';
    renderMasthead('ko');
    expect(await screen.findByRole('link', { name: '번역 대기열 · 남은 2화' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('marks the active route with aria-current', () => {
    renderMasthead('en');
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Ranking' })).not.toHaveAttribute('aria-current');
  });

  it('switches nav labels with the locale', () => {
    renderMasthead('ko');
    expect(screen.getByRole('link', { name: '서재' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '홈' })).not.toBeInTheDocument();
  });

  it('shows the brand wordmark linking home', () => {
    renderMasthead('en');
    const brand = screen.getByRole('link', { name: 'Narou Reader' });
    expect(brand).toHaveAttribute('href', '/');
  });

  it('hides global chrome on reader routes for a distraction-free canvas', () => {
    mockPathname = '/reader/abc-123';
    const { container } = renderMasthead('ko');
    expect(container.firstChild).toBeNull();
  });

  it('renders a v2 switch link mapped to the current route', () => {
    mockPathname = '/ranking';
    renderMasthead('ko');
    expect(screen.getByRole('link', { name: 'v2로 전환' })).toHaveAttribute('href', '/v2/ranking');
  });
});
