import {
  getTranslationLineStructure,
  hasMatchingLineStructure,
  splitTranslationLines,
} from '../domain/line-structure';

import { inspectResidue, type ResidueFinding } from '../domain/script-residue';
import { mapJapaneseCitations } from '../domain/indexed-lines';
import type { GlossaryText } from '../domain/glossary-usage';

import {
  expandConfirmedGlossaryTerms,
  glossaryTermsForSource,
  normalizeKoreanForMatching,
  sourceContainsGlossaryTerm,
  type GlossaryCheckTerm,
} from '../domain/glossary-matching';

export interface QualityWarning {
  code: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
}

export interface ValidationInput {
  sourceText: string;
  translatedText: string;
  chunkCount: number | null;
  confirmedTerms?: readonly GlossaryCheckTerm[];
  prefaceText?: string | null;
  translatedPreface?: string | null;
  afterwordText?: string | null;
  translatedAfterword?: string | null;
}

export const PUNCTUATION_WARNING_CODE = 'JAPANESE_PUNCTUATION_LEAK';
export const GLOSSARY_MISMATCH_WARNING_CODE = 'GLOSSARY_MISMATCH';

export function validateEditedTranslation(
  source: GlossaryText,
  draft: GlossaryText,
  chunkCount: number | null,
  confirmedTerms: readonly GlossaryCheckTerm[],
  previousWarnings: unknown
) {
  const warnings = validateTranslation({
    sourceText: source.body ?? '',
    translatedText: draft.body ?? '',
    prefaceText: source.preface,
    translatedPreface: draft.preface,
    afterwordText: source.afterword,
    translatedAfterword: draft.afterword,
    chunkCount,
    confirmedTerms,
  });
  if (Array.isArray(previousWarnings)) {
    for (const warning of previousWarnings) {
      if (
        warning?.code === 'API_TRUNCATION' &&
        warning.severity === 'info' &&
        typeof warning.message === 'string'
      )
        warnings.push(warning);
    }
  }
  return warnings;
}

export function findMissedGlossaryLines<T extends GlossaryCheckTerm>(
  sourceText: string,
  translatedText: string,
  confirmedTerms: readonly T[] = []
) {
  const applicable = glossaryTermsForSource(
    sourceText,
    expandConfirmedGlossaryTerms(confirmedTerms)
  );
  if (!applicable.length) return [];
  const aligned = hasMatchingLineStructure(sourceText, translatedText);
  const sourceLines = aligned ? splitTranslationLines(sourceText) : [];
  const targetLines = aligned
    ? splitTranslationLines(translatedText).map(({ text }) => normalizeKoreanForMatching(text))
    : [];
  const normalizedTarget = aligned ? '' : normalizeKoreanForMatching(translatedText);
  return applicable.flatMap((term) => {
    const normalizedKo = normalizeKoreanForMatching(term.termKo);
    if (!aligned)
      return normalizedTarget.includes(normalizedKo) ? [] : [{ term, lines: [] as number[] }];

    let occurrences = 0;
    const lines: number[] = [];
    for (const { text, index } of sourceLines) {
      if (!sourceContainsGlossaryTerm(text, term.termJa, term.implicitShortName)) continue;
      occurrences++;
      if (!targetLines[index].includes(normalizedKo)) lines.push(index + 1);
    }
    const matched = occurrences - lines.length;
    return matched === 0 || (occurrences >= 3 && matched * 2 < occurrences)
      ? [{ term, lines }]
      : [];
  });
}

export function findMissedGlossaryTerms<T extends GlossaryCheckTerm>(
  sourceText: string,
  translatedText: string,
  confirmedTerms?: readonly T[]
) {
  return findMissedGlossaryLines(sourceText, translatedText, confirmedTerms).map(
    ({ term }) => term
  );
}

