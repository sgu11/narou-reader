import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/novels/[novelId]/quality/rescan/route';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  rescan: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: mocks.find }) }) }),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: mocks.acquire,
  releaseRequestDeduplicationLock: mocks.release,
}));
vi.mock('@/modules/translation/application/rescan-novel-quality', () => ({
  rescanNovelQualityWarnings: mocks.rescan,
}));

const novelId = randomUUID();
const lock = { acquired: true, token: 'owner', key: 'scan' };
const post = (id: string = novelId) =>
  POST(new NextRequest(`http://localhost/api/novels/${id}/quality/rescan`, { method: 'POST' }), {
    params: Promise.resolve({ novelId: id }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.find.mockResolvedValue([{ id: novelId }]);
  mocks.acquire.mockResolvedValue(lock);
});

it('returns the rescan receipt and releases the per-novel lock', async () => {
  const receipt = { scanned: 5, updated: 2, cleared: 1, flagged: 3 };
  mocks.rescan.mockResolvedValue(receipt);
  const response = await post();
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual(receipt);
  expect(mocks.rescan).toHaveBeenCalledExactlyOnceWith(novelId);
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(lock);
});

it('validates the novel and skips overlapping scans', async () => {
  expect((await post('invalid')).status).toBe(400);
  expect(mocks.acquire).not.toHaveBeenCalled();
  mocks.acquire.mockResolvedValueOnce({ acquired: false });
  expect((await post()).status).toBe(409);
  expect(mocks.release).not.toHaveBeenCalled();
  mocks.find.mockResolvedValueOnce([]);
  expect((await post()).status).toBe(404);
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(lock);
  expect(mocks.rescan).not.toHaveBeenCalled();
});
