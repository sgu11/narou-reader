// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import NovelQualityPage from '@/app/novels/[novelId]/quality/page';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/i18n', async () => ({
  ...(await import('@/lib/i18n/dictionaries')),
  getLocale: async () => 'en',
}));
vi.mock('@/modules/catalog/application/get-novel', () => ({
  getNovelById: async () => ({ titleJa: '作品' }),
}));
vi.mock('@/modules/translation/application/quality-warnings-aggregation', () => ({
  getWarningSummary: async () => ({
    total: 9,
    bySeverity: { error: 2, warning: 3, info: 4 },
    byCode: [
      { code: 'POSSIBLE_LINE_OMISSION', severity: 'info', count: 1, lastSeenAt: null },
      { code: 'JAPANESE_PUNCTUATION_LEAK', severity: 'info', count: 3, lastSeenAt: null },
    ],
  }),
  listWarnings: async () => ({ items: [], nextOffset: null }),
}));

it('labels both warning types and toggles the active severity without duplicating card counts', async () => {
  const novelId = '7bdb1b03-5547-4630-a594-7ff7c41080ab';
  const path = `/novels/${novelId}/quality`;
  const code = 'JAPANESE_PUNCTUATION_LEAK';
  render(
    await NovelQualityPage({
      params: Promise.resolve({ novelId }),
      searchParams: Promise.resolve({ code, severity: 'info', offset: '50' }),
    })
  );
  expect(screen.getByText('Possible line omission')).toBeVisible();
  expect(screen.getByText('Remaining Japanese punctuation')).toBeVisible();
  const info = screen.getByRole('link', { name: '4 Info' });
  expect(info).toHaveAttribute('aria-current', 'page');
  expect(info).toHaveAttribute('href', `${path}?code=${code}`);
  expect(screen.getByRole('link', { name: '2 Errors' })).toHaveAttribute(
    'href',
    `${path}?code=${code}&severity=error`
  );
  expect(screen.getByRole('link', { name: '3 Warnings' })).toHaveAttribute(
    'href',
    `${path}?code=${code}&severity=warning`
  );
  expect(within(info).queryByText(/flags/)).toBeNull();
});