export function validateTranslation(input: ValidationInput): QualityWarning[] {
  const warnings: QualityWarning[] = [];

  const emptyOutput = !input.translatedText.trim();
  if (emptyOutput) {
    warnings.push({
      code: 'EMPTY_OUTPUT',
      message: 'Translation output is empty',
      severity: 'error',
    });
  }

  if (!emptyOutput && input.sourceText.length > 0) {
    const ratio = input.translatedText.length / input.sourceText.length;
    if (ratio < 0.5) {
      warnings.push({
        code: 'SUSPICIOUSLY_SHORT',
        message: `Translation is ${Math.round(ratio * 100)}% of source length (expected ≥50%)`,
        severity: 'warning',
      });
    } else if (ratio > 2.0) {
      warnings.push({
        code: 'SUSPICIOUSLY_LONG',
        message: `Translation is ${Math.round(ratio * 100)}% of source length (expected ≤200%)`,
        severity: 'warning',
      });
    }
  }

  const source = {
    body: input.sourceText,
    preface: input.prefaceText ?? null,
    afterword: input.afterwordText ?? null,
  };
  const draft = {
    body: input.translatedText,
    preface: input.translatedPreface ?? null,
    afterword: input.translatedAfterword ?? null,
  };
  const residueWarning = buildResidueWarning(inspectResidue(source, draft).findings);
  if (residueWarning) warnings.push(residueWarning);

  let punctuationCount = 0;
  const punctuationLines: string[] = [];
  for (const section of ['preface', 'body', 'afterword'] as const) {
    const text = draft[section];
    if (!text || !japanesePunctuation.test(text)) continue;
    for (const { text: line, index } of splitTranslationLines(text)) {
      const count = detectJapanesePunctuationLeaks(line).length;
      if (!count) continue;
      punctuationCount += count;
      if (punctuationLines.length < 10) punctuationLines.push(`${section} ${index + 1}`);
    }
  }
  if (punctuationCount > 0) {
    warnings.push({
      code: PUNCTUATION_WARNING_CODE,
      message: `Found ${punctuationCount} leaked Japanese punctuation character(s): ${punctuationLines.join(', ')}`,
      severity: 'info',
    });
  }

  if (emptyOutput) return warnings;

  const sourceStructure = getTranslationLineStructure(input.sourceText);
  const translatedStructure = getTranslationLineStructure(input.translatedText);
  if (!hasMatchingLineStructure(input.sourceText, input.translatedText)) {
    if (sourceStructure.lineCount !== translatedStructure.lineCount) {
      warnings.push({
        code: 'PARAGRAPH_COUNT_MISMATCH',
        message:
          `Source has ${sourceStructure.lineCount} newline-separated line segment(s), ` +
          `translation has ${translatedStructure.lineCount}`,
        severity: 'warning',
      });
    } else {
      warnings.push({
        code: 'BLANK_LINE_STRUCTURE_MISMATCH',
        message:
          'Translation has the same number of line segments but different blank-line positions',
        severity: 'warning',
      });
    }
  } else {
    const omittedLineNumbers = findSeverelyOmittedLines(input.sourceText, input.translatedText);
    if (omittedLineNumbers.length > 0) {
      const sample = omittedLineNumbers.slice(0, 5).join(', ');
      warnings.push({
        code: 'SEVERE_LINE_OMISSION',
        message: `Found ${omittedLineNumbers.length} severely compressed or omitted line(s) (lines ${sample})`,
        severity: 'warning',
      });
    }
    const severeSet = new Set(omittedLineNumbers);
    const softOmittedLines = findSoftOmittedLines(input.sourceText, input.translatedText).filter(
      (line) => !severeSet.has(line)
    );
    if (softOmittedLines.length > 0) {
      const sample = softOmittedLines.slice(0, 5).join(', ');
      warnings.push({
        code: 'POSSIBLE_LINE_OMISSION',
        message: `Found ${softOmittedLines.length} potentially compressed line(s) (lines ${sample})`,
        severity: 'info',
      });
    }
  }

  if (hasPossibleTailTruncation(input.sourceText, input.translatedText)) {
    warnings.push({
      code: 'POSSIBLE_TRUNCATION',
      message: 'Translation may be truncated (no sentence-ending punctuation found near end)',
      severity: 'warning',
    });
  }

  if (input.confirmedTerms) {
    const missed = findMissedGlossaryLines(
      input.sourceText,
      input.translatedText,
      input.confirmedTerms
    );
    if (missed.length > 0) {
      warnings.push({
        code: GLOSSARY_MISMATCH_WARNING_CODE,
        message: `${missed.length} glossary spelling mismatch(es): ${missed
          .slice(0, 5)
          .map(({ term, lines }) =>
            lines.length
              ? `${term.termJa} (lines ${lines.slice(0, 5).join(', ')}${lines.length > 5 ? ', …' : ''})`
              : term.termJa
          )
          .join(', ')}`,
        severity: 'info',
      });
    }
  }

  if (input.chunkCount && input.chunkCount > 1) {
    const lines = splitTranslationLines(input.translatedText).filter((line) => !line.isBlank);
    const source = hasMatchingLineStructure(input.sourceText, input.translatedText)
      ? splitTranslationLines(input.sourceText)
      : undefined;
    let duplicateCount = 0;
    for (let i = 1; i < lines.length; i++) {
      const current = lines[i];
      const previous = lines[i - 1];
      if (current.text.length <= 20 || current.text !== previous.text) continue;
      if (source && source[current.index].text.trim() === source[previous.index].text.trim())
        continue;
      duplicateCount++;
    }
    if (duplicateCount > 0) {
      warnings.push({
        code: 'CHUNK_DUPLICATE_LINES',
        message: `Found ${duplicateCount} consecutive duplicate line(s), possibly from chunk boundary overlap`,
        severity: 'warning',
      });
    }
  }

  return warnings;
}

