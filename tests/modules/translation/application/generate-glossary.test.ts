import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  values: vi.fn(),
  onConflictDoUpdate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ select: dbMocks.select, transaction: dbMocks.transaction }),
}));

vi.mock('@/modules/translation/application/glossary-session-guard', () => ({
  lockGlossaryMutationAndAssertNoActiveSession: vi.fn(),
  assertNoActiveGlossarySession: vi.fn(),
}));

vi.mock('@/modules/translation/infra/morph-analyzer', () => ({ mineCandidates: vi.fn() }));
vi.mock('@/modules/translation/infra/chat-completion', () => ({ callChatCompletion: vi.fn() }));
vi.mock('@/modules/translation/application/resolve-server-workload-runtime', () => ({
  resolveServerWorkloadRuntime: vi.fn(),
}));
vi.mock('@/modules/translation/application/review-glossary-suggestions', () => ({
  prepareGlossarySuggestions: vi.fn(async (entries) => entries),
}));
vi.mock('@/modules/translation/application/glossary-entries', () => ({
  importGlossaryEntriesInTransaction: vi.fn(),
}));

import {
  generateGlossary,
  GlossaryGenerationResponseError,
  filterGeneratedGlossaryEntriesToCandidates,
  parseValidatedGlossaryEntries,
  updateGlossary,
} from '@/modules/translation/application/generate-glossary';
import { importGlossaryEntriesInTransaction } from '@/modules/translation/application/glossary-entries';
import { resolveServerWorkloadRuntime } from '@/modules/translation/application/resolve-server-workload-runtime';
import { mineCandidates } from '@/modules/translation/infra/morph-analyzer';
import { callChatCompletion } from '@/modules/translation/infra/chat-completion';

describe('translation notes glossary versioning', () => {
  beforeEach(() => {
    dbMocks.insert.mockReset();
    dbMocks.values.mockReset();
    dbMocks.onConflictDoUpdate.mockReset();
    dbMocks.transaction.mockReset();
    dbMocks.insert.mockReturnValue({ values: dbMocks.values });
    dbMocks.values.mockReturnValue({ onConflictDoUpdate: dbMocks.onConflictDoUpdate });
    dbMocks.onConflictDoUpdate.mockResolvedValue(undefined);
    dbMocks.transaction.mockImplementation(async (callback) =>
      callback({ insert: dbMocks.insert })
    );
  });

  it('uses the versioned insert values and atomic conflict increment for manual notes', async () => {
    await updateGlossary('novel-1', '새 문체 가이드');

    expect(dbMocks.values).toHaveBeenCalledWith({
      novelId: 'novel-1',
      glossary: '새 문체 가이드',
      glossaryVersion: 2,
    });
    expect(dbMocks.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        set: expect.objectContaining({
          glossary: '새 문체 가이드',
          glossaryVersion: expect.anything(),
        }),
      })
    );
  });
});

