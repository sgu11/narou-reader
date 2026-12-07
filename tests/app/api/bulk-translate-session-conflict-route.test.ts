import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class ActiveTranslationSessionError extends Error {
    constructor(
      readonly novelId: string,
      readonly sessionId: string
    ) {
      super('A translation session is already active for this novel');
    }
  }
  return {
    ActiveTranslationSessionError,
    select: vi.fn(),
    acquireRequestDeduplicationLock: vi.fn(),
    createTranslationSession: vi.fn(),
    rateLimit: vi.fn(),
  };
});

vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ select: mocks.select }),
}));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: mocks.acquireRequestDeduplicationLock,
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/modules/translation/application/translation-sessions', () => ({
  ActiveTranslationSessionError: mocks.ActiveTranslationSessionError,
  createTranslationSession: mocks.createTranslationSession,
}));

import { POST } from '@/app/api/novels/[novelId]/bulk-translate-all/route';

const NOVEL_ID = '00000000-0000-0000-0000-000000000123';
const CTX = { params: Promise.resolve({ novelId: NOVEL_ID }) };

function selectResult(result: unknown, terminal: 'orderBy' | 'limit') {
  const chain = {
    from: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
  };
  chain.from.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.orderBy.mockReturnValue(chain);
  chain[terminal].mockResolvedValue(result);
  return chain;
}

describe('POST /api/novels/:novelId/bulk-translate-all session race', () => {
  beforeEach(() => {
    mocks.select.mockReset();
    mocks.acquireRequestDeduplicationLock.mockReset();
    mocks.createTranslationSession.mockReset();
    mocks.rateLimit.mockReset();
    mocks.rateLimit.mockResolvedValue(null);
    mocks.acquireRequestDeduplicationLock.mockResolvedValue({ acquired: true });
    mocks.select
      .mockReturnValueOnce(selectResult([{ id: 'episode-1', episodeNumber: 1 }], 'limit'))
      .mockReturnValueOnce(selectResult([], 'limit'));
  });

  it('reuses the concurrently-created active session rather than surfacing a 500', async () => {
    mocks.createTranslationSession.mockRejectedValue(
      new mocks.ActiveTranslationSessionError(NOVEL_ID, 'session-race-winner')
    );

    const response = await POST(
      new Request('http://localhost/api/novels/test/bulk-translate-all') as never,
      CTX
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      novelId: NOVEL_ID,
      sessionId: 'session-race-winner',
    });
  });
});
