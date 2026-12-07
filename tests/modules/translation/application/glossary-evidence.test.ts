import { describe, expect, it, vi } from 'vitest';
import { env } from '@/lib/env';
import {
  collectGlossaryEvidence,
  glossaryReviewContext,
  isBulkConfirmableGlossaryEntry,
  mentionsExternalTitle,
} from '@/modules/translation/domain/glossary-evidence';
import { planAutomaticGlossaryImport } from '@/modules/translation/application/glossary-entries';
import {
  shouldSuggestGlossaryTerm,
  validateTermsAgainstCorpus,
} from '@/modules/translation/application/validate-terms';
import {
  parseGlossaryVerdicts,
  verifyOfficialGlossaryTitle,
} from '@/modules/translation/infra/glossary-review-client';

const term = { termJa: '薬屋のひとりごと', termKo: '약사의 혼잣말' };
const episode = {
  episodeId: 'episode',
  episodeNumber: 7,
  sourceChecksum: 'revision',
  translationChecksum: 'revision',
  translationId: 'translation',
  sourceText: '家に帰った。\n配信でアニメ「薬屋のひとりごと」を見た。\n感想を話した。',
  translatedText: '집에 왔다.\n스트리밍으로 애니메이션 ‘약사의 혼잣말’을 봤다.\n감상을 말했다.',
};

