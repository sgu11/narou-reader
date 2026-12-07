import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getGlossary: vi.fn(),
  updateGlossary: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('@/modules/translation/application/generate-glossary', () => ({
  getGlossary: mocks.getGlossary,
  updateGlossary: mocks.updateGlossary,
  estimateGlossaryInput: vi.fn(),
}));
vi.mock('@/modules/jobs/application/job-runs', () => ({
  getActiveJobByKindAndEntity: async () => null,
  getJobOwnerUserId: vi.fn(),
}));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => 'profile-1',
}));
vi.mock('@/modules/translation/application/glossary-session-guard', () => ({
  assertNoActiveGlossarySession: vi.fn(),
  GlossarySessionActiveError: class extends Error {},
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: async () => ({ acquired: true }),
}));

import { GET, POST, PUT } from '@/app/api/novels/[novelId]/glossary/route';

const novelId = '00000000-0000-4000-8000-000000000001';
const ctx = { params: Promise.resolve({ novelId }) };
const url = `http://localhost/api/novels/${novelId}/glossary`;

function request(method: string, body: unknown) {
  return new NextRequest(url, { method, body: JSON.stringify(body) });
}

describe('novel glossary route', () => {
  beforeEach(() => vi.clearAllMocks());

  it('serves over-limit legacy notes whole so they can be shortened', async () => {
    const glossary = '가'.repeat(2_001);
    mocks.getGlossary.mockResolvedValue({ glossary });

    const response = await GET(new NextRequest(url), ctx);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ glossary });
  });

  it('accepts a save at the limit and an explicit empty string to clear', async () => {
    const glossary = '가'.repeat(2_000);

    expect((await PUT(request('PUT', { glossary }), ctx)).status).toBe(200);
    expect((await PUT(request('PUT', { glossary: '' }), ctx)).status).toBe(200);
    expect(mocks.updateGlossary.mock.calls).toEqual([
      [novelId, glossary],
      [novelId, ''],
    ]);
  });

  it('rejects oversized or missing notes without writing', async () => {
    const response = await PUT(request('PUT', { glossary: '가'.repeat(2_001) }), ctx);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Translation notes must be at most 2000 characters',
    });
    expect((await PUT(request('PUT', null), ctx)).status).toBe(400);
    expect(mocks.updateGlossary).not.toHaveBeenCalled();
  });

  it('still queues corpus extraction using the server-selected default model', async () => {
    mocks.enqueue.mockResolvedValue({ id: 'job-1' });

    const response = await POST(request('POST', {}), ctx);

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ jobId: 'job-1' });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      'glossary.generate',
      { novelId, ownerUserId: 'profile-1', modelName: undefined },
      { entityType: 'novel', entityId: novelId }
    );
    expect(mocks.updateGlossary).not.toHaveBeenCalled();
  });
});
