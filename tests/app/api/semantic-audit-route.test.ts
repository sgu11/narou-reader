import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/translations/episodes/[episodeId]/semantic-audit/route';
import { POST as APPLY } from '@/app/api/translations/episodes/[episodeId]/semantic-audit/apply/route';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import { SemanticAuditError } from '@/modules/translation/application/semantic-audit';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  get: vi.fn(),
  apply: vi.fn(),
  rateLimit: vi.fn(),
  owner: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: mocks.owner,
}));
vi.mock('@/modules/translation/application/semantic-audit-jobs', async (original) => ({
  ...(await original<typeof import('@/modules/translation/application/semantic-audit-jobs')>()),
  getLatestSemanticAudit: mocks.get,
  startSemanticAuditJob: mocks.start,
  applySemanticAuditSuggestions: mocks.apply,
}));

const episodeId = randomUUID();
const editionId = randomUUID();
const jobId = randomUUID();
const owner = randomUUID();
const context = { params: Promise.resolve({ episodeId }) };
const endpoint = `http://localhost/api/translations/episodes/${episodeId}/semantic-audit`;
const post = (input?: object) =>
  new NextRequest(endpoint, { method: 'POST', body: input ? JSON.stringify(input) : undefined });
const patches = [{ line: 1, before: '원래 번역.', after: '수정 번역.' }];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rateLimit.mockResolvedValue(null);
  mocks.owner.mockResolvedValue(owner);
});

it('rate-limits paid review requests, validates the inputs and returns the queued job', async () => {
  expect((await POST(post({ editionId: 'not-an-id' }), context)).status).toBe(400);
  expect(mocks.start).not.toHaveBeenCalled();
  mocks.rateLimit.mockResolvedValueOnce(NextResponse.json({}, { status: 429 }));
  expect((await POST(post({ editionId }), context)).status).toBe(429);
  expect(mocks.start).not.toHaveBeenCalled();
  mocks.start.mockResolvedValue(jobId);
  const response = await POST(post({ editionId, force: true }), context);
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ jobId });
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(episodeId, owner, { editionId, force: true });
  expect((await POST(post(), context)).status).toBe(202);
  mocks.start.mockRejectedValueOnce(new SemanticAuditError('stale_edition', 409));
  expect(await (await POST(post({ editionId }), context)).json()).toEqual({
    error: 'stale_edition',
  });
});

it('looks up edition or job snapshots without caching and handles missing audits', async () => {
  expect((await GET(new NextRequest(endpoint), context)).status).toBe(400);
  expect((await GET(new NextRequest(endpoint + '?jobId=bad'), context)).status).toBe(400);
  mocks.get.mockResolvedValueOnce(null);
  expect((await GET(new NextRequest(endpoint + '?editionId=' + editionId), context)).status).toBe(
    404
  );
  expect(mocks.get).toHaveBeenCalledWith(episodeId, editionId, undefined);
  const snapshot = { jobId, editionId, status: 'completed', stale: true, suggestions: [] };
  mocks.get.mockResolvedValueOnce(snapshot);
  const response = await GET(new NextRequest(endpoint + '?jobId=' + jobId), context);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual(snapshot);
  expect(mocks.get).toHaveBeenLastCalledWith(episodeId, undefined, jobId);
});

it('returns publication receipts and maps active, stale, and rejected patches', async () => {
  expect((await APPLY(post({ jobId, patches: [] }), context)).status).toBe(400);
  expect(mocks.apply).not.toHaveBeenCalled();
  mocks.apply.mockRejectedValueOnce(new GlossarySessionActiveError(randomUUID(), 5000));
  const busy = await APPLY(post({ jobId, patches }), context);
  expect(busy.status).toBe(409);
  expect(await busy.json()).toEqual({ error: 'active_translation' });
  mocks.apply.mockRejectedValueOnce(new SemanticAuditError('invalid_replacement', 422));
  expect((await APPLY(post({ jobId, patches }), context)).status).toBe(422);
  mocks.apply.mockRejectedValueOnce(new SemanticAuditError('stale_edition', 409));
  expect((await APPLY(post({ jobId, patches }), context)).status).toBe(409);
  mocks.apply.mockResolvedValueOnce({ editionId, origin: 'reviewed-repair' });
  const response = await APPLY(post({ jobId, patches }), context);
  expect(await response.json()).toEqual({ editionId, origin: 'reviewed-repair' });
  expect(mocks.apply).toHaveBeenLastCalledWith(episodeId, { jobId, patches });
});
