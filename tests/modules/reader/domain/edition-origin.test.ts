import { expect, it } from 'vitest';
import { editionOrigin } from '@/modules/reader/domain/edition-origin';

it.each([
  ['legacy', null, { scriptResidue: { adopted: true } }, 'initial'],
  ['hash', 'old', { scriptResidue: { adopted: true } }, 'retranslation'],
  [
    'hash',
    'old',
    { scriptResidue: { adopted: true, contextualReview: { adoptedLines: 1 } } },
    'residue-repair',
  ],
  ['glossary-spelling:hash', 'old', { reviewedRepair: {} }, 'spelling'],
  ['reviewed-repair:hash', 'old', { glossarySpelling: {} }, 'reviewed-repair'],
  ['web-line-repair:hash', 'old', {}, 'reviewed-repair'],
  ['semantic-audit:hash', 'old', { glossarySpelling: {} }, 'reviewed-repair'],
  ['legacy', 'old', { semanticAudit: {} }, 'reviewed-repair'],
  ['punctuation-cleanup:hash', 'old', { glossarySpelling: {} }, 'reviewed-repair'],
  ['legacy', 'old', { punctuationCleanup: {} }, 'reviewed-repair'],
  ['glossary-repair:hash', 'old', { punctuationCleanup: {} }, 'spelling'],
  ['glossary-spelling:hash', 'old', { semanticAudit: {} }, 'spelling'],
] as const)(
  'derives origin for fingerprint %s and replacement %s',
  (promptFingerprint, replacesTranslationId, qualityRepair, expected) => {
    expect(editionOrigin({ promptFingerprint, replacesTranslationId, qualityRepair })).toBe(
      expected
    );
  }
);
