import type { ReaderLine } from '../../../src/modules/reader/domain/warning-lines';
import type { V2ReaderEpisodeResponse } from '@v2/types/api';

export type QualityWarning = NonNullable<
  NonNullable<V2ReaderEpisodeResponse['translation']>['qualityWarnings']
>[number];
export type QualitySeverity = QualityWarning['severity'];
export type QualitySection = ReaderLine['section'];

export interface WarningSummary {
  total: number;
  bySeverity: Record<QualitySeverity, number>;
  byCode: Array<{ code: string; count: number }>;
}

export interface WarningListItem {
  translationId: string;
  episodeId: string;
  episodeNumber: number;
  episodeTitleJa: string;
  episodeTitleKo: string | null;
  warnings: QualityWarning[];
}

export interface NovelQualityRescanSummary {
  scanned: number;
  cleared: number;
  flagged: number;
}

export const qualitySeverities = ['error', 'warning', 'info'] as const;

export const qualitySeverityLabels: Record<QualitySeverity, string> = {
  error: '오류',
  warning: '경고',
  info: '참고',
};

export const qualitySeverityTones: Record<QualitySeverity, string> = {
  error: 'v2-status-warn',
  warning: 'v2-status-warn',
  info: 'v2-status-dim',
};

export const qualitySectionLabels: Record<QualitySection, string> = {
  body: '본문',
  preface: '머리말',
  afterword: '후기',
};

const qualityWarningLabels: Record<string, string> = {
  EMPTY_OUTPUT: '빈 출력',
  SUSPICIOUSLY_SHORT: '비정상적으로 짧음',
  SUSPICIOUSLY_LONG: '비정상적으로 김',
  UNTRANSLATED_SEGMENTS: '잔여 일본어',
  PARAGRAPH_COUNT_MISMATCH: '문단 수 불일치',
  POSSIBLE_TRUNCATION: '중간 잘림 의심',
  GLOSSARY_MISMATCH: '용어집 불일치',
  CHUNK_DUPLICATE_LINES: '청크 중복 문장',
  LINE_OMISSION: '문단 누락 의심',
  POSSIBLE_LINE_OMISSION: '줄 누락 가능성',
  JAPANESE_PUNCTUATION_LEAK: '잔여 일본어 문장부호',
  SEVERE_LINE_OMISSION: '심각한 줄 누락',
  STRUCTURAL_MISMATCH: '줄 구조 불일치',
  BLANK_LINE_STRUCTURE_MISMATCH: '빈 줄 구조 불일치',
  API_TRUNCATION: 'API 응답 잘림',
};

export const qualityQueryKey = (profile: string | null, novelId: string) =>
  ['v2', 'translation-quality', profile, novelId] as const;

export function qualityWarningLabel(code: string) {
  return Object.hasOwn(qualityWarningLabels, code) ? qualityWarningLabels[code] : code;
}
