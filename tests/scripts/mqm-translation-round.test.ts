import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const scriptPath = resolve(process.cwd(), 'scripts/mqm-translation-round.ts');
const sourceText = 'これはテスト用の文章です。';

function runRound(args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', scriptPath, ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      CPA_KEY: 'test-only-key',
      CPA_API_URL: 'https://cpa.example.test/v1',
      DATABASE_URL: 'postgresql://localhost/shosetu_reader_test',
    },
  });
}

function receipt(modelName: 'qwen3.8-max-preview' | 'gpt-5.6-luna') {
  const qwen = modelName === 'qwen3.8-max-preview';
  return {
    source: 'fresh-cpa',
    modelName,
    provider: 'cpa',
    returnedModelName: modelName,
    requestedReasoning: qwen ? 'low' : 'off',
    providerEffectiveReasoning: qwen ? 'low' : null,
    reasoningParameterMode: qwen ? 'set' : 'omit',
    finishReason: 'stop',
    durationMs: 100,
    inputTokens: 10,
    outputTokens: 10,
    reasoningTokens: qwen ? 1 : 0,
    warningCount: 0,
    errorCount: 0,
    lineStructureMatches: true,
    attemptCount: 1,
    qualityRetryAdopted: false,
    reusedPriorReceipt: false,
  };
}

describe('MQM translation round resume', () => {
  it('reuses only frozen clean candidates and emits a deterministic private packet', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'shosetu-mqm-round-'));
    try {
      const inputPath = join(directory, 'snapshot.json');
      const resumePath = join(directory, 'resume.json');
      const outDir = join(directory, 'packet');
      const snapshot = {
        novelId: '11111111-1111-4111-8111-111111111111',
        novelTitle: '테스트 소설',
        episode: {
          id: '22222222-2222-4222-8222-222222222222',
          episodeNumber: 1,
          titleJa: '第一話',
          sourceText,
        },
        baseline: {
          provider: 'deepseek-native',
          modelName: 'deepseek/deepseek-v4-flash',
          translatedText: '이것은 테스트용 문장입니다.',
          promptVersion: 'v2',
          promptFingerprint: 'prompt-fingerprint',
          globalPrompt: '',
          glossarySnapshot: '',
          contextPack: '',
        },
      };
      const resume = {
        schemaVersion: 'mqm-translation-calibration-round-v1',
        generatedAt: '2026-07-31T00:00:00.000Z',
        packetCreatedAt: '2026-07-31T00:00:00.000Z',
        evaluationMode: 'pilot',
        novelId: snapshot.novelId,
        novelTitle: snapshot.novelTitle,
        blindSeed: 'fixed-blind-seed',
        baselineContract: {
          modelName: snapshot.baseline.modelName,
          provider: snapshot.baseline.provider,
          promptVersion: snapshot.baseline.promptVersion,
          promptFingerprint: snapshot.baseline.promptFingerprint,
          contextPackSha256: `sha256:${createHash('sha256').update('').digest('hex')}`,
        },
        receipts: [receipt('qwen3.8-max-preview'), receipt('gpt-5.6-luna')],
        candidates: [
          {
            episodeId: snapshot.episode.id,
            episodeNumber: 1,
            titleJa: snapshot.episode.titleJa,
            sourceText,
            translations: [
              {
                systemId: snapshot.baseline.modelName,
                translatedText: snapshot.baseline.translatedText,
              },
              { systemId: 'qwen3.8-max-preview', translatedText: '테스트를 위한 문장입니다.' },
              { systemId: 'gpt-5.6-luna', translatedText: '이 문장은 테스트용입니다.' },
            ],
          },
        ],
      };
      await writeFile(inputPath, `${JSON.stringify(snapshot)}\n`, { mode: 0o600 });
      await writeFile(resumePath, `${JSON.stringify(resume)}\n`, { mode: 0o600 });

      const args = [
        '--input',
        inputPath,
        '--models',
        'qwen3.8-max-preview,gpt-5.6-luna',
        '--batch-id',
        'deterministic-round',
        '--out-dir',
        outDir,
        '--resume',
        resumePath,
      ];
      const first = runRound(args);
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('PILOT ONLY packet prepared');
      const batchPath = join(outDir, 'mqm-batch.jsonl');
      const firstBatch = await readFile(batchPath, 'utf8');
      expect((await stat(batchPath)).mode & 0o777).toBe(0o600);
      const privateRoundPath = join(outDir, 'private/translation-round.json');
      const privateRound = JSON.parse(await readFile(privateRoundPath, 'utf8'));
      expect(privateRound.invocationInputSha256).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(privateRound.receipts.slice(1)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ modelName: 'qwen3.8-max-preview', reusedPriorReceipt: true }),
          expect.objectContaining({ modelName: 'gpt-5.6-luna', reusedPriorReceipt: true }),
        ])
      );

      const second = runRound([...args.slice(0, -1), privateRoundPath]);
      expect(second.status, second.stderr).toBe(0);
      await expect(readFile(batchPath, 'utf8')).resolves.toBe(firstBatch);

      const changedSnapshot = {
        ...snapshot,
        baseline: { ...snapshot.baseline, promptFingerprint: 'changed-prompt' },
      };
      await writeFile(inputPath, `${JSON.stringify(changedSnapshot)}\n`, { mode: 0o600 });
      const rejected = runRound([...args.slice(0, -1), privateRoundPath]);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain(
        'does not match the frozen source, baseline, or prompt context'
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