describe('cached glossary evidence', () => {
  it('saves a bounded matching line and pairs only an aligned edition of the same source', () => {
    const saved = collectGlossaryEvidence(term, [episode]);
    expect(saved.occurrences).toMatchObject([
      {
        episodeId: 'episode',
        episodeNumber: 7,
        sourceChecksum: 'revision',
        line: 2,
        previousJa: '家に帰った。',
        nextJa: '感想を話した。',
        ko: '스트리밍으로 애니메이션 ‘약사의 혼잣말’을 봤다.',
      },
    ]);
    expect(mentionsExternalTitle(term.termJa, saved)).toBe(true);
    expect(glossaryReviewContext(saved)[0]).not.toHaveProperty('translationId');
    const stale = collectGlossaryEvidence(term, [{ ...episode, translationChecksum: 'old' }]);
    expect(stale.occurrences[0]).not.toHaveProperty('ko');
  });

  it('distinguishes a normal word from a named location and requires a paired occurrence', () => {
    const common = { termJa: '図書館', termKo: '도서관', category: 'place', importance: 5 };
    expect(shouldSuggestGlossaryTerm(common)).toBe(false);
    expect(shouldSuggestGlossaryTerm({ ...common, authorReading: true })).toBe(true);
    expect(
      shouldSuggestGlossaryTerm({ ...common, termJa: '王立迷宮図書館', termKo: '왕립 미궁 도서관' })
    ).toBe(true);
    expect(
      validateTermsAgainstCorpus([term], {
        sourceTexts: [episode.sourceText, '別の日'],
        translatedTexts: ['다른 작품', episode.translatedText],
      }).rejected[0].reason
    ).toBe('missing-translation');
  });

  it('requires original author evidence before using model confidence to bulk-confirm a name', () => {
    const candidate = { category: 'place', reading: 'ストリゴ', confidence: 1 };
    const supported = {
      ...candidate,
      sourceEvidence: {
        occurrences: [
          {
            episodeId: 'episode',
            episodeNumber: 1,
            sourceChecksum: 'version',
            line: 1,
            ja: 'ストリゴ。',
            ruby: 'ストリゴ',
          },
        ],
      },
    };
    expect(isBulkConfirmableGlossaryEntry(candidate)).toBe(false);
    expect(isBulkConfirmableGlossaryEntry({ ...supported, category: 'term' })).toBe(false);
    expect(isBulkConfirmableGlossaryEntry({ ...supported, reading: 'ストリガ' })).toBe(false);
    expect(isBulkConfirmableGlossaryEntry(supported)).toBe(true);
  });

  it('deduplicates automatic entries across width, spacing and category while preserving confirmed terms', () => {
    const incoming = {
      termJa: 'ア リス',
      termKo: '앨리스',
      category: 'character' as const,
      sourceEvidence: { occurrences: [] },
    };
    const confirmed = {
      id: 'confirmed',
      termJa: 'ｱﾘｽ',
      termKo: '앨리스',
      category: 'character' as const,
      status: 'confirmed' as const,
      importance: 4,
      confidence: 1,
    };
    const plan = planAutomaticGlossaryImport(
      [incoming, { ...incoming, termJa: 'アリス', category: 'place' }],
      [confirmed]
    );
    expect(plan.inserts).toEqual([]);
    expect(plan.contextUpdates).toMatchObject([{ id: 'confirmed' }]);
    expect(plan.skipped).toBe(2);
  });

  it('rejects unknown and repeated decisions from a reviewer', () => {
    const row = { id: 1, decision: 'keep', termKo: '약사의 혼잣말' };
    expect(parseGlossaryVerdicts(JSON.stringify({ entries: [row] }), [1]).get(1)).toEqual(row);
    expect(() => parseGlossaryVerdicts(JSON.stringify({ entries: [row, row] }), [1])).toThrow(
      /duplicate/
    );
    expect(() => parseGlossaryVerdicts(JSON.stringify({ entries: [row] }), [2])).toThrow(/unknown/);
  });

  it('keeps a compositional place form under its base and retains conflicting translated evidence', () => {
    const base = {
      id: 'confirmed',
      termJa: 'ストリゴ',
      termKo: '스트리고',
      category: 'place' as const,
      status: 'confirmed' as const,
      confidence: 1,
      importance: 4,
    };
    const alternative = { termJa: base.termJa, termKo: '스트리거', category: base.category };
    const plan = planAutomaticGlossaryImport(
      [
        { termJa: 'ストリゴ西区', termKo: '스트리고 서구', category: 'place' },
        {
          ...alternative,
          sourceEvidence: collectGlossaryEvidence(alternative, [
            {
              ...episode,
              sourceText: 'ストリゴ。',
              translatedText: '스트리거.',
            },
          ]),
        },
      ],
      [base]
    );
    expect(plan.inserts).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.conflictEvidence).toMatchObject([
      { id: base.id, evidence: { termKo: '스트리거' } },
    ]);
  });
  it('accepts the matching catalog item with a fragment and rejects unsupported links', async () => {
    const original = env.DEEPSEEK_API_KEY;
    env.DEEPSEEK_API_KEY = 'test-only';
    const makeResponse = (sources: Array<{ url: string; title: string }>) =>
      Response.json({
        model: 'deepseek-flash',
        status: 'completed',
        output: [
          { type: 'web_search_call', status: 'completed', action: { sources } },
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  termKo: term.termKo,
                  url: 'https://www.yes24.com/Product/Goods/123',
                }),
              },
            ],
          },
        ],
      });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeResponse([
          {
            url: 'https://m.yes24.com/Goods/Detail/123?ReviewYn=Y#1',
            title: '약사의 혼잣말 1',
          },
        ])
      )
      .mockResolvedValueOnce(
        makeResponse([
          {
            url: 'https://example.test/product/goods/123',
            title: '약사의 혼잣말',
          },
        ])
      );
    vi.stubGlobal('fetch', request);
    try {
      await expect(verifyOfficialGlossaryTitle(term.termJa)).resolves.toMatchObject({
        url: 'https://www.yes24.com/product/goods/123',
        termKo: term.termKo,
      });
      await expect(verifyOfficialGlossaryTitle(term.termJa)).resolves.toBeUndefined();
      const sent = JSON.parse(String(request.mock.calls[0][1]?.body));
      expect(JSON.parse(sent.input)).toEqual({ title: term.termJa });
    } finally {
      env.DEEPSEEK_API_KEY = original;
      vi.unstubAllGlobals();
    }
  });
});