const tailClosers = /[\s”’"」』）)\]】〕〉》\u200b]+$/u;

function hasPossibleTailTruncation(source: string, target: string): boolean {
  if (target.length <= 100) return false;
  const sourceTail = source.trimEnd().replace(tailClosers, '');
  if (!/[。.!?！？]$/u.test(sourceTail)) return false;
  const targetTail = target.trimEnd();
  if (/[」』]$/u.test(source.trimEnd()) && /[”’"」』]$/u.test(targetTail)) return false;
  const targetContent = targetTail.replace(tailClosers, '');
  return !/(?:[다요죠지까네군자임음됨함.!?。！？…—–―─]|계속|끝)$/u.test(targetContent);
}

const RETRYABLE_CODES = new Set([
  'EMPTY_OUTPUT',
  'PARAGRAPH_COUNT_MISMATCH',
  'BLANK_LINE_STRUCTURE_MISMATCH',
  'POSSIBLE_TRUNCATION',
  'SUSPICIOUSLY_SHORT',
  'SEVERE_LINE_OMISSION',
]);

export const RESIDUE_WARNING_CODE = 'UNTRANSLATED_SEGMENTS';

export function buildResidueWarning(findings: readonly ResidueFinding[]): QualityWarning | null {
  if (findings.length === 0) return null;
  return {
    code: RESIDUE_WARNING_CODE,
    severity: 'warning',
    message:
      'Review remaining Japanese-script fragments: ' +
      findings
        .slice(0, 10)
        .map(({ section, line }) => `${section} ${line}`)
        .join(', '),
  };
}

export function detectUntranslatedJapaneseSegments(
  translatedText: string,
  sourceText = ''
): string[] {
  return inspectResidue(
    { body: sourceText, preface: null, afterword: null },
    { body: translatedText, preface: null, afterword: null }
  ).findings.flatMap((f) => f.fragments);
}

const japanesePunctuation = /[。、「」『』]/u;

export function detectJapanesePunctuationLeaks(translatedText: string): string[] {
  if (!japanesePunctuation.test(translatedText)) return [];
  const withoutCitations = translatedText.replace(/[^\r\n]+/gu, (line) =>
    mapJapaneseCitations(line, () => '')
  );
  return withoutCitations.match(/[。、「」『』]/gu) ?? [];
}

export function findSeverelyOmittedLines(sourceText: string, translatedText: string): number[] {
  const sourceLines = splitTranslationLines(sourceText);
  const targetLines = splitTranslationLines(translatedText);
  if (sourceLines.length !== targetLines.length) return [];

  const omitted: number[] = [];
  for (let i = 0; i < sourceLines.length; i += 1) {
    const srcLen = sourceLines[i].text.trim().length;
    if (srcLen <= 60) continue;
    const dstLen = targetLines[i].text.trim().length;
    if (dstLen < srcLen * 0.2) {
      omitted.push(i + 1);
    }
  }
  return omitted;
}

export function findSoftOmittedLines(sourceText: string, translatedText: string): number[] {
  const sourceLines = splitTranslationLines(sourceText);
  const targetLines = splitTranslationLines(translatedText);
  if (sourceLines.length !== targetLines.length) return [];

  const flagged: number[] = [];
  for (let i = 0; i < sourceLines.length; i += 1) {
    const src = sourceLines[i].text.trim();
    if (src.length <= 30) continue;
    if (src.startsWith('<<<') && src.endsWith('>>>')) continue;
    const dst = targetLines[i].text.trim();
    if (dst.length < src.length * 0.35) {
      flagged.push(i + 1);
      continue;
    }
    const jpSentences = (src.match(/[。！？]+/g) ?? []).length;
    const koSentences = (dst.match(/[.!?。！？…]+/g) ?? []).length;
    if (jpSentences >= 3 && koSentences <= 1 && dst.length < src.length * 0.6) {
      flagged.push(i + 1);
    }
  }
  return flagged;
}

export function countRetryableIssues(
  warnings: QualityWarning[],
  hadApiTruncation: boolean
): number {
  let count = warnings.filter((w) => RETRYABLE_CODES.has(w.code)).length;
  if (hadApiTruncation) count += 1;
  return count;
}

export function shouldRetryTranslation(input: {
  warnings: QualityWarning[];
  hadApiTruncation: boolean;
  isChunked: boolean;
  attempt: number;
}): boolean {
  if (input.attempt > 0) return false;
  if (input.isChunked) return false;
  return countRetryableIssues(input.warnings, input.hadApiTruncation) > 0;
}
