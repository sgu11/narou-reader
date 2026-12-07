import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/novels/[novelId]/residue/repair/route';

const mocks = vi.hoisted(() => ({
  queue: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: mocks.acquire,
  releaseRequestDeduplicationLock: mocks.release,
}));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => 'current-user',
}));
vi.mock('@/modules/translation/application/queue-novel-residue-repairs', () => ({
  queueNovelResidueRepairs: mocks.queue,
}));

const novelId = randomUUID();
const lock = { acquired: true, token: 'token', key: 'key' };
const post = (id: string = novelId) =>
  POST(new NextRequest(`http://localhost/api/novels/${id}/residue/repair`, { method: 'POST' }), {
    params: Promise.resolve({ novelId: id }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.acquire.mockResolvedValue(lock);
});

it('admits the aggregate repair under the current profile and releases the request lock', async () => {
  const summary = { scanned: 6, queued: 1, skippedUnrepairable: 2, alreadyQueued: 1, failed: 0 };
  mocks.queue.mockResolvedValue(summary);
  const response = await post();
  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual(summary);
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(novelId, 'current-user');
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(lock);
});

it('rejects invalid and concurrent requests before queueing', async () => {
  expect((await post('invalid')).status).toBe(400);
  expect(mocks.acquire).not.toHaveBeenCalled();
  mocks.acquire.mockResolvedValue({ acquired: false });
  expect((await post()).status).toBe(409);
  expect(mocks.queue).not.toHaveBeenCalled();
});

it('returns 404 for a missing novel and releases the lock', async () => {
  mocks.queue.mockResolvedValue(null);
  expect((await post()).status).toBe(404);
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(lock);
});

it('limits the quality-page repair to recorded residue flags', async () => {
  mocks.queue.mockResolvedValue({
    scanned: 1,
    queued: 0,
    skippedUnrepairable: 1,
    alreadyQueued: 0,
    failed: 0,
  });
  const response = await POST(
    new NextRequest(`http://localhost/api/novels/${novelId}/residue/repair?scope=flagged`, {
      method: 'POST',
    }),
    { params: Promise.resolve({ novelId }) }
  );
  expect(response.status).toBe(200);
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(novelId, 'current-user', true);
});
