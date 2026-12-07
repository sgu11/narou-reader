import type { EditionOrigin } from '../api/schemas';

export function editionOrigin({
  promptFingerprint,
  replacesTranslationId,
  qualityRepair,
}: {
  promptFingerprint: string;
  replacesTranslationId: string | null;
  qualityRepair: unknown;
}): EditionOrigin {
  if (/^(?:glossary-spelling|glossary-repair):/.test(promptFingerprint)) return 'spelling';
  if (
    /^(?:web-line-repair|reviewed-repair|semantic-audit|punctuation-cleanup):/.test(
      promptFingerprint
    )
  )
    return 'reviewed-repair';
  if (promptFingerprint?.startsWith('residue-repair:')) return 'residue-repair';
  if (qualityRepair && typeof qualityRepair === 'object') {
    if (
      'webLineRepair' in qualityRepair ||
      'reviewedRepair' in qualityRepair ||
      'semanticAudit' in qualityRepair ||
      'punctuationCleanup' in qualityRepair
    )
      return 'reviewed-repair';
    if ('glossarySpelling' in qualityRepair) return 'spelling';
    if (
      replacesTranslationId &&
      'scriptResidue' in qualityRepair &&
      qualityRepair.scriptResidue &&
      typeof qualityRepair.scriptResidue === 'object' &&
      'contextualReview' in qualityRepair.scriptResidue &&
      'adopted' in qualityRepair.scriptResidue &&
      qualityRepair.scriptResidue.adopted === true
    )
      return 'residue-repair';
  }
  return replacesTranslationId ? 'retranslation' : 'initial';
}
