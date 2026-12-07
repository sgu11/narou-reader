import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  buildMqmAnnotationTemplate,
  buildMqmBlindBatch,
  parseMqmAnnotationCsv,
  serializeMqmAnnotationCsv,
  serializeMqmAnnotationsJsonl,
  serializeMqmBatchJsonl,
} from '@/modules/translation/application/mqm';

const scriptPath = resolve(process.cwd(), 'scripts/mqm.ts');

function runMqm(args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', scriptPath, ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 10_000,
  });
}

function completedAnnotations(batch: ReturnType<typeof buildMqmBlindBatch>, annotatorId: string) {
  const rows = buildMqmAnnotationTemplate(batch, annotatorId);
  for (const row of rows) {
    row.status = 'completed';
    row.annotated_at = '2026-07-30T10:15:00.000Z';
  }
  return parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
}

describe('mqm CLI acceptance gate', () => {
  it('documents the explicit pilot escape and never labels it acceptance', () => {
    const result = runMqm(['--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[--pilot]');
    expect(result.stdout).toContain('Default mode is acceptance');
    expect(result.stdout).toContain('PILOT ONLY');
    expect(result.stdout).not.toContain('--allow-single-annotator]');
  });

  it('accepts one complete human reviewer and labels pilot scores as non-acceptance', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'shosetu-mqm-cli-'));
    try {
      const batch = buildMqmBlindBatch({
        batchId: 'cli-batch',
        blindSeed: 'seed',
        candidates: [
          {
            episodeId: 'episode-1',
            episodeNumber: 1,
            sourceText: '原文',
            translations: [
              { systemId: 'model-a', translatedText: '번역' },
              { systemId: 'model-b', translatedText: '다른 번역' },
            ],
          },
        ],
      });
      batch.manifest.benchmarkEvidence = {
        artifactSchemaVersion: 'translation-benchmark-v2',
        pipelineContractVersion: 'translation-pipeline-contract-v2',
        pipelineFingerprint: `sha256:${'0'.repeat(64)}`,
      };
      const humanAnnotations = completedAnnotations(batch, 'annotator-a');
      const llmAnnotations = humanAnnotations.map((annotation) => ({
        ...annotation,
        annotationId: `${annotation.annotationId}:llm`,
        annotatorId: 'llm-reviewer',
        reviewer: {
          kind: 'llm' as const,
          provider: 'cpa',
          route: 'https://cpa.example.com/v1',
          modelName: 'gpt-5.6-luna',
          returnedModelName: 'gpt-5.6-luna',
          promptVersion: 'mqm-review-v1',
          reasoningEffort: 'unknown' as const,
        },
      }));
      const annotations = [...humanAnnotations, ...llmAnnotations];
      const batchPath = join(directory, 'batch.jsonl');
      const annotationsPath = join(directory, 'annotations.jsonl');
      const acceptanceOut = join(directory, 'acceptance.json');
      const pilotOut = join(directory, 'pilot.json');
      await writeFile(batchPath, serializeMqmBatchJsonl(batch));
      await writeFile(annotationsPath, serializeMqmAnnotationsJsonl(annotations));

      const acceptance = runMqm([
        'score',
        '--input',
        annotationsPath,
        '--batch',
        batchPath,
        '--out',
        acceptanceOut,
      ]);
      expect(acceptance.status).toBe(0);
      await expect(readFile(acceptanceOut, 'utf8')).resolves.toContain(
        '"acceptanceEligible": true'
      );
      await expect(readFile(acceptanceOut, 'utf8')).resolves.toContain(
        '"evaluationMode": "acceptance"'
      );
      await expect(readFile(acceptanceOut, 'utf8')).resolves.toContain(
        `"completedAnnotations": ${humanAnnotations.length}`
      );

      const pilot = runMqm([
        'score',
        '--input',
        annotationsPath,
        '--batch',
        batchPath,
        '--out',
        pilotOut,
        '--pilot',
      ]);
      expect(pilot.status).toBe(0);
      expect(pilot.stdout).toContain('PILOT ONLY — non-acceptance');
      await expect(readFile(pilotOut, 'utf8')).resolves.toContain('"acceptanceEligible": false');
      await expect(readFile(pilotOut, 'utf8')).resolves.toContain('"evaluationMode": "pilot"');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
