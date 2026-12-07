// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SettingsPage from '@/app/settings/page';
import { settingsFormSchema } from '@/components/settings/settings-form-schema';

let currentSection = 'reading';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(`section=${currentSection}`),
}));

describe('settings form', () => {
  it('validates the canonical settings form schema', () => {
    expect(
      settingsFormSchema.parse({
        adultContentEnabled: true,
      })
    ).toEqual({
      adultContentEnabled: true,
    });
  });

  it('persists adult-content changes with the existing API payload', async () => {
    currentSection = 'reading';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/translation-settings') {
        return Response.json({});
      }
      if (url === '/api/settings' && !init) {
        return Response.json({
          locale: 'ko',
          adultContentEnabled: true,
        });
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SettingsPage />);

    const adultToggle = await screen.findByRole('checkbox');
    expect(adultToggle).toBeChecked();

    fireEvent.click(adultToggle);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/settings',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ adultContentEnabled: false }),
        })
      );
    });
  });

  it('renders the offline storage manager in the data section', async () => {
    currentSection = 'data';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}))
    );

    render(<SettingsPage />);

    expect(await screen.findByText(/오프라인 저장 관리|Offline downloads/)).toBeInTheDocument();
    expect(screen.getByText(/읽기 기록 동기화|Reading progress sync/)).toBeInTheDocument();
  });

  it('reloads active profile settings when profile-changed fires', async () => {
    currentSection = 'reading';
    let activeAdult = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/translation-settings') {
        return Response.json({});
      }
      if (url === '/api/settings') {
        return Response.json({
          locale: 'ko',
          adultContentEnabled: activeAdult,
        });
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SettingsPage />);

    const adultToggle = await screen.findByRole('checkbox');
    expect(adultToggle).toBeChecked();

    activeAdult = false;
    window.dispatchEvent(new Event('profile-changed'));

    await waitFor(() => {
      expect(adultToggle).not.toBeChecked();
    });
  });
});
