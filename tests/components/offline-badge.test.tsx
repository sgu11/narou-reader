// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OfflineBadge } from '@/components/offline-badge';
import { LocaleContext } from '@/lib/i18n/client';

vi.mock('@/lib/offline/use-offline-status', () => ({
  useOfflineSummary: () => ({ episodeCount: 2, novelCount: 1, pendingProgressCount: 1 }),
}));

it.each([false, true])(
  'anchors the offline badge and its details on the left (saved reader: %s)',
  (savedReader) => {
    render(
      <LocaleContext.Provider value="en">
        <OfflineBadge savedReader={savedReader} />
      </LocaleContext.Provider>
    );
    const trigger = screen.getByRole('button', { name: /pending sync/i });
    expect(trigger.parentElement).toHaveClass('left-3', 'bottom-3', 'items-start');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/reading progress.*pending/i).closest('.absolute')).toHaveClass(
      'bottom-full'
    );
  }
);
