import { describe, expect, it } from 'vitest';
import {
  deriveImplicitShortNameForEntry,
  expandConfirmedGlossaryTerms,
  glossaryTermsForSource,
} from '@/modules/translation/domain/glossary-matching';

const fullName = {
  id: 'persisted-id',
  termJa: 'カーク＝ライト',
  termKo: '커크=라이트',
  category: 'character',
  importance: 3,
  notes: '용병',
  reading: 'カーク・ライト',
};

describe('expandConfirmedGlossaryTerms', () => {
  it.each(['＝', '=', '・'])('derives a standalone given name from a %s separator', (separator) => {
    const [full, short] = expandConfirmedGlossaryTerms([
      { ...fullName, termJa: `カーク${separator}ライト` },
    ]);
    expect(full).toMatchObject({ id: 'persisted-id', termKo: '커크 라이트' });
    expect(short).toMatchObject({
      termJa: 'カーク',
      termKo: '커크',
      category: 'character',
      importance: 3,
      notes: '용병',
      reading: 'カーク・ライト',
    });
    expect(short.id).toBeUndefined();
    expect(fullName.termKo).toBe('커크=라이트');
  });

  it('gives explicit names precedence over inferred names', () => {
    const explicit = { ...fullName, id: 'explicit', termJa: 'カーク', termKo: '카크' };
    expect(expandConfirmedGlossaryTerms([fullName, explicit])).toHaveLength(2);
    expect(
      glossaryTermsForSource('カークが来た。', expandConfirmedGlossaryTerms([fullName, explicit]))
    ).toEqual([explicit]);
  });

  it('suppresses conflicting aliases and deduplicates agreeing aliases deterministically', () => {
    const agreeing = {
      ...fullName,
      termJa: 'カーク・マイヤー',
      termKo: '커크 마이어',
      importance: 5,
    };
    const conflicting = { ...agreeing, termJa: 'カーク＝クレイ', termKo: '카크 클레이' };
    expect(expandConfirmedGlossaryTerms([fullName, agreeing, conflicting])).toHaveLength(3);
    for (const terms of [
      [fullName, agreeing],
      [agreeing, fullName],
    ]) {
      expect(expandConfirmedGlossaryTerms(terms).at(-1)).toMatchObject({
        termJa: 'カーク',
        termKo: '커크',
        importance: 5,
      });
    }
  });

  it('matches long aliases only when standalone and skips short or non-character candidates', () => {
    const terms = expandConfirmedGlossaryTerms([
      { ...fullName, termJa: 'ヴィクトール＝ライト', termKo: '빅토르 라이트' },
      { ...fullName, termJa: 'レナ・クレイ', termKo: '레나 클레이' },
      { ...fullName, termJa: 'ヨラン＝ライト', termKo: '요란 라이트', category: 'place' },
      { ...fullName, termJa: 'ペトロ＝クレイ', termKo: '페트로클레이' },
    ]);
    expect(terms).toHaveLength(5);
    expect(
      glossaryTermsForSource('ヴィクトールが来た。', terms).map(({ termJa }) => termJa)
    ).toEqual(['ヴィクトール']);
    expect(
      glossaryTermsForSource('ヴィクトールズとヴィクトール＝ライト。', terms).map(
        ({ termJa }) => termJa
      )
    ).toEqual(['ヴィクトール＝ライト']);
    expect(glossaryTermsForSource('ヴィクトール・マイヤーが来た。', terms)).toEqual([]);
  });
});

it('derives short-name spelling only when the confirmed entries agree and no explicit form exists', () => {
  const entry = { category: 'character', termJa: 'カーク＝ライト', termKo: '커크=라이트' };
  const equivalent = { ...entry, termJa: 'カーク＝シャドウ', termKo: '커크 섀도' };
  expect(deriveImplicitShortNameForEntry(entry, [equivalent])).toEqual({
    termJa: 'カーク',
    termKo: '커크',
  });
  expect(
    deriveImplicitShortNameForEntry(entry, [{ ...equivalent, termKo: '카크 섀도' }])
  ).toBeNull();
  expect(
    deriveImplicitShortNameForEntry(entry, [{ ...entry, termJa: 'カーク', termKo: '커크' }])
  ).toBeNull();
  expect(deriveImplicitShortNameForEntry({ ...entry, category: 'place' }, [])).toBeNull();
});
