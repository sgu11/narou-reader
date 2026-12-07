import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  lookupCachedTranslations: vi.fn(),
  resolveUserId: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/lib/translate-cache', () => ({
  lookupCachedTranslations: mocks.lookupCachedTranslations,
}));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: mocks.resolveUserId,
}));

import { getContinueReading } from '@/modules/library/application/get-library';

describe('getContinueReading', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.resolveUserId.mockResolvedValue('user-1');
  });

  it('resolves novel-scoped Korean episode titles independently per novel', async () => {
    const rows = [
      {
        novelId: 'novel-1',
        titleJa: '小説A',
        titleKo: '소설 A',
        progressPercent: 40,
        coverImageUrl: null,
        episodeId: 'ep-1',
        episodeNumber: 1,
        episodeTitle: '第一話',
        lastReadAt: new Date('2026-11-28T00:00:00.000Z'),
      },
      {
        novelId: 'novel-2',
        titleJa: '小説B',
        titleKo: null,
        progressPercent: 80,
        coverImageUrl: null,
        episodeId: 'ep-2',
        episodeNumber: 1,
        episodeTitle: '第一話',
        lastReadAt: new Date('2026-11-27T00:00:00.000Z'),
      },
    ];

    mocks.getDb.mockReturnValue({
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            innerJoin: () => ({
              innerJoin: () => ({
                where: () => ({
                  orderBy: () => ({
                    limit: async () => rows,
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    mocks.lookupCachedTranslations.mockImplementation(
      async (texts: string[], options?: { novelId?: string }) => {
        if (!options?.novelId && texts.includes('小説B')) {
          return new Map([['小説B', '소설 B']]);
        }
        if (options?.novelId === 'novel-1') {
          return new Map([['第一話', '제1화 용사의 시작']]);
        }
        if (options?.novelId === 'novel-2') {
          return new Map([['第一話', '제1화 마왕의 각성']]);
        }
        return new Map();
      }
    );

    const items = await getContinueReading();

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      novelId: 'novel-1',
      titleKo: '소설 A',
      episodeTitleKo: '제1화 용사의 시작',
    });
    expect(items[1]).toMatchObject({
      novelId: 'novel-2',
      titleKo: '소설 B',
      episodeTitleKo: '제1화 마왕의 각성',
    });
    expect(mocks.lookupCachedTranslations).toHaveBeenCalledWith(['第一話'], { novelId: 'novel-1' });
    expect(mocks.lookupCachedTranslations).toHaveBeenCalledWith(['第一話'], { novelId: 'novel-2' });
  });
});
