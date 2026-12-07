// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProfilesPage from '@/app/profiles/page';
import { ProfileSwitcher } from '@/components/profile-switcher';

const refresh = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

beforeEach(() => {
  refresh.mockClear();
  vi.unstubAllGlobals();
});

describe('profile creation, rename, and delete', () => {
  it('trims profile names and keeps guest import behavior', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/profiles' && init?.method === 'POST') {
        return Response.json({ ok: true });
      }
      if (url === '/api/profiles') {
        return Response.json({ activeProfileId: null, profiles: [] });
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ProfilesPage />);

    const nameInput = await screen.findByRole('textbox', {
      name: /profile.namePlaceholder|프로필 이름|name/i,
    });
    fireEvent.change(nameInput, { target: { value: '  Family Shelf  ' } });
    fireEvent.submit(nameInput.closest('form')!);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/profiles',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            displayName: 'Family Shelf',
            importGuestData: true,
          }),
        })
      );
    });
  });

  it('does not submit an empty trimmed profile name', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => Response.json({ activeProfileId: null, profiles: [] })
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<ProfilesPage />);

    const nameInput = await screen.findByRole('textbox', {
      name: /profile.namePlaceholder|프로필 이름|name/i,
    });
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.submit(nameInput.closest('form')!);

    await waitFor(() => {
      expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true');
    });
    expect(screen.getByText('프로필 이름을 입력해 주세요.')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) => String(input) === '/api/profiles' && init?.method === 'POST'
      )
    ).toHaveLength(0);
  });

  it('renders the localized required-name error for an empty submit', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => Response.json({ activeProfileId: null, profiles: [] })
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<ProfilesPage />);

    const nameInput = await screen.findByRole('textbox', {
      name: /profile.namePlaceholder|프로필 이름|name/i,
    });
    fireEvent.submit(nameInput.closest('form')!);

    await waitFor(() => {
      expect(screen.getByText('프로필 이름을 입력해 주세요.')).toBeInTheDocument();
    });
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) => String(input) === '/api/profiles' && init?.method === 'POST'
      )
    ).toHaveLength(0);
  });

  it.each([true, false])(
    'renames and deletes a profile (currently selected: %s)',
    async (active) => {
      const profileId = '550e8400-e29b-41d4-a716-446655440000';
      let displayName = 'Mom';
      let exists = true;
      const activeChanged = vi.fn();
      const listChanged = vi.fn();
      window.addEventListener('profile-changed', activeChanged);
      window.addEventListener('profiles-updated', listChanged);

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `/api/profiles/${profileId}` && init?.method === 'PATCH') {
          displayName = JSON.parse(String(init.body)).displayName;
          return Response.json({
            id: profileId,
            displayName,
            createdAt: '2026-04-11T12:00:00.000Z',
            isActive: active,
          });
        }
        if (url === `/api/profiles/${profileId}` && init?.method === 'DELETE') {
          exists = false;
          return Response.json({ ok: true, deletedId: profileId, clearedActive: active });
        }
        return Response.json({
          activeProfileId: exists && active ? profileId : null,
          profiles: exists
            ? [
                {
                  id: profileId,
                  displayName,
                  createdAt: '2026-04-11T12:00:00.000Z',
                  isActive: active,
                },
              ]
            : [],
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      render(<ProfilesPage />);

      expect(await screen.findByText('Mom')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이름 변경' }));
      const renameInput = screen.getByRole('textbox', { name: '새 프로필 이름' });
      fireEvent.change(renameInput, { target: { value: 'Mom & Dad' } });
      fireEvent.click(screen.getByRole('button', { name: '저장' }));

      expect(await screen.findByText('Mom & Dad')).toBeInTheDocument();
      expect(activeChanged).not.toHaveBeenCalled();
      expect(listChanged).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/profiles/${profileId}`,
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ displayName: 'Mom & Dad' }),
        })
      );

      fireEvent.click(screen.getByRole('button', { name: '삭제' }));
      const dialog = await screen.findByRole('dialog');
      const confirmBtn = dialog.querySelectorAll('button')[1]!;
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(`/api/profiles/${profileId}`, {
          method: 'DELETE',
        });
      });
      await waitFor(() => expect(screen.queryByText('Mom & Dad')).not.toBeInTheDocument());
      expect(activeChanged).toHaveBeenCalledTimes(active ? 1 : 0);
      expect(listChanged).toHaveBeenCalledTimes(active ? 1 : 2);
      window.removeEventListener('profile-changed', activeChanged);
      window.removeEventListener('profiles-updated', listChanged);
    }
  );
});

describe('ProfileSwitcher', () => {
  it('switches between household profiles and guest in 1 click from the dropdown', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/profiles/active' && init?.method === 'PUT') {
        return Response.json({ id: 'profile-2', displayName: 'Dad', isActive: true });
      }
      if (url === '/api/profiles/active' && init?.method === 'DELETE') {
        return Response.json({ ok: true });
      }
      return Response.json({
        activeProfileId: 'profile-1',
        profiles: [
          { id: 'profile-1', displayName: 'Family Shelf', isActive: true },
          { id: 'profile-2', displayName: 'Dad', isActive: false },
        ],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ProfileSwitcher />);

    const trigger = await screen.findByRole('button', { name: /프로필 전환|Switch profile/i });
    expect(trigger).toHaveTextContent('Family Shelf');

    fireEvent.keyDown(trigger, { key: 'Enter' });
    const dadItem = await screen.findByRole('menuitem', { name: /Dad/ });
    fireEvent.click(dadItem);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/profiles/active',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ profileId: 'profile-2' }),
        })
      );
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(trigger, { key: 'Enter' });
    const guestItem = await screen.findByRole('menuitem', { name: /게스트 사용|Use guest/i });
    fireEvent.click(guestItem);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/profiles/active', {
        method: 'DELETE',
      });
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
