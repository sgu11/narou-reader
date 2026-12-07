// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ProfilesPage from '@/app/profiles/page';
import { ProfileSwitcher } from '@/components/profile-switcher';
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('shows a network failure when creating a profile and restores the submit button', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      if (init?.method === 'POST') throw new TypeError('offline');
      return Response.json({ profiles: [], activeProfileId: null });
    })
  );
  render(<ProfilesPage />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Example' } });
  fireEvent.click(screen.getByRole('button', { name: '프로필 만들기' }));
  expect(await screen.findByText(/프로필을 만들지 못했습니다/)).toBeVisible();
  expect(screen.getByRole('button', { name: '프로필 만들기' })).toBeEnabled();
});

it('keeps the active profile when switching to guest is rejected', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) =>
      init?.method === 'DELETE'
        ? new Response(null, { status: 503 })
        : Response.json({
            activeProfileId: 'one',
            profiles: [{ id: 'one', displayName: 'Example', isActive: true }],
          })
    )
  );
  render(<ProfileSwitcher />);
  const trigger = await screen.findByRole('button', { name: '프로필 전환' });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /게스트 사용/ }));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.getByText(/Example/)).toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
});
