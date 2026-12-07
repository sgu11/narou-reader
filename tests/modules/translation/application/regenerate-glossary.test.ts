import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  transaction: vi.fn(),
  set: vi.fn(),
  review: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ select: mocks.select, transaction: mocks.transaction }),
}));
vi.mock('@/modules/translation/infra/glossary-review-client', () => ({
  glossaryReviewAvailable: () => true,
  glossaryReviewModelName: () => 'test-reviewer',
  reviewGlossaryCandidates: mocks.review,
}));
vi.mock('@/modules/translation/application/glossary-session-guard', () => ({
  lockGlossaryMutationAndAssertNoActiveSession: vi.fn(),
}));

import { regenerateGlossary } from '@/modules/translation/application/regenerate-glossary';

describe('regenerateGlossary reviewer exclusion', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    {
      category: 'character',
      status: 'suggested',
      ruby: undefined,
      expected: 'rejected',
      excluded: 1,
    },
    { category: 'place', status: 'suggested', ruby: undefined, expected: 'rejected', excluded: 1 },
    {
      category: 'character',
      status: 'confirmed',
      ruby: undefined,
      expected: 'confirmed',
      excluded: 0,
    },
    {
      category: 'character',
      status: 'suggested',
      ruby: 'とうだい',
      expected: 'suggested',
      excluded: 0,
    },
  ])(
    'handles $status $category with ruby $ruby',
    async ({ category, status, ruby, expected, excluded }) => {
      const row = {
        id: 'entry-1',
        novelId: 'novel-1',
        termJa: '灯台',
        termKo: '등대',
        category,
        status,
        reading: null,
        suggestionHistory: [],
        updatedAt: new Date(),
        sourceEvidence: {
          occurrences: [
            {
              episodeId: 'episode-1',
              episodeNumber: 1,
              sourceChecksum: null,
              line: 1,
              ja: '灯台を目印に進んだ。',
              ko: '등대를 표지로 삼아 나아갔다.',
              ruby,
            },
          ],
        },
      };
      mocks.select.mockReturnValue({
        from: () => ({ where: () => ({ orderBy: async () => [row] }) }),
      });
      mocks.transaction.mockImplementation(async (callback) =>
        callback({
          select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
          update: () => ({ set: mocks.set }),
        })
      );
      mocks.set.mockReturnValue({ where: async () => undefined });
      mocks.review.mockResolvedValue(new Map([[0, { decision: 'trivial', reason: '일반 명사' }]]));

      const result = await regenerateGlossary(
        { novelId: 'novel-1', entryId: 'entry-1', model: 'deepseek', ownerUserId: 'owner-1' },
        'run-1'
      );

      expect(mocks.review).toHaveBeenCalledOnce();
      expect(mocks.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: expected,
          sourceEvidence: expect.objectContaining({
            review: expect.objectContaining({ decision: ruby ? 'needs_review' : 'trivial' }),
          }),
        })
      );
      expect(result).toMatchObject({ processed: 1, excluded });
    }
  );
});
