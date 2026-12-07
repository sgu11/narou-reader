import { describe, expect, it } from 'vitest';
import {
  assertBootstrapCompletionUsable,
  GlossaryBootstrapResponseError,
  parseBootstrapEntries,
} from '@/modules/translation/application/bootstrap-glossary';

describe('parseBootstrapEntries', () => {
  const candidateSet = new Set(['主人公', '魔法学院', '炎の剣', '山田']);
  const entry = (overrides: Record<string, unknown>) => ({
    term_ja: '主人公',
    term_ko: '주인공',
    reading: null,
    category: 'character',
    notes: null,
    importance: 3,
    ...overrides,
  });

  it('parses well-formed JSON entries', () => {
    const content = JSON.stringify({
      entries: [
        entry({
          term_ja: '主人公',
          term_ko: '주인공',
          category: 'character',
          importance: 5,
        }),
        entry({
          term_ja: '魔法学院',
          term_ko: '마법학원',
          reading: 'まほうがくいん',
          category: 'place',
          importance: 4,
        }),
      ],
    });
    const out = parseBootstrapEntries(content, candidateSet);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      termJa: '主人공'.replace('공', '公'),
      termKo: '주인공',
      category: 'character',
      status: 'suggested',
      confidence: 0.4,
    });
    expect(out[1].reading).toBe('まほうがくいん');
  });

  it('rejects hallucinated terms not in candidate set', () => {
    const content = JSON.stringify({
      entries: [
        entry({ term_ja: '主人公', term_ko: '주인공' }),
        entry({ term_ja: '存在しない', term_ko: '없는 것', category: 'term' }),
      ],
    });
    const out = parseBootstrapEntries(content, candidateSet);
    expect(out).toHaveLength(1);
    expect(out[0].termJa).toBe('主人公');
  });

  it('rejects out-of-range importance instead of silently changing evidence', () => {
    const content = JSON.stringify({
      entries: [entry({ importance: 99 })],
    });
    expect(() => parseBootstrapEntries(content, candidateSet)).toThrow(
      GlossaryBootstrapResponseError
    );
  });

  it('rejects an invalid category instead of silently changing evidence', () => {
    const content = JSON.stringify({
      entries: [entry({ category: 'lol-not-real' })],
    });
    expect(() => parseBootstrapEntries(content, candidateSet)).toThrow(
      GlossaryBootstrapResponseError
    );
  });

  it('rejects an ungrounded batch returned as grounded entries', () => {
    const content = JSON.stringify({
      entries: [entry({ term_ja: '主人公', term_ko: '主人公' })],
    });
    expect(() => parseBootstrapEntries(content, candidateSet)).toThrow(
      GlossaryBootstrapResponseError
    );
  });

  it('unwraps a clean outer markdown JSON code fence while staying fail-closed on prose', () => {
    const fenced = `\`\`\`json\n${JSON.stringify({
      entries: [entry({ term_ja: '山田', term_ko: '야마다' })],
    })}\n\`\`\``;
    const out = parseBootstrapEntries(fenced, candidateSet);
    expect(out).toHaveLength(1);
    expect(out[0].termKo).toBe('야마다');
  });

  it('rejects prose-wrapped JSON instead of importing a partial recovery', () => {
    const content = `Here are the entries:\n\n${JSON.stringify({
      entries: [entry({ term_ja: '山田', term_ko: '야마다' })],
    })}\n\nThanks!`;
    expect(() => parseBootstrapEntries(content, candidateSet)).toThrow(
      GlossaryBootstrapResponseError
    );
  });

  it('rejects malformed evidence and accepts an explicit empty list', () => {
    expect(() => parseBootstrapEntries('not json at all', candidateSet)).toThrow(
      GlossaryBootstrapResponseError
    );
    expect(() => parseBootstrapEntries(JSON.stringify([entry({})]), candidateSet)).toThrow(
      GlossaryBootstrapResponseError
    );
    expect(parseBootstrapEntries(JSON.stringify({ entries: [] }), candidateSet)).toEqual([]);
  });

  it('trims whitespace from term_ja and term_ko', () => {
    const content = JSON.stringify({
      entries: [entry({ term_ja: '  主人公  ', term_ko: '  주인공  ' })],
    });
    const out = parseBootstrapEntries(content, candidateSet);
    expect(out[0].termJa).toBe('主人公');
    expect(out[0].termKo).toBe('주인공');
  });

  it('rejects a length finish even when the returned JSON is parseable', () => {
    expect(() => assertBootstrapCompletionUsable('{"entries":[]}', 'length')).toThrow(
      /truncated by the provider/i
    );
  });
});
