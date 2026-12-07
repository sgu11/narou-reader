import { describe, expect, it } from 'vitest';
import {
  balancedExcerpt,
  buildGlossaryExtractionSystemPrompt,
  GlossaryExtractionResponseError,
  parseGlossaryExtractionJson,
} from '@/modules/translation/application/extract-glossary';

describe('buildGlossaryExtractionSystemPrompt', () => {
  it('asks for a JSON object with an entries array', () => {
    const prompt = buildGlossaryExtractionSystemPrompt([]);
    expect(prompt).toContain('JSON object');
    expect(prompt).toContain('"entries"');
  });

  it('prioritizes evidenced speech register, relationships and roles in short Korean notes', () => {
    const prompt = buildGlossaryExtractionSystemPrompt([]);

    expect(prompt).toContain('at most 80 characters');
    expect(prompt).toContain('speech register toward a named interlocutor');
    expect(prompt).toContain('the speaker relationship, or a key role');
    expect(prompt).toContain('지그에게 존댓말, 격노 시 반말');
    expect(prompt).toContain('For place entries, give concise context from the story');
    expect(prompt).toContain('Use null when the evidence does not establish useful context');
  });
});

describe('parseGlossaryExtractionJson', () => {
  it('parses the canonical JSON object response shape', () => {
    expect(
      parseGlossaryExtractionJson(
        JSON.stringify({
          entries: [
            {
              term_ja: '黒龍',
              term_ko: '흑룡',
              reading: 'こくりゅう',
              category: 'term',
              notes: 'Recurring title',
              importance: 4,
            },
          ],
        })
      )
    ).toEqual([
      {
        term_ja: '黒龍',
        term_ko: '흑룡',
        reading: 'こくりゅう',
        category: 'term',
        notes: 'Recurring title',
        importance: 4,
      },
    ]);
  });

  it('parses markdown-fenced JSON objects returned by routes without response_format', () => {
    const fenced =
      '```json\n' +
      JSON.stringify({
        entries: [
          {
            term_ja: '聖剣',
            term_ko: '성검',
            reading: 'せいけん',
            category: 'skill',
            notes: null,
            importance: 4,
          },
        ],
      }) +
      '\n```';
    expect(parseGlossaryExtractionJson(fenced)).toEqual([
      {
        term_ja: '聖剣',
        term_ko: '성검',
        reading: 'せいけん',
        category: 'skill',
        notes: null,
        importance: 4,
      },
    ]);
  });

  it('raises a retryable error for malformed JSON', () => {
    expect(() => parseGlossaryExtractionJson('[')).toThrow(GlossaryExtractionResponseError);
  });
});

describe('balancedExcerpt', () => {
  it('retains both opening and tail evidence when truncating an episode', () => {
    const excerpt = balancedExcerpt(`${'A'.repeat(60)}${'Z'.repeat(60)}`, 100);

    expect(excerpt).toContain('[... excerpt omitted ...]');
    expect(excerpt).toHaveLength(100);
    expect(excerpt.startsWith('A')).toBe(true);
    expect(excerpt.endsWith('Z')).toBe(true);
  });
});
