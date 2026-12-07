import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/novels/[novelId]/glossary/entries/[entryId]/spelling/route';

const mocks = vi.hoisted(() => ({
  shortName: vi.fn(),
  preview: vi.fn(),
  apply: vi.fn(),
  startReview: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => 'owner',
}));
vi.mock('@/modules/translation/application/glossary-spelling', async (original) => ({
  ...(await original<typeof import('@/modules/translation/application/glossary-spelling')>()),
  getGlossarySpellingShortName: mocks.shortName,
  previewGlossarySpelling: mocks.preview,
  applyGlossarySpelling: mocks.apply,
}));
vi.mock('@/modules/translation/application/glossary-spelling-jobs', () => ({
  startGlossarySpellingReview: mocks.startReview,
}));

const novelId = randomUUID();
const entryId = randomUUID();
const context = { params: Promise.resolve({ novelId, entryId }) };
const digest = 'a'.repeat(64);
const post = (body: object) =>
  POST(
    new NextRequest('http://localhost/spelling', {
      method: 'POST',
      body: JSON.stringify({ previous: '카크', ...body }),
    }),
    context
  );

it('exposes short-name metadata and validates the scope on preview and apply', async () => {
  const shortName = { termJa: 'カーク', termKo: '커크' };
  mocks.shortName.mockResolvedValue(shortName);
  const metadata = await GET(
    new NextRequest('http://localhost/spelling?scope=short-name'),
    context
  );
  expect(metadata.status).toBe(200);
  expect(metadata.headers.get('Cache-Control')).toBe('private, no-store');
  await expect(metadata.json()).resolves.toEqual({ shortName });
  expect(mocks.shortName).toHaveBeenCalledExactlyOnceWith(novelId, entryId);

  expect((await post({ scope: 'invalid' })).status).toBe(400);
  expect(mocks.preview).not.toHaveBeenCalled();
  mocks.preview.mockResolvedValue({ digest, current: '커크', reviewable: 0 });
  expect((await post({ scope: 'short-name' })).status).toBe(200);
  expect(mocks.preview).toHaveBeenCalledExactlyOnceWith(
    novelId,
    entryId,
    '카크',
    undefined,
    'short-name'
  );
  mocks.apply.mockResolvedValue({ applied: 16 });
  expect((await post({ scope: 'short-name', digest })).status).toBe(200);
  expect(mocks.apply).toHaveBeenCalledExactlyOnceWith(
    novelId,
    entryId,
    '카크',
    digest,
    undefined,
    'short-name'
  );
});

it('carries the scope into durable review work', async () => {
  const jobId = randomUUID();
  mocks.startReview.mockResolvedValue(jobId);
  const response = await post({ scope: 'short-name', digest, action: 'start-review' });
  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual({ jobId });
  expect(mocks.startReview).toHaveBeenCalledExactlyOnceWith(
    {
      novelId,
      entryId,
      previous: '카크',
      scope: 'short-name',
      digest,
      ownerUserId: 'owner',
    },
    false
  );
});