describe('generateGlossary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const metadata = {
      episodeId: 'episode-1',
      episodeNumber: 1,
      translationId: 'translation-1',
      isCanonical: true,
      createdAt: new Date(),
      completedAt: new Date(),
    };
    dbMocks.select.mockReset();
    dbMocks.select
      .mockReturnValueOnce({
        from: () => ({
          innerJoin: () => ({ where: () => ({ orderBy: async () => [metadata] }) }),
        }),
      })
      .mockReturnValueOnce({
        from: () => ({
          innerJoin: () => ({
            where: async () => [
              {
                ...metadata,
                sourceText: 'アリスは森へ向かった。アリスは剣を取った。',
                translatedText: '앨리스는 숲으로 향했다. 앨리스는 검을 집었다.',
                rawTextJa: null,
              },
            ],
          }),
        }),
      })
      .mockReturnValueOnce({ from: () => ({ where: async () => [] }) });

    vi.mocked(mineCandidates).mockResolvedValue([
      { term: 'アリス', reading: null, frequency: 2, category: 'character' },
    ]);
    vi.mocked(resolveServerWorkloadRuntime).mockResolvedValue({
      modelName: 'test-model',
      providerKind: 'cpa',
      profile: { reasoning: 'low', maxTokens: 2048 },
    } as Awaited<ReturnType<typeof resolveServerWorkloadRuntime>>);
    vi.mocked(callChatCompletion).mockResolvedValue({
      content: JSON.stringify({
        entries: [
          {
            term_ja: 'アリス',
            term_ko: '앨리스',
            reading: null,
            category: 'character',
            notes: null,
            importance: 3,
          },
        ],
      }),
      finishReason: 'stop',
    } as Awaited<ReturnType<typeof callChatCompletion>>);
    vi.mocked(importGlossaryEntriesInTransaction).mockResolvedValue({ imported: 1, skipped: 0 });
  });

  it.each([
    { scenario: 'legacy notes', saved: '기존 번역 메모'.repeat(350) },
    { scenario: 'no saved notes', saved: undefined },
  ])('extracts names once and preserves $scenario', async ({ saved }) => {
    dbMocks.transaction.mockImplementation(async (callback) =>
      callback({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => (saved === undefined ? [] : [{ glossary: saved }]),
            }),
          }),
        }),
        insert: dbMocks.insert,
      })
    );

    const result = await generateGlossary('novel-1');

    expect(callChatCompletion).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workload: 'bootstrap',
        operation: 'glossary.generate',
      })
    );
    expect(importGlossaryEntriesInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      'novel-1',
      [expect.objectContaining({ termJa: 'アリス', termKo: '앨리스', status: 'suggested' })],
      undefined
    );
    expect(result).toMatchObject({ glossary: saved ?? '', entriesImported: 1 });
    expect(dbMocks.insert).not.toHaveBeenCalled();
  });

  it('does not import a truncated response', async () => {
    vi.mocked(callChatCompletion).mockResolvedValueOnce({
      content: '{"entries": []}',
      finishReason: 'length',
    } as Awaited<ReturnType<typeof callChatCompletion>>);

    await expect(generateGlossary('novel-1')).rejects.toThrow(GlossaryGenerationResponseError);
    expect(dbMocks.transaction).not.toHaveBeenCalled();
  });
});

describe('strict generated glossary contracts', () => {
  it('accepts a well-formed empty result and rejects missing or malformed evidence', () => {
    expect(() => parseValidatedGlossaryEntries('')).toThrow(GlossaryGenerationResponseError);
    expect(() => parseValidatedGlossaryEntries('{')).toThrow(GlossaryGenerationResponseError);
    expect(() => parseValidatedGlossaryEntries(JSON.stringify([]))).toThrow(
      GlossaryGenerationResponseError
    );
    expect(() =>
      parseValidatedGlossaryEntries(
        JSON.stringify({
          entries: [{ term_ja: '勇者', term_ko: '용사', category: 'character' }],
        })
      )
    ).toThrow(GlossaryGenerationResponseError);
    expect(parseValidatedGlossaryEntries(JSON.stringify({ entries: [] }))).toEqual([]);
  });

  it('drops entries that were not in the deterministic mined-candidate list', () => {
    const entries = parseValidatedGlossaryEntries(
      JSON.stringify({
        entries: [
          {
            term_ja: '勇者',
            term_ko: '용사',
            reading: 'ゆうしゃ',
            category: 'character',
            notes: null,
            importance: 4,
          },
          {
            term_ja: '魔王',
            term_ko: '마왕',
            reading: 'まおう',
            category: 'character',
            notes: null,
            importance: 5,
          },
        ],
      })
    );

    expect(filterGeneratedGlossaryEntriesToCandidates(entries, [{ term: '勇者' }])).toEqual([
      expect.objectContaining({ term_ja: '勇者' }),
    ]);
  });
});
