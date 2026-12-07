import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  rateLimit: vi.fn(),
  resolveUserId: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: mocks.resolveUserId,
}));

import { PUT } from '@/app/api/settings/route';

describe('PUT /api/settings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.rateLimit.mockResolvedValue(null);
    mocks.resolveUserId.mockResolvedValue('user-1');
  });

  it.each(['null', '[]', '"ko"', '123'])(
    'returns 400 when request body is non-object JSON (%s)',
    async (rawBody) => {
      const res = await PUT(
        new NextRequest('http://localhost/api/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: rawBody,
        })
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid JSON body' });
    }
  );

  it('rejects invalid locale or adultContentEnabled values with 400', async () => {
    const res = await PUT(
      new NextRequest('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: 'ja', adultContentEnabled: 'yes' }),
      })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Validation failed',
      invalidFields: ['locale', 'adultContentEnabled'],
    });
  });

  it('persists valid locale and adultContentEnabled fields', async () => {
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    mocks.getDb.mockReturnValue({
      update: () => ({ set: () => ({ where: updateWhere }) }),
      insert: () => ({ values: () => ({ onConflictDoUpdate }) }),
    });

    const res = await PUT(
      new NextRequest('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: 'en', adultContentEnabled: false }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(updateWhere).toHaveBeenCalledTimes(1);
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
  });
});
