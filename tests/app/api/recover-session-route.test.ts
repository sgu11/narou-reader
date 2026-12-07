import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rateLimit: vi.fn(),
  recoverStalledSession: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/modules/translation/application/recover-stalled-session', () => ({
  recoverStalledSession: mocks.recoverStalledSession,
}));

import { POST } from '@/app/api/translations/queue/sessions/[sessionId]/recover/route';

describe('POST /api/translations/queue/sessions/[sessionId]/recover', () => {
  beforeEach(() => {
    mocks.rateLimit.mockReset();
    mocks.recoverStalledSession.mockReset();
    mocks.rateLimit.mockResolvedValue(null);
  });

  it('rejects invalid session IDs with 400', async () => {
    const res = await POST(
      new NextRequest('http://localhost/api/translations/queue/sessions/not-a-uuid/recover', {
        method: 'POST',
      }),
      { params: Promise.resolve({ sessionId: 'not-a-uuid' }) }
    );
    expect(res.status).toBe(400);
    expect(mocks.recoverStalledSession).not.toHaveBeenCalled();
  });

  it('returns 404 when the session does not exist', async () => {
    const sessionId = randomUUID();
    mocks.recoverStalledSession.mockResolvedValue({ status: 'not_found', remaining: 0 });
    const res = await POST(
      new NextRequest(`http://localhost/api/translations/queue/sessions/${sessionId}/recover`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ sessionId }) }
    );
    expect(res.status).toBe(404);
  });

  it('returns 202 when a stalled session is atomically resumed', async () => {
    const sessionId = randomUUID();
    mocks.recoverStalledSession.mockResolvedValue({ status: 'resumed', remaining: 4 });
    const res = await POST(
      new NextRequest(`http://localhost/api/translations/queue/sessions/${sessionId}/recover`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ sessionId }) }
    );
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ status: 'resumed', remaining: 4 });
  });

  it.each(['not_stalled', 'closed_empty'] as const)(
    'returns 200 when recovery reports %s',
    async (status) => {
      const sessionId = randomUUID();
      mocks.recoverStalledSession.mockResolvedValue({ status, remaining: 0 });
      const res = await POST(
        new NextRequest(`http://localhost/api/translations/queue/sessions/${sessionId}/recover`, {
          method: 'POST',
        }),
        { params: Promise.resolve({ sessionId }) }
      );
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ status, remaining: 0 });
    }
  );
});
