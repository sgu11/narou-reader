import { expect, it, vi } from 'vitest';

const { select, complete, importEntries } = vi.hoisted(() => ({
  select: vi.fn(),
  complete: vi.fn(),
  importEntries: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({ getDb: () => ({ select }) }));
vi.mock('@/modules/translation/infra/chat-completion', () => ({ callChatCompletion: complete }));
vi.mock('@/modules/translation/application/glossary-session-guard', () => ({
  assertNoActiveGlossarySession: vi.fn(),
}));
vi.mock('@/modules/translation/application/glossary-entries', () => ({
  importGlossaryEntries: importEntries,
}));
vi.mock('@/modules/translation/application/review-glossary-suggestions', () => ({
  prepareGlossarySuggestions: async (entries: unknown[]) => entries,
}));
vi.mock('@/modules/translation/application/resolve-server-workload-runtime', () => ({
  resolveServerWorkloadRuntime: async () => ({
    modelName: 'test-model',
    providerKind: 'cpa',
    profile: { reasoning: 'low', maxTokens: 4096 },
  }),
}));
vi.mock('@/modules/translation/infra/morph-analyzer', () => ({
  mineCandidates: async () => [
    { term: 'アリス', reading: null, frequency: 2, category: 'character' },
    { term: 'ハリアン', reading: null, frequency: 2, category: 'place' },
  ],
}));

import { bootstrapGlossary } from '@/modules/translation/application/bootstrap-glossary';

it('grounds the character and place notes in short Japanese excerpts during bootstrap', async () => {
  const line = 'アリスはハリアンの商会の副頭取だ。';
  select
    .mockReturnValueOnce({
      from: () => ({
        where: () => ({
          orderBy: async () => [
            {
              episodeNumber: 1,
              episodeId: 'internal-id',
              sourceChecksum: 'internal-checksum',
              sourceText: `${line}\n${'遠い場面。'.repeat(250)}`,
              rawTextJa: null,
            },
          ],
        }),
      }),
    })
    .mockReturnValueOnce({ from: () => ({ where: async () => [] }) });
  complete.mockResolvedValue({
    finishReason: 'stop',
    content: JSON.stringify({
      entries: [
        {
          term_ja: 'アリス',
          term_ko: '앨리스',
          category: 'character',
          reading: null,
          notes: '하리안 상회 부두령',
          importance: 5,
        },
      ],
    }),
  });
  importEntries.mockResolvedValue({ imported: 1, skipped: 0 });

  await expect(bootstrapGlossary('novel-1')).resolves.toMatchObject({ entriesImported: 1 });

  const [{ content: system }, { content: user }] = complete.mock.calls[0][0].messages;
  expect(system).toContain('prioritize speech register toward a named interlocutor');
  expect(system).toContain('For place notes, give concise context from the story');
  expect(system).toContain('Use null if the supplied Japanese does not establish useful context');
  const context = JSON.parse(user.split('Japanese source excerpts for notes:\n')[1]);
  expect(context).toEqual([
    expect.objectContaining({ termJa: 'アリス', ja: line }),
    expect.objectContaining({ termJa: 'ハリアン', ja: line }),
  ]);
  expect(user).not.toContain('internal-checksum');
  expect(user).not.toContain('遠い場面。'.repeat(100));
  expect(importEntries).toHaveBeenCalledWith(
    'novel-1',
    [expect.objectContaining({ termJa: 'アリス', notes: '하리안 상회 부두령' })],
    undefined
  );
});
