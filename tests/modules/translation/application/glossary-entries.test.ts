import { describe, expect, it } from 'vitest';
import {
  planAutomaticGlossaryImport,
  type ExistingGlossaryEntryForImport,
} from '@/modules/translation/application/glossary-entries';

const existing: ExistingGlossaryEntryForImport[] = [
  {
    id: 'confirmed-id',
    termJa: '王都',
    termKo: '왕도',
    category: 'place',
    status: 'confirmed',
    importance: 5,
    confidence: 1,
  },
  {
    id: 'rejected-id',
    termJa: '勇者',
    termKo: '용사',
    category: 'term',
    status: 'rejected',
    importance: 3,
    confidence: 0.2,
  },
  {
    id: 'suggested-id',
    termJa: 'リナ',
    termKo: '리나',
    category: 'character',
    status: 'suggested',
    importance: 5,
    confidence: 0.8,
  },
];

describe('planAutomaticGlossaryImport', () => {
  it('preserves human terminal decisions and normalizes model output to suggested', () => {
    const plan = planAutomaticGlossaryImport(
      [
        {
          termJa: '王都',
          termKo: '변경하려는 왕도',
          category: 'place',
          status: 'suggested',
          importance: 1,
        },
        {
          termJa: '勇者',
          termKo: '변경하려는 용사',
          category: 'term',
          status: 'confirmed',
          importance: 5,
        },
        {
          termJa: 'リナ',
          termKo: '리나',
          category: 'character',
          status: 'confirmed',
        },
        {
          termJa: '魔法学院',
          termKo: '마법학원',
          category: 'place',
          status: 'confirmed',
        },
      ],
      existing
    );

    expect(plan).toMatchObject({ imported: 2, skipped: 2 });
    expect(plan.updates).toEqual([
      expect.objectContaining({
        id: 'suggested-id',
        input: expect.objectContaining({
          status: 'suggested',
          termKo: '리나',
          importance: 5,
          confidence: 0.8,
        }),
      }),
    ]);
    expect(plan.inserts).toEqual([
      expect.objectContaining({
        termJa: '魔法学院',
        status: 'suggested',
      }),
    ]);
  });

  it('does not count duplicate automatic input as a second mutation', () => {
    const plan = planAutomaticGlossaryImport(
      [
        { termJa: 'リナ', termKo: '리나', category: 'character' },
        { termJa: 'リナ', termKo: '리너', category: 'character' },
      ],
      []
    );

    expect(plan.imported).toBe(1);
    expect(plan.skipped).toBe(1);
    expect(plan.inserts[0]?.termKo).toBe('리나');
  });

  it('keeps accumulated suggested evidence and holds conflicting Korean forms for review', () => {
    const reinforced: ExistingGlossaryEntryForImport = {
      id: 'reinforced-id',
      termJa: '魔法学院',
      termKo: '마법학원',
      category: 'place',
      status: 'suggested',
      importance: 4,
      confidence: 0.8,
    };
    const reinforcementPlan = planAutomaticGlossaryImport(
      [
        {
          termJa: '魔法学院',
          termKo: '마법학원',
          category: 'place',
          importance: 2,
          confidence: 0.5,
        },
      ],
      [reinforced]
    );

    expect(reinforcementPlan.updates[0]?.input).toMatchObject({
      importance: 4,
      confidence: 0.8,
      termKo: '마법학원',
    });

    const conflictPlan = planAutomaticGlossaryImport(
      [
        {
          termJa: '魔法学院',
          termKo: '마도학원',
          category: 'place',
          importance: 5,
          confidence: 0.9,
        },
      ],
      [reinforced]
    );

    expect(conflictPlan).toMatchObject({ imported: 0, skipped: 1 });
    expect(conflictPlan.updates).toHaveLength(0);
    expect(conflictPlan.conflicts).toEqual([
      expect.objectContaining({
        existingTermKo: '마법학원',
        candidateTermKo: '마도학원',
      }),
    ]);
    expect(conflictPlan.conflictEvidence).toEqual([
      expect.objectContaining({
        id: 'reinforced-id',
        evidence: expect.objectContaining({
          termKo: '마도학원',
          confidence: 0.9,
        }),
      }),
    ]);
  });

  it('retains prior optional provenance when a repeated suggested import is partial', () => {
    const prior: ExistingGlossaryEntryForImport = {
      id: 'partial-id',
      termJa: '王女',
      termKo: '왕녀',
      category: 'character',
      status: 'suggested',
      importance: 4,
      confidence: 0.7,
      reading: 'おうじょ',
      notes: '왕위 계승자',
      sourceEpisodeNumber: 12,
      provenanceTranslationId: 'translation-12',
    };
    const plan = planAutomaticGlossaryImport(
      [
        {
          termJa: '王女',
          termKo: '왕녀',
          category: 'character',
          confidence: 0.8,
        },
      ],
      [prior]
    );

    expect(plan.updates[0]).toMatchObject({
      id: 'partial-id',
      existing: {
        reading: 'おうじょ',
        notes: '왕위 계승자',
        sourceEpisodeNumber: 12,
        provenanceTranslationId: 'translation-12',
      },
      input: { confidence: 0.8 },
    });
  });
});
