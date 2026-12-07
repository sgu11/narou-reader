import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  renameProfile: vi.fn(),
  deleteProfile: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/modules/identity/application/profiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/identity/application/profiles')>();
  return {
    ...actual,
    renameProfile: mocks.renameProfile,
    deleteProfile: mocks.deleteProfile,
  };
});

import { DELETE, PATCH } from '@/app/api/profiles/[profileId]/route';
import { ProfileNotFoundError } from '@/modules/identity/application/profiles';

const VALID_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('/api/profiles/[profileId]', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.rateLimit.mockResolvedValue(null);
  });

  it('rejects invalid UUIDs with 400 on PATCH and DELETE', async () => {
    const patchRes = await PATCH(
      new NextRequest('http://localhost/api/profiles/bad', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: 'New' }),
      }),
      { params: Promise.resolve({ profileId: 'not-a-uuid' }) }
    );
    expect(patchRes.status).toBe(400);

    const deleteRes = await DELETE(
      new NextRequest('http://localhost/api/profiles/bad', { method: 'DELETE' }),
      { params: Promise.resolve({ profileId: 'not-a-uuid' }) }
    );
    expect(deleteRes.status).toBe(400);
  });

  it('renames a profile and returns 200', async () => {
    mocks.renameProfile.mockResolvedValue({
      id: VALID_ID,
      displayName: 'Updated Name',
      createdAt: '2026-04-11T12:00:00.000Z',
      isActive: true,
    });

    const res = await PATCH(
      new NextRequest(`http://localhost/api/profiles/${VALID_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: '  Updated Name  ' }),
      }),
      { params: Promise.resolve({ profileId: VALID_ID }) }
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: VALID_ID, displayName: 'Updated Name' });
    expect(mocks.renameProfile).toHaveBeenCalledWith({
      profileId: VALID_ID,
      displayName: 'Updated Name',
    });
  });

  it('returns 404 when renaming or deleting an unknown profile', async () => {
    mocks.renameProfile.mockRejectedValue(new ProfileNotFoundError());
    mocks.deleteProfile.mockRejectedValue(new ProfileNotFoundError());

    const patchRes = await PATCH(
      new NextRequest(`http://localhost/api/profiles/${VALID_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'Ghost' }),
      }),
      { params: Promise.resolve({ profileId: VALID_ID }) }
    );
    expect(patchRes.status).toBe(404);

    const deleteRes = await DELETE(
      new NextRequest(`http://localhost/api/profiles/${VALID_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ profileId: VALID_ID }) }
    );
    expect(deleteRes.status).toBe(404);
  });

  it('deletes a profile and reports clearedActive', async () => {
    mocks.deleteProfile.mockResolvedValue({ deletedId: VALID_ID, clearedActive: true });

    const res = await DELETE(
      new NextRequest(`http://localhost/api/profiles/${VALID_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ profileId: VALID_ID }) }
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, deletedId: VALID_ID, clearedActive: true });
  });
});
