import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  episodes,
  jobRuns,
  novelGlossaryEntries,
  novels,
  translations,
  translationSessions,
} from '@/lib/db/schema';
import { createJobRun } from '@/modules/jobs/application/job-runs';
import type { JobExecutionContext } from '@/modules/jobs/application/job-queue';
import {
  parseSemanticAuditSuggestions,
  semanticAuditBatches,
  semanticAuditLines,
  verifySemanticAuditReplacement,
} from '@/modules/translation/application/semantic-audit';
import {
  applySemanticAuditSuggestions,
  getLatestSemanticAudit,
  runSemanticAuditJob,
  startSemanticAuditJob,
  type SemanticAuditJobPayload,
} from '@/modules/translation/application/semantic-audit-jobs';
import { expandConfirmedGlossaryTerms } from '@/modules/translation/domain/glossary-matching';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  enqueue: vi.fn(),
  runtime: vi.fn(),
  completion: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('@/modules/translation/application/resolve-server-workload-runtime', () => ({
  resolveServerWorkloadRuntime: mocks.runtime,
}));
vi.mock('@/modules/translation/infra/chat-completion', () => ({
  callChatCompletion: mocks.completion,
}));

const source = '　カークが静を見た。\n\nカークとは昔からの仲間だ。';
const draft = '　커크는 정(静)이 보였다.\r\n\r\n커크는 요새 만난 동료다.';
const lines = semanticAuditLines(source, draft);
const glossary = {
  termJa: 'カーク＝ライト',
  termKo: '커크=라이트',
  category: 'character' as const,
};
const terms = expandConfirmedGlossaryTerms([glossary]);
const modelItems = [
  {
    line: 1,
    category: 'actor_inversion',
    reason: '행동 주체가 뒤바뀌었습니다.',
    after: '커크가 정(静)을 보았다.',
  },
  {
    line: 3,
    category: 'idiom_literalism',
    reason: '오랜 사이를 나타냅니다.',
    after: '커크는 오랜 동료다.',
  },
];

