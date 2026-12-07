// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SWUpdateBanner } from '@/components/sw-update-banner';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SWUpdateBanner', () => {
  it('hides the update prompt while offline and attaches via serviceWorker.ready when initial registration is pending', async () => {
    const listeners = new Map<string, () => void>();
    const registration = {
      waiting: { postMessage: vi.fn() },
      installing: null,
      addEventListener: vi.fn((event: string, cb: () => void) => listeners.set(event, cb)),
      removeEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        getRegistration: vi.fn().mockResolvedValue(undefined),
        ready: Promise.resolve(registration),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const onlineGetter = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

    render(<SWUpdateBanner />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '새로고침' })).toBeInTheDocument();
    });

    onlineGetter.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '새로고침' })).not.toBeInTheDocument();
    });

    onlineGetter.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));
    const later = await screen.findByRole('button', { name: '나중에' });
    expect(screen.getByRole('status').parentElement).not.toHaveClass('fixed');
    fireEvent.click(later);
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(registration.waiting?.postMessage).not.toHaveBeenCalled();
  });
});
