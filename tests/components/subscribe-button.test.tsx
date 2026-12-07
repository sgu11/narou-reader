// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryProvider } from '@/components/query-provider';
import { SubscribeButton } from '@/components/subscribe-button';
import { LocaleContext } from '@/lib/i18n/client';

const refresh = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

function renderButton(initialSubscribed = false) {
  return render(
    <LocaleContext.Provider value="en">
      <QueryProvider>
        <SubscribeButton novelId="novel-1" initialSubscribed={initialSubscribed} />
      </QueryProvider>
    </LocaleContext.Provider>
  );
}

beforeEach(() => {
  refresh.mockClear();
  vi.unstubAllGlobals();
});

describe('SubscribeButton', () => {
  it('subscribes with optimistic button state and refreshes after success', async () => {
    const fetchMock = vi.fn(async () => Response.json({ isNew: true }));
    vi.stubGlobal('fetch', fetchMock);

    renderButton(false);

    fireEvent.click(screen.getByRole('button', { name: 'Add to shared library' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/library/novel-1/subscribe',
        expect.objectContaining({ method: 'POST' })
      );
    });
    expect(
      await screen.findByRole('button', { name: 'Remove from shared library' })
    ).toBeInTheDocument();
    expect(screen.getByText('In the shared library')).toBeInTheDocument();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('unsubscribes with the DELETE endpoint', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    renderButton(true);

    const remove = screen.getByRole('button', { name: 'Remove from shared library' });
    expect(remove).toHaveAccessibleDescription('Adding or removing a novel affects every profile.');
    fireEvent.click(remove);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/library/novel-1/subscribe',
        expect.objectContaining({ method: 'DELETE' })
      );
    });
    expect(
      await screen.findByRole('button', { name: 'Add to shared library' })
    ).toBeInTheDocument();
  });

  it('rolls optimistic state back when the mutation fails', async () => {
    const fetchMock = vi.fn(async () => Response.json({ error: 'failed' }, { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    renderButton(false);

    fireEvent.click(screen.getByRole('button', { name: 'Add to shared library' }));

    expect(
      await screen.findByRole('button', { name: 'Add to shared library' })
    ).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('syncs its displayed state when the server prop changes after refresh', () => {
    const view = render(
      <LocaleContext.Provider value="en">
        <QueryProvider>
          <SubscribeButton novelId="novel-1" initialSubscribed={false} />
        </QueryProvider>
      </LocaleContext.Provider>
    );

    expect(screen.getByRole('button', { name: 'Add to shared library' })).toBeInTheDocument();

    view.rerender(
      <LocaleContext.Provider value="en">
        <QueryProvider>
          <SubscribeButton novelId="novel-1" initialSubscribed={true} />
        </QueryProvider>
      </LocaleContext.Provider>
    );

    expect(screen.getByRole('button', { name: 'Remove from shared library' })).toBeInTheDocument();
  });
});
