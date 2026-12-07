import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST as cleanup } from '@/app/api/novels/[novelId]/quality/cleanup-punctuation/route';
import { POST as repair } from '@/app/api/novels/[novelId]/quality/repair-glossary/route';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  limit: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  cleanup: vi.fn(),
  repair: vi.fn(),
  user: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: mocks.find }) }) }),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.limit }));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: mocks.acquire,
  releaseRequestDeduplicationLock: mocks.release,
}));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: mocks.user,
}));
vi.mock('@/modules/translation/application/cleanup-novel-punctuation', () => ({
  cleanupNovelPunctuation: mocks.cleanup,
}));
vi.mock('@/modules/translation/application/glossary-repair-jobs', () => ({
  startNovelGlossaryRepairJob: mocks.repair,
}));

const novelId = randomUUID();
const lock = { acquired: true, token: 'owner', key: 'scan' };
const post = (action: typeof cleanup, id: string = novelId) =>
  action(new NextRequest('http://localhost', { method: 'POST' }), {
    params: Promise.resolve({ novelId: id }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.find.mockResolvedValue([{ id: novelId }]);
  mocks.acquire.mockResolvedValue(lock);
  mocks.user.mockResolvedValue('fixture-owner');
});

it.each([cleanup, repair])('validates, rate limits and reports missing novels', async (action) => {
  expect((await post(action, 'invalid')).status).toBe(400);
  expect(mocks.limit).not.toHaveBeenCalled();
  mocks.limit.mockResolvedValueOnce(NextResponse.json({}, { status: 429 }));
  expect((await post(action)).status).toBe(429);
  expect(mocks.find).not.toHaveBeenCalled();
  mocks.find.mockResolvedValueOnce([]);
  expect((await post(action)).status).toBe(404);
  expect(mocks.cleanup).not.toHaveBeenCalled();
  expect(mocks.repair).not.toHaveBeenCalled();
});

it('shares the rescan lock and returns the cleanup receipt', async () => {
  const receipt = { scanned: 5, updated: 3, cleared: 2, unchanged: 1, skipped: 1 };
  mocks.cleanup.mockResolvedValue(receipt);
  const response = await post(cleanup);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual(receipt);
  expect(mocks.acquire).toHaveBeenCalledExactlyOnceWith({
    scope: `novel-residue-scan:${novelId}`,
    ttlMs: 300_000,
  });
  expect(mocks.cleanup).toHaveBeenCalledExactlyOnceWith(novelId);
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(lock);
});

it('reports scan lock and translation session conflicts', async () => {
  mocks.acquire.mockResolvedValueOnce({ acquired: false });
  const busy = await post(cleanup);
  expect(busy.status).toBe(409);
  await expect(busy.json()).resolves.toEqual({ code: 'scan_active' });
  expect(mocks.cleanup).not.toHaveBeenCalled();

  mocks.cleanup.mockRejectedValueOnce(new GlossarySessionActiveError('session', 1000));
  mocks.repair.mockRejectedValueOnce(new GlossarySessionActiveError('session', 1000));
  for (const action of [cleanup, repair]) {
    const response = await post(action);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ code: 'active_session' });
  }
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(lock);
});

it('returns 202 for a queued repair and 200 for no eligible episodes', async () => {
  const receipt = { jobId: randomUUID(), queued: 3, skippedUnrepairable: 2, alreadyQueued: 0 };
  const empty = { jobId: null, queued: 0, skippedUnrepairable: 2, alreadyQueued: 0 };
  mocks.repair.mockResolvedValueOnce(receipt).mockResolvedValueOnce(empty);
  const response = await post(repair);
  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual(receipt);
  expect(mocks.repair).toHaveBeenCalledExactlyOnceWith(novelId, 'fixture-owner');
  const next = await post(repair);
  expect(next.status).toBe(200);
  await expect(next.json()).resolves.toEqual(empty);
});
