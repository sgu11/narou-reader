import { describe, expect, it } from 'vitest';
import {
  buildMqmAnnotationTemplate,
  buildMqmBlindBatch,
  parseMqmAnnotationCsv,
  serializeMqmAnnotationCsv,
  type MqmCsvRow,
  type MqmReviewer,
} from '@/modules/translation/application/mqm';
import { buildMqmReviewerCalibrationReport } from '@/modules/translation/application/mqm-calibration';

function completePanel(
  batch: ReturnType<typeof buildMqmBlindBatch>,
  annotatorId: string,
  reviewer: MqmReviewer,
  mutate?: (rows: MqmCsvRow[]) => void
) {
  const rows = buildMqmAnnotationTemplate(batch, annotatorId, reviewer);
  for (const row of rows) {
    row.status = 'completed';
    row.annotated_at = '2026-07-31T10:15:00.000Z';
  }
  mutate?.(rows);
  return parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
}

describe('MQM reviewer calibration', () => {
  it('ranks complete LLM panels against exactly one human reference', () => {
    const batch = buildMqmBlindBatch({
      batchId: 'calibration-round',
      blindSeed: 'seed',
      evaluationMode: 'pilot',
      candidates: [
        {
          episodeId: 'episode-1',
          episodeNumber: 1,
          sourceText: '原文',
          translations: [
            { systemId: 'translator-a', translatedText: '번역 A' },
            { systemId: 'translator-b', translatedText: '번역 B' },
          ],
        },
      ],
    });
    const issue = [
      {
        category: 'accuracy',
        subcategory: 'mistranslation',
        severity: 'major',
      },
    ];
    const human = completePanel(batch, 'human', { kind: 'human' }, (rows) => {
      rows[0]!.issues_json = JSON.stringify(issue);
    });
    const matching = completePanel(
      batch,
      'llm-qwen',
      {
        kind: 'llm',
        provider: 'cpa',
        route: 'https://cpa.example.com/v1',
        modelName: 'qwen3.8-max-preview',
        returnedModelName: 'qwen3.8-max-preview',
        promptVersion: 'mqm-review-v1',
        reasoningEffort: 'low',
      },
      (rows) => {
        rows[0]!.issues_json = JSON.stringify(issue);
      }
    );
    const missing = completePanel(batch, 'llm-luna', {
      kind: 'llm',
      provider: 'cpa',
      route: 'https://cpa.example.com/v1',
      modelName: 'gpt-5.6-luna',
      returnedModelName: 'gpt-5.6-luna',
      promptVersion: 'mqm-review-v1',
      reasoningEffort: 'unknown',
    });

    const report = buildMqmReviewerCalibrationReport({
      batch,
      annotations: [...human, ...matching, ...missing],
      roundId: 'round-1',
      holdout: true,
      generatedAt: '2026-07-31T11:00:00.000Z',
    });

    expect(report.provisionalBestAnnotatorId).toBe('llm-qwen');
    expect(report.selectionStatus).toBe('holdout-round-needs-replication');
    expect(report.candidates[0]!.metrics).toMatchObject({
      exactDecisionAgreement: 1,
      issuePrecision: 1,
      issueRecall: 1,
      meanAbsolutePenaltyDifference: 0,
    });
    expect(report.candidates[1]!.metrics.issueFalseNegatives).toBe(1);
  });

  it('refuses calibration without one complete human panel', () => {
    const batch = buildMqmBlindBatch({
      batchId: 'no-human',
      blindSeed: 'seed',
      evaluationMode: 'pilot',
      candidates: [
        {
          episodeId: 'episode-1',
          episodeNumber: 1,
          sourceText: '原文',
          translations: [{ systemId: 'translator-a', translatedText: '번역' }],
        },
      ],
    });
    const llm = completePanel(batch, 'llm', {
      kind: 'llm',
      provider: 'cpa',
      route: 'https://cpa.example.com/v1',
      modelName: 'gpt-5.6-luna',
      promptVersion: 'mqm-review-v1',
      reasoningEffort: 'unknown',
    });

    expect(() =>
      buildMqmReviewerCalibrationReport({
        batch,
        annotations: llm,
        roundId: 'round-1',
        holdout: false,
      })
    ).toThrow(/exactly one complete human panel/);
  });
});