describe('deterministic semantic audit filter', () => {
  it('accepts strict JSON or a single JSON fence and uses only physical source line references', () => {
    const invalidBlank = { ...modelItems[0], line: 2 };
    const invalidCategory = { ...modelItems[0], category: 'style' };
    const invalidReason = { ...modelItems[0], reason: '가'.repeat(161) };
    const encoded = JSON.stringify({
      suggestions: [invalidBlank, invalidCategory, invalidReason, ...modelItems],
    });
    const accepted = parseSemanticAuditSuggestions(
      '\u0060\u0060\u0060json\n' + encoded + '\n\u0060\u0060\u0060',
      lines,
      terms
    );
    expect(accepted).toEqual([
      { ...lines[0], ...modelItems[0], after: '　커크가 정(静)을 보았다.' },
      { ...lines[1], ...modelItems[1] },
    ]);
    expect(() => parseSemanticAuditSuggestions('Here it is ' + encoded, lines, terms)).toThrow();
    expect(() => parseSemanticAuditSuggestions('{"suggestions":null}', lines, terms)).toThrow();
    expect(parseSemanticAuditSuggestions('{"suggestions":[]}', lines, terms)).toEqual([]);
  });

  it.each([
    '커크가 정(静)을 보았다 カナ.',
    '커크가 정을 보았다.',
    '카크가 정(静)을 보았다.',
    '커크가 정(静)을\n보았다.',
    '커크가 정(静)을\u2028보았다.',
    '커크는 정(静)이 보였다.',
    ' ',
    '커크가 정(静)을 ' + '보았다 '.repeat(200),
  ])('rejects unsafe, implausible and unchanged replacement %j', (after) => {
    expect(verifySemanticAuditReplacement(lines[0], after, terms)).toBeNull();
  });

  it('allows removing preexisting residue but rejects introducing a second copy', () => {
    const row = { line: 1, source: 'カークが出た。', before: '커크가 나왔ダ.' };
    expect(verifySemanticAuditReplacement(row, '커크가 나왔다.', terms)).toBe('커크가 나왔다.');
    expect(verifySemanticAuditReplacement(row, '커크가 나왔ダ라고 했ダ.', terms)).toBeNull();
  });

  it('bounds JSON batches without splitting a physical line and rejects misaligned drafts', () => {
    const longRows = Array.from({ length: 8 }, (_, i) => ({
      line: (i + 1) * 2,
      source: 'あ'.repeat(3000),
      before: '가'.repeat(1200),
    }));
    const batches = semanticAuditBatches(longRows);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toEqual(longRows);
    for (const batch of batches) expect(JSON.stringify(batch).length).toBeLessThanOrEqual(12000);
    expect(semanticAuditBatches([{ ...longRows[0], source: 'あ'.repeat(12000) }])).toEqual([]);
    expect(() => semanticAuditLines(source, '번역 한 줄')).toThrow('unaligned');
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('semantic audit persisted workflow', () => {
  let database: Awaited<ReturnType<typeof createTestDb>>;
  let novelId: string;
  let episodeId: string;
  let editionId: string;
  const owner = randomUUID();
  const runtime = {
    providerKind: 'cpa',
    modelName: 'frozen-reviewer',
    profile: { reasoning: 'low', maxTokens: 4096 },
  };

  beforeAll(async () => {
    database = await createTestDb();
    mocks.getDb.mockReturnValue(database.db);
  });
  afterAll(async () => database?.cleanup());

  beforeEach(async () => {
    novelId = randomUUID();
    episodeId = randomUUID();
    editionId = randomUUID();
    mocks.enqueue
      .mockReset()
      .mockImplementation(async (kind, payload, options) =>
        createJobRun(
          { jobId: randomUUID(), jobType: kind, payload, ...options },
          options.admission.db
        )
      );
    mocks.runtime.mockReset().mockResolvedValue(runtime);
    mocks.completion.mockReset().mockResolvedValue({
      content: JSON.stringify({ suggestions: modelItems }),
      finishReason: 'stop',
    });
    await database.db.insert(novels).values({
      id: novelId,
      sourceId: novelId,
      titleJa: '物語',
      sourceUrl: 'https://example.test/audit/' + novelId,
    });
    await database.db.insert(episodes).values({
      id: episodeId,
      novelId,
      episodeNumber: 1,
      sourceEpisodeId: '1',
      sourceUrl: 'https://example.test/audit/1',
      normalizedTextJa: source,
      prefaceJa: '「前書き」',
      afterwordJa: '後書き。',
      rawHtmlChecksum: 'source-v1',
    });
    await database.db
      .insert(novelGlossaryEntries)
      .values({ ...glossary, novelId, status: 'confirmed' });
    await database.db.insert(translations).values({
      id: editionId,
      episodeId,
      isCanonical: true,
      targetLanguage: 'ko',
      provider: 'cpa',
      modelName: 'translator',
      promptVersion: 'v8',
      sourceChecksum: 'source-v1',
      status: 'available',
      translatedText: draft,
      translatedPreface: '「서문」',
      translatedAfterword: '후기.',
      qualityWarnings: [{ code: 'API_TRUNCATION', severity: 'info', message: 'Recovered' }],
    });
  });

  afterEach(async () => {
    await database.db.delete(jobRuns).where(eq(jobRuns.entityId, episodeId));
    await database.db.delete(novels).where(eq(novels.id, novelId));
  });

  const readJob = async (id: string) => {
    const [job] = await database.db.select().from(jobRuns).where(eq(jobRuns.id, id));
    return job;
  };
  const storedEditions = () =>
    database.db.select().from(translations).where(eq(translations.episodeId, episodeId));

  async function completeJob(jobId: string) {
    const payload = (await readJob(jobId)).payloadJson as SemanticAuditJobPayload;
    const context: JobExecutionContext<SemanticAuditJobPayload> = {
      job: {
        id: jobId,
        kind: 'translation.semantic-audit',
        payload,
        runner: 'inline',
        entityType: 'episode',
        entityId: episodeId,
        acceptedAt: new Date().toISOString(),
      },
      guard: { assertLease: vi.fn().mockResolvedValue(undefined) },
      updateProgress: async (progress) => {
        await database.db
          .update(jobRuns)
          .set({ resultJson: progress })
          .where(eq(jobRuns.id, jobId));
      },
    };
    const result = await runSemanticAuditJob(payload, context);
    await database.db
      .update(jobRuns)
      .set({ resultJson: result, status: 'completed' })
      .where(eq(jobRuns.id, jobId));
    return result;
  }

  it('freezes the Reviewer and reuses active and completed jobs per owner; force and failed jobs enqueue again', async () => {
    const jobId = await startSemanticAuditJob(episodeId, owner, { editionId });
    expect(await startSemanticAuditJob(episodeId, owner)).toBe(jobId);
    expect(mocks.runtime).toHaveBeenCalledExactlyOnceWith({ workload: 'compare' });
    expect((await readJob(jobId)).payloadJson).toMatchObject({
      episodeId,
      editionId,
      ownerUserId: owner,
      promptVersion: 'semantic-audit-v1',
      sourceChecksum: 'source-v1',
      runtime,
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    mocks.runtime.mockResolvedValueOnce({ ...runtime, modelName: 'new-setting' });
    const result = await completeJob(jobId);
    expect(result).toMatchObject({
      stage: 'completed',
      checkedLines: 2,
      totalLines: 2,
      modelName: runtime.modelName,
    });
    expect(mocks.completion).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        modelName: runtime.modelName,
        workload: 'compare',
        operation: 'translation.semantic-audit',
        temperature: 0.2,
        responseFormat: { type: 'json_object' },
        reasoning: 'low',
      })
    );
    const evidence = JSON.parse(mocks.completion.mock.calls[0][0].messages[1].content);
    expect(evidence.lines.map(({ line }: { line: number }) => line)).toEqual([1, 3]);
    expect(evidence.names).toContainEqual({ ja: 'カーク', ko: '커크' });
    expect(await startSemanticAuditJob(episodeId, owner)).toBe(jobId);
    expect(await getLatestSemanticAudit(episodeId, editionId, undefined, owner)).toMatchObject({
      jobId,
      status: 'completed',
      stale: false,
      suggestions: result.suggestions,
    });
    const anotherOwner = randomUUID();
    expect(await getLatestSemanticAudit(episodeId, undefined, jobId, anotherOwner)).toBeNull();
    await expect(
      applySemanticAuditSuggestions(
        episodeId,
        { jobId, patches: [{ line: 1, before: lines[0].before, after: modelItems[0].after }] },
        anotherOwner
      )
    ).rejects.toMatchObject({ code: 'not_found', status: 404 });

    const forced = await startSemanticAuditJob(episodeId, owner, { force: true });
    expect(forced).not.toBe(jobId);
    expect((await readJob(forced)).payloadJson).toMatchObject({
      runtime: { modelName: 'new-setting' },
    });
    await database.db.update(jobRuns).set({ status: 'failed' }).where(eq(jobRuns.id, forced));
    expect(await startSemanticAuditJob(episodeId, owner)).not.toBe(forced);
  });

  it('can force a new job even when the matching audit is already queued', async () => {
    const queued = await startSemanticAuditJob(episodeId, owner);
    const forced = await startSemanticAuditJob(episodeId, owner, { force: true });
    expect(forced).not.toBe(queued);
    expect((await readJob(forced)).dedupeKey).not.toBe((await readJob(queued)).dedupeKey);
    expect(await startSemanticAuditJob(episodeId, owner)).toBe(forced);
  });

  it('bounds the total accepted suggestions across batches and reports how many lines were checked', async () => {
    const longSource = 'カークが' + 'あ'.repeat(3900);
    const longDraft = '커크는 ' + '말'.repeat(1650);
    await database.db
      .update(episodes)
      .set({ normalizedTextJa: Array(8).fill(longSource).join('\n') })
      .where(eq(episodes.id, episodeId));
    await database.db
      .update(translations)
      .set({ translatedText: Array(8).fill(longDraft).join('\n') })
      .where(eq(translations.id, editionId));
    mocks.completion.mockImplementation(async (request) => {
      const { lines: presented } = JSON.parse(request.messages[1].content);
      const suggestions = (presented as { line: number }[]).map(({ line }) => ({
        line,
        category: 'actor_inversion',
        reason: '행동 주체가 뒤바뀌었습니다.',
        after: '커크가 ' + '말'.repeat(1650),
      }));
      return { content: JSON.stringify({ suggestions }), finishReason: 'stop' };
    });
    const jobId = await startSemanticAuditJob(episodeId, owner);
    const result = await completeJob(jobId);
    expect(result).toMatchObject({ stage: 'completed', checkedLines: 6, totalLines: 8 });
    expect(result.suggestions).toHaveLength(6);
    expect(mocks.completion).toHaveBeenCalledTimes(3);
  });

  it('publishes all checked lines as one archived canonical edition and re-lints author notes', async () => {
    const jobId = await startSemanticAuditJob(episodeId, owner);
    await completeJob(jobId);
    const patches = [
      { line: 1, before: lines[0].before, after: modelItems[0].after },
      { line: 3, before: lines[1].before, after: '커크는 오래 함께한 동료다.' },
    ];
    await expect(
      applySemanticAuditSuggestions(
        episodeId,
        {
          jobId,
          patches: [patches[0], { ...patches[1], after: '카크는 오래 함께한 동료다.' }],
        },
        owner
      )
    ).rejects.toMatchObject({ status: 422, code: 'invalid_replacement' });
    expect(await storedEditions()).toMatchObject([
      { id: editionId, isCanonical: true, translatedText: draft },
    ]);

    const receipt = await applySemanticAuditSuggestions(episodeId, { jobId, patches }, owner);
    expect(receipt).toMatchObject({
      origin: 'reviewed-repair',
      translatedText: '　커크가 정(静)을 보았다.\r\n\r\n커크는 오래 함께한 동료다.',
      translatedPreface: '「서문」',
      translatedAfterword: '후기.',
      qualityWarnings: expect.arrayContaining([
        expect.objectContaining({ code: 'API_TRUNCATION' }),
        expect.objectContaining({ code: 'JAPANESE_PUNCTUATION_LEAK' }),
      ]),
    });
    const saved = await storedEditions();
    expect(saved).toHaveLength(2);
    expect(saved.find((edition) => edition.isCanonical)).toMatchObject({
      id: receipt.editionId,
      replacesTranslationId: editionId,
      promptFingerprint: expect.stringMatching(/^semantic-audit:[a-f0-9]{64}$/),
      qualityRepair: { semanticAudit: { jobId, lines: [1, 3] } },
    });
    expect(saved.find(({ id }) => id === editionId)).toMatchObject({
      isCanonical: false,
      translatedText: draft,
    });
    expect(await getLatestSemanticAudit(episodeId, undefined, jobId, owner)).toMatchObject({
      stale: true,
    });
    await expect(
      applySemanticAuditSuggestions(episodeId, { jobId, patches }, owner)
    ).rejects.toMatchObject({ status: 409, code: 'stale_edition' });
  });

  it('rejects an active session, changed source, and stale input line before any publication', async () => {
    const jobId = await startSemanticAuditJob(episodeId, owner);
    const input = {
      jobId,
      patches: [{ line: 1, before: lines[0].before, after: modelItems[0].after }],
    };
    await expect(applySemanticAuditSuggestions(episodeId, input, owner)).rejects.toMatchObject({
      status: 409,
      code: 'invalid_audit',
    });
    await completeJob(jobId);
    await expect(
      applySemanticAuditSuggestions(
        episodeId,
        {
          jobId,
          patches: [{ ...input.patches[0], before: '바뀐 한국어.' }],
        },
        owner
      )
    ).rejects.toMatchObject({ status: 409, code: 'stale_line' });
    await database.db.insert(translationSessions).values({ novelId, modelName: 'translator' });
    await expect(applySemanticAuditSuggestions(episodeId, input, owner)).rejects.toThrow(
      /active translation session/
    );
    await database.db.delete(translationSessions).where(eq(translationSessions.novelId, novelId));
    await database.db
      .update(episodes)
      .set({ rawHtmlChecksum: 'source-v2' })
      .where(eq(episodes.id, episodeId));
    expect(await getLatestSemanticAudit(episodeId, editionId, undefined, owner)).toMatchObject({
      stale: true,
    });
    await expect(startSemanticAuditJob(episodeId, owner)).rejects.toMatchObject({
      code: 'stale_edition',
    });
    await expect(applySemanticAuditSuggestions(episodeId, input, owner)).rejects.toMatchObject({
      code: 'stale_edition',
    });
    expect(await storedEditions()).toHaveLength(1);
  });
});
