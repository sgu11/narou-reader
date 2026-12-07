// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RankingPage from '@/app/ranking/page';
import { LocaleContext } from '@/lib/i18n/client';

const navigation = vi.hoisted(() => ({
  params: new URLSearchParams(),
  router: { replace: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.params,
  useRouter: () => navigation.router,
}));

afterEach(() => vi.unstubAllGlobals());

it.each(['unknown', '', '__proto__', 'all', 'sfw'])(
  'uses Syosetu for invalid scope "%s"',
  async (scope) => {
    navigation.params = new URLSearchParams({ scope });
    const fetchMock = vi.fn(async () => Response.json({ sections: [] }));
    vi.stubGlobal('fetch', fetchMock);

    render(<RankingPage />);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/ranking?scope=syosetu&period=daily'),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(screen.queryByRole('button', { name: /모든 소스|전체이용가/ })).not.toBeInTheDocument();
  }
);

it.each(['HTTP error', 'network error'])(
  'announces a registration %s with a retry prompt',
  async (kind) => {
    navigation.params = new URLSearchParams('scope=syosetu');
    const register = vi.fn(async () => {
      if (kind === 'network error') throw new Error('offline');
      return new Response(null, { status: 500 });
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/reading-preparation' && init?.method === 'POST') return register();
        if (url.startsWith('/api/reading-preparation')) return Response.json({});
        return Response.json({
          items: [
            {
              rank: 1,
              ncode: 'n1234ab',
              title: 'The Book',
              authorName: 'Author',
              novelId: null,
              sourceUrl: 'https://ncode.syosetu.com/n1234ab/',
            },
          ],
          titleTranslations: { 'The Book': 'The Book' },
        });
      })
    );

    render(
      <LocaleContext.Provider value="en">
        <RankingPage />
      </LocaleContext.Provider>
    );
    const action = await screen.findByRole('button', { name: 'Add to library' });
    fireEvent.click(action);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not register “The Book”. Please try again.'
    );
    expect(action).toBeEnabled();
    expect(register).toHaveBeenCalledOnce();
  }
);
