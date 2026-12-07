import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { episodes, novels, translations, translationSessions } from '@/lib/db/schema';
import { env } from '@/lib/env';
import { NOCTURNE_TRANSLATION_MODEL } from '@/modules/translation/domain/provider-routing';
import { queueNovelResidueRepairs } from '@/modules/translation/application/queue-novel-residue-repairs';
import { getResidueEdition } from '@/modules/translation/application/residue-edition';
import {
  requestTranslation,
  processQueuedTranslation,
  type TranslationJobPayload,
} from '@/modules/translation/application/request-translation';
import {
  ActiveTranslationSessionError,
  advanceSession,
  createTranslationSession,
} from '@/modules/translation/application/translation-sessions';
import { createTestDb } from '../../../helpers/db';
import type { TranslationRequest } from '@/modules/translation/domain/provider';

const mock = vi.hoisted(() => ({
  getDb: vi.fn(),
  enqueue: vi.fn(),
  translate: vi.fn(),
  invokedModels: [] as string[],
  model: 'worker-model',
  user: '00000000-0000-0000-0000-000000000099',
}));
vi.mock('@/lib/db/client', () => ({ getDb: mock.getDb }));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => mock.user,
}));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mock.enqueue }),
}));
vi.mock('@/modules/events/application/publish-event', () => ({ publishNovelEvent: vi.fn() }));
vi.mock('@/modules/translation/application/server-model-settings', () => ({
  getServerModelSettings: async () => ({
    modelName: mock.model,
    workloadOverrides: { compare: 'review-model' },
    globalPrompt: 'Shared fixture prompt',
  }),
}));
vi.mock('@/modules/translation/infra/model-catalog', () => ({
  isSupportedTranslationModel: async () => true,
}));
vi.mock('@/modules/translation/infra/translation-provider-factory', () => ({
  resolveProviderKind: () => env.TRANSLATION_PROVIDER,
  createTranslationProvider: (modelName: string) => ({
    modelName,
    provider: env.TRANSLATION_PROVIDER,
    translate: (request: unknown) => {
      mock.invokedModels.push(modelName);
      return mock.translate(request);
    },
  }),
  validateFrozenTranslationRuntimeProfile: async () => ({ status: 'known' }),
  validateFrozenWorkloadRuntimeProfile: async () => ({ status: 'known' }),
}));

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'passes HTML emphasis to standalone, legacy queued, and session translation requests',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    mock.enqueue.mockReset();
    mock.translate.mockReset();
    const novelId = randomUUID();
    const [standaloneId, legacyId, sessionEpisodeId] = Array.from({ length: 3 }, () =>
      randomUUID()
    );
    const sourceText = '運よく資料を見つけた。';
    const rawTextJa =
      '<p><ruby>運よく<rt>・・・</rt></ruby><ruby>資料<rt>データ</rt></ruby>を見つけた。</p>';
    mock.translate.mockResolvedValue({
      provider: env.TRANSLATION_PROVIDER,
      modelName: mock.model,
      translatedText: '운 좋게(・・・) 자료를 찾았다.',
      finishReason: 'stop',
    });

    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test/emphasis/' + novelId,
        titleJa: '作品',
      });
      await db.insert(episodes).values(
        [standaloneId, legacyId, sessionEpisodeId].map((id, index) => ({
          id,
          novelId,
          sourceEpisodeId: String(index + 1),
          episodeNumber: index + 1,
          sourceUrl: 'https://example.test/emphasis/' + id,
          rawHtmlChecksum: 'emphasis-v1',
          normalizedTextJa: sourceText,
          rawTextJa,
          fetchStatus: 'fetched' as const,
        }))
      );

      await requestTranslation(standaloneId);
      await requestTranslation(legacyId);
      const [, firstJob] = mock.enqueue.mock.calls.find(
        ([kind]) => kind === 'translation.episode'
      )!;
      const [, oldJob] = mock.enqueue.mock.calls.find(
        ([kind, payload]) => kind === 'translation.episode' && payload.episodeId === legacyId
      )!;
      expect(firstJob).toMatchObject({
        sourceText,
        authorEmphasis: ['運よく'],
        authorReadings: [{ base: '資料', reading: 'データ' }],
      });

      await db.update(episodes).set({ rawTextJa: null }).where(eq(episodes.id, standaloneId));
      await expect(processQueuedTranslation(firstJob)).resolves.toBe('available');
      await expect(
        processQueuedTranslation({ ...oldJob, authorEmphasis: undefined })
      ).resolves.toBe('available');

      await createTranslationSession(novelId, [sessionEpisodeId]);
      const [, advance] = mock.enqueue.mock.calls.find(
        ([kind]) => kind === 'translation.session-advance'
      )!;
      await advanceSession(advance);

      expect(mock.translate).toHaveBeenCalledTimes(3);
      for (const [request] of mock.translate.mock.calls) {
        expect(request.sourceText).toBe(sourceText);
        expect(request.activeReference).toContain('Author-supplied emphasis dots');
        expect(request.activeReference).toContain('- 運よく');
        expect(request.activeReference).toContain('- 資料 (データ)');
      }
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'processes two titles concurrently and repairs only aligned suspect lines before publication',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    mock.enqueue.mockReset();
    mock.translate.mockReset();
    const titles = [randomUUID(), randomUUID()];
    const chapterIds = [randomUUID(), randomUUID()];
    const sourceA = `出発。\n\n${'彼は城の門まで走った。'.repeat(8)}\n到着。\n馬`;
    const sourceB = '扉が開く。\n\nゆっくり閉まる。';
    const arrived = new Set<string>();
    const gate = Promise.withResolvers<void>();
    const output = (translatedText: string) => ({
      provider: env.TRANSLATION_PROVIDER,
      modelName: mock.model,
      translatedText,
      finishReason: 'stop',
    });
    const expanded =
      '그는 숨을 고르며 굳게 닫힌 성문까지 힘껏 달렸다. 뒤에서 들리던 발소리가 조금씩 멀어졌지만 멈출 수는 없었다.';
    mock.translate.mockImplementation(async (request: TranslationRequest) => {
      if (!request.retryDiagnostics) {
        arrived.add(request.sourceText);
        await gate.promise;
        return output(
          request.sourceText === sourceA ? '출발.\n\n짧다.\n도착.\n馬' : '문이 열렸다.'
        );
      }
      if (request.singleAttempt) {
        expect(request.sourceText.split('\n').map((line) => line.match(/^\[\d+\]/)?.[0])).toEqual([
          '[2]',
          '[4]',
        ]);
        return output(`[2] ${expanded}\n[4] 말`);
      }
      expect(request.sourceText).toBe(sourceB);
      expect(request.retryDiagnostics).toContain('Line count mismatch');
      return output('문이 열렸다.');
    });

    let outcomes: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      await db.insert(novels).values(
        titles.map((id) => ({
          id,
          sourceId: id,
          sourceUrl: 'https://example.test/' + id,
          titleJa: '作品',
        }))
      );
      await db.insert(episodes).values(
        chapterIds.map((id, index) => ({
          id,
          novelId: titles[index],
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://example.test/chapter/' + id,
          rawHtmlChecksum: 'v1',
          normalizedTextJa: index === 0 ? sourceA : sourceB,
          fetchStatus: 'fetched' as const,
        }))
      );
      await Promise.all(chapterIds.map((id) => requestTranslation(id)));
      const jobs = mock.enqueue.mock.calls
        .filter(([type]) => type === 'translation.episode')
        .map(([, payload]) => payload as TranslationJobPayload);
      expect(jobs).toHaveLength(2);
      expect(jobs.map((job) => job.globalPrompt)).toEqual([
        'Shared fixture prompt',
        'Shared fixture prompt',
      ]);
      outcomes = Promise.allSettled(jobs.map((job) => processQueuedTranslation(job)));
      await vi.waitFor(() => expect(arrived).toEqual(new Set([sourceA, sourceB])));
      gate.resolve();
      await outcomes;
      const [[complete], [failed]] = await Promise.all(
        chapterIds.map((id) => db.select().from(translations).where(eq(translations.episodeId, id)))
      );
      expect(complete).toMatchObject({
        status: 'available',
        translatedText: `출발.\n\n${expanded}\n도착.\n말`,
      });
      expect(failed).toMatchObject({
        status: 'failed',
        errorCode: 'TRANSLATION_ERROR',
        isCanonical: false,
      });
      expect(failed.errorMessage).toContain('line structure');
      expect(mock.translate).toHaveBeenCalledTimes(4);
    } finally {
      gate.resolve();
      await outcomes;
      for (const id of titles) await db.delete(novels).where(eq(novels.id, id));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'pins Nocturne standalone and session jobs and fences an old model before it calls the provider',
  async () => {
    const { db, cleanup } = await createTestDb();
    const priorProvider = env.TRANSLATION_PROVIDER;
    env.TRANSLATION_PROVIDER = 'opencode-go';
    mock.getDb.mockReturnValue(db);
    mock.enqueue.mockClear();
    mock.translate.mockClear();
    const novelId = randomUUID();
    const chapterIds = [randomUUID(), randomUUID()];
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceSite: 'nocturne',
        sourceId: novelId,
        sourceUrl: 'https://example.org/' + novelId,
        titleJa: '作品',
      });
      await db.insert(episodes).values(
        chapterIds.map((id, index) => ({
          id,
          novelId,
          episodeNumber: index + 1,
          sourceEpisodeId: String(index + 1),
          sourceUrl: 'https://example.org/' + id,
          rawHtmlChecksum: 'v1',
          normalizedTextJa: '猫がいる。',
          fetchStatus: 'fetched' as const,
        }))
      );

      const oldModel = 'opencode-go/old-model';
      await requestTranslation(chapterIds[0], oldModel);
      const payload = mock.enqueue.mock.calls.find(
        ([type]) => type === 'translation.episode'
      )?.[1] as TranslationJobPayload;
      expect(payload).toMatchObject({
        modelName: NOCTURNE_TRANSLATION_MODEL,
        provider: 'opencode-go',
      });
      expect(payload.runtimeProfile?.reviewer).toBeUndefined();
      await expect(processQueuedTranslation({ ...payload, modelName: oldModel })).rejects.toThrow(
        NOCTURNE_TRANSLATION_MODEL
      );
      expect(mock.translate).not.toHaveBeenCalled();

      const created = await createTranslationSession(novelId, [chapterIds[1]], oldModel);
      expect(created).toMatchObject({
        modelName: NOCTURNE_TRANSLATION_MODEL,
        provider: 'opencode-go',
        total: 1,
      });
    } finally {
      env.TRANSLATION_PROVIDER = priorProvider;
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'commits only a verified partial revision and fences edition/source changes',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    const id = randomUUID();
    try {
      await db
        .insert(novels)
        .values({ id, sourceId: id, sourceUrl: 'https://example.org/' + id, titleJa: '作品' });
      for (const scenario of [
        'success',
        'source-change',
        'invalid',
        'noncanonical',
        'auto',
        'auto-review',
        'auto-warning',
      ] as const) {
        const automatic = scenario.startsWith('auto');
        mock.invokedModels.length = 0;
        mock.translate.mockReset();
        mock.enqueue.mockReset();
        const episodeId = randomUUID(),
          editionId = randomUUID(),
          source = '最初\n\n剣を抜く。\n終わり';
        const draft = '처음 그대로  \r\n\r\n그는 剣을 뽑았다.\r\n끝  ';
        await db.insert(episodes).values({
          id: episodeId,
          novelId: id,
          sourceEpisodeId: scenario,
          episodeNumber:
            [
              'success',
              'source-change',
              'invalid',
              'noncanonical',
              'auto',
              'auto-review',
              'auto-warning',
            ].indexOf(scenario) + 1,
          sourceUrl: 'https://example.org/' + episodeId,
          rawHtmlChecksum: 'v1',
          normalizedTextJa: source,
          prefaceJa: '前書き',
          afterwordJa: '後書き',
          fetchStatus: 'fetched',
        });
        await db.insert(translations).values({
          id: editionId,
          episodeId,
          targetLanguage: 'ko',
          provider: 'cpa',
          modelName: 'old-model',
          sourceChecksum: 'v1',
          promptVersion: 'old',
          status: 'available',
          isCanonical: scenario !== 'noncanonical',
          translatedText: draft,
          translatedPreface: '앞말  ',
          translatedAfterword: '후기  ',
        });
        const edition = await getResidueEdition(episodeId, editionId);
        expect(edition?.report).toMatchObject({
          repairable: true,
          findings: [{ section: 'body', line: 3, fragments: ['剣'] }],
        });
        if (automatic) {
          mock.translate.mockResolvedValueOnce({
            provider: 'cpa',
            modelName: mock.model,
            finishReason: 'stop',
            translatedText:
              '<<<PREFACE>>>\n앞말입니다.\n<<<END PREFACE>>>\n<<<MAIN>>>\n시작.\n\n그는 剣을 뽑았다.\n끝.\n<<<END MAIN>>>\n<<<AFTERWORD>>>\n후기입니다.\n<<<END AFTERWORD>>>',
          });
          if (scenario === 'auto-review')
            mock.translate.mockRejectedValueOnce(new Error('Worker unavailable'));
          if (scenario === 'auto-warning') {
            mock.translate.mockResolvedValueOnce({
              provider: 'cpa',
              modelName: mock.model,
              finishReason: 'stop',
              translatedText: '[[body:3]] 그는 剣을 뽑았다.',
            });
          }
        }
        const request = () =>
          automatic
            ? requestTranslation(episodeId)
            : requestTranslation(
                episodeId,
                undefined,
                undefined,
                editionId,
                undefined,
                false,
                edition!.reference
              );
        const [a, b] = await Promise.all([request(), request()]);
        expect(a.translationId).toBe(b.translationId);
        const jobs = mock.enqueue.mock.calls.filter(([type]) => type === 'translation.episode');
        expect(jobs).toHaveLength(1);
        const payload = jobs[0][1] as TranslationJobPayload;
        if (!automatic) expect(payload.modelName).toBe('review-model');
        mock.translate.mockImplementation(async (r) => {
          expect(r.sourceText).toBe('[[body:3]] 그는 剣을 뽑았다.');
          if (scenario === 'source-change')
            await db
              .update(episodes)
              .set({ rawHtmlChecksum: 'v2' })
              .where(eq(episodes.id, episodeId));
          return {
            provider: 'cpa',
            modelName: payload.modelName,
            finishReason: 'stop',
            translatedText:
              scenario === 'invalid' || scenario === 'auto-warning'
                ? '[[body:1]] 다른 문장.'
                : '[[body:3]] 그는 검을 뽑았다.',
          };
        });
        if (scenario === 'source-change' || scenario === 'invalid') {
          await expect(processQueuedTranslation(payload)).rejects.toThrow();
          const [failed] = await db
            .select()
            .from(translations)
            .where(eq(translations.id, payload.translationId));
          expect(failed).toMatchObject({
            status: 'failed',
            errorCode: scenario === 'invalid' ? 'RESIDUE_REPAIR_REJECTED' : 'RESIDUE_REPAIR_FAILED',
            isCanonical: false,
          });
          await expect(processQueuedTranslation(payload)).rejects.toMatchObject({
            code: scenario === 'invalid' ? 'RESIDUE_REPAIR_REJECTED' : 'RESIDUE_REPAIR_FAILED',
          });
          if (scenario === 'invalid') {
            expect(failed.qualityRepair).toMatchObject({
              scriptResidue: {
                contextualReview: { adoptedLines: 0 },
                rejections: [{ pass: 'review', reason: 'response_format' }],
              },
            });
            await expect(request()).resolves.toMatchObject({
              status: 'failed',
              translationId: payload.translationId,
            });
            expect(
              mock.enqueue.mock.calls.filter(([type]) => type === 'translation.episode')
            ).toHaveLength(1);
          }
        } else {
          await expect(processQueuedTranslation(payload)).resolves.toBe('available');
          const [result] = await db
            .select()
            .from(translations)
            .where(eq(translations.id, payload.translationId));
          const unresolved = scenario === 'auto-warning';
          expect(result.translatedText).toContain(
            unresolved ? '그는 剣을 뽑았다.' : '그는 검을 뽑았다.'
          );
          if (automatic) {
            expect(result.qualityRepair).toMatchObject({
              scriptResidue: {
                reviewerAttempted: scenario !== 'auto',
                remainingLines: unresolved ? 1 : 0,
              },
            });
            const warnings = result.qualityWarnings as { code: string; message: string }[] | null;
            const residue = warnings?.find((warning) => warning.code === 'UNTRANSLATED_SEGMENTS');
            if (unresolved) expect(residue?.message).toContain('body 3');
            else expect(residue).toBeUndefined();
            expect(mock.invokedModels).toEqual(
              scenario === 'auto'
                ? [mock.model, mock.model]
                : [mock.model, mock.model, 'review-model']
            );
          }
          if (!automatic) {
            expect(result).toMatchObject({
              translatedText: draft.replace('剣', '검'),
              translatedPreface: '앞말  ',
              translatedAfterword: '후기  ',
              isCanonical: scenario !== 'noncanonical',
            });
          }
        }
        expect(mock.translate).toHaveBeenCalledTimes(scenario === 'auto' ? 2 : automatic ? 3 : 1);
        const [stored] = await db.select().from(translations).where(eq(translations.id, editionId));
        expect(stored.translatedText).toBe(draft);
      }
    } finally {
      await db.delete(novels).where(eq(novels.id, id));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'publishes verified contextual edits while preserving other lines and their warnings',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    mock.enqueue.mockReset();
    mock.translate.mockReset();
    const novelId = randomUUID();
    const episodeId = randomUUID();
    const editionId = randomUUID();
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test/' + novelId,
        titleJa: '作品',
      });
      await db.insert(episodes).values({
        id: episodeId,
        novelId,
        sourceEpisodeId: '1',
        episodeNumber: 1,
        sourceUrl: 'https://example.test/' + episodeId,
        rawHtmlChecksum: 'v1',
        fetchStatus: 'fetched',
        normalizedTextJa: '仮に間に合っていても結果は変わらなかった。\n刹那、雷が走った。',
      });
      await db.insert(translations).values({
        id: editionId,
        episodeId,
        targetLanguage: 'ko',
        provider: 'cpa',
        modelName: 'old-model',
        promptVersion: 'old',
        sourceChecksum: 'v1',
        status: 'available',
        isCanonical: true,
        translatedText:
          '설령間に合っていた 해도 결과는 달라지지 않았다.\r\n찰나, 뇌광(雷光)이 달렸다.',
      });
      const edition = (await getResidueEdition(episodeId))!;
      mock.translate.mockImplementation(async (request: TranslationRequest) => {
        expect(request.repairInstructions).toContain('Rewrite the Korean phrasing');
        return {
          provider: 'cpa',
          modelName: mock.model,
          finishReason: 'stop',
          translatedText: '[[body:1]] 제때 도착했어도 결과는 달라지지 않았을 것이다.',
        };
      });
      const { translationId } = await requestTranslation(
        episodeId,
        undefined,
        undefined,
        editionId,
        undefined,
        false,
        { ...edition.reference, requireSelected: true }
      );
      const job = mock.enqueue.mock.calls.find(([type]) => type === 'translation.episode')!;
      await expect(processQueuedTranslation(job[1] as TranslationJobPayload)).resolves.toBe(
        'available'
      );
      const [result] = await db
        .select()
        .from(translations)
        .where(eq(translations.id, translationId));
      expect(result).toMatchObject({
        isCanonical: true,
        translatedText:
          '제때 도착했어도 결과는 달라지지 않았을 것이다.\r\n찰나, 뇌광(雷光)이 달렸다.',
        qualityRepair: {
          scriptResidue: {
            lines: 2,
            remainingLines: 1,
            contextualReview: { adoptedLines: 1 },
            rejections: [{ key: '[[body:2]]', reason: 'missing_line', pass: 'review' }],
          },
        },
      });
      expect(result.qualityWarnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'UNTRANSLATED_SEGMENTS',
            message: expect.stringContaining('body 2'),
          }),
        ])
      );
      expect((await getResidueEdition(episodeId))?.translationId).toBe(translationId);
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'keeps the selected same-source edition when a new mixed fragment survives repair',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    const novelId = randomUUID();
    const source = '彼は左手甲での防御が間に合った。';
    const mixed = '그는 왼쪽 팔 보호대로 막는 것이間に合았다.';
    const clean = '그는 왼쪽 팔 보호대로 간신히 막을 수 있었다.';
    const scenarios = [
      { name: 'canonical', canonical: true, checksum: 'v1', previous: clean, held: true },
      { name: 'legacy', canonical: false, checksum: 'v1', previous: clean, held: true },
      { name: 'changed-source', canonical: true, checksum: 'older', previous: clean, held: false },
      { name: 'existing-residue', canonical: true, checksum: 'v1', previous: mixed, held: false },
      { name: 'repaired', canonical: true, checksum: 'v1', previous: clean, held: false },
    ];
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test/' + novelId,
        titleJa: '作品',
      });
      for (const [index, scenario] of scenarios.entries()) {
        mock.enqueue.mockReset();
        mock.translate.mockReset();
        const episodeId = randomUUID();
        const previousId = randomUUID();
        await db.insert(episodes).values({
          id: episodeId,
          novelId,
          sourceEpisodeId: scenario.name,
          episodeNumber: index + 1,
          sourceUrl: 'https://example.test/' + episodeId,
          rawHtmlChecksum: 'v1',
          normalizedTextJa: source,
          fetchStatus: 'fetched',
        });
        await db.insert(translations).values({
          id: previousId,
          episodeId,
          targetLanguage: 'ko',
          provider: 'cpa',
          modelName: 'old-model',
          promptVersion: 'old',
          sourceChecksum: scenario.checksum,
          status: 'available',
          translatedText: scenario.previous,
          isCanonical: scenario.canonical,
        });
        mock.translate.mockImplementation(async (request: TranslationRequest) => {
          const phrase = request.repairInstructions?.includes(
            'Replace only the specified mixed-script phrase'
          );
          const repaired = phrase && scenario.name === 'repaired';
          return {
            provider: 'cpa',
            modelName: mock.model,
            finishReason: 'stop',
            translatedText: request.singleAttempt
              ? '[[body:1]] ' + (repaired ? clean : mixed)
              : mixed,
          };
        });
        const { translationId } = await requestTranslation(episodeId);
        const job = mock.enqueue.mock.calls.find(([type]) => type === 'translation.episode');
        await expect(processQueuedTranslation(job![1] as TranslationJobPayload)).resolves.toBe(
          'available'
        );
        const [result] = await db
          .select()
          .from(translations)
          .where(eq(translations.id, translationId));
        const selected = await getResidueEdition(episodeId);
        expect(selected?.translationId, scenario.name).toBe(
          scenario.held ? previousId : translationId
        );
        expect(selected?.canonical).toBe(true);
        expect(result).toMatchObject({
          status: 'available',
          translatedText: scenario.name === 'repaired' ? clean : mixed,
          isCanonical: !scenario.held,
        });
        expect(result.qualityRepair).toMatchObject({
          scriptResidue: { phraseFallback: { adoptedLines: scenario.name === 'repaired' ? 1 : 0 } },
        });
        if (scenario.held) {
          expect(result.qualityRepair).toMatchObject({
            canonicalPromotionHeld: 'new_mixed_residue',
          });
          expect(mock.enqueue.mock.calls.some(([type]) => type === 'glossary.extract')).toBe(false);
        }
      }
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'queues a novel batch once and rechecks the selected edition before execution',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    mock.enqueue.mockClear();
    mock.translate.mockClear();
    const novelId = randomUUID();
    const chapterIds = Array.from({ length: 3 }, () => randomUUID());
    const editions = chapterIds.map((episodeId, index) => ({
      id: randomUUID(),
      episodeId,
      targetLanguage: 'ko' as const,
      provider: 'cpa',
      modelName: 'old-model',
      promptVersion: 'old',
      sourceChecksum: index === 2 ? 'old-source' : 'v1',
      status: 'available' as const,
      isCanonical: index !== 0,
      translatedText: index === 1 ? '고양이가 있다.' : '猫가 있다.',
    }));
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.org/' + novelId,
        titleJa: '作品',
      });
      await db.insert(episodes).values(
        chapterIds.map((id, index) => ({
          id,
          novelId,
          episodeNumber: index + 1,
          sourceEpisodeId: String(index + 1),
          sourceUrl: 'https://example.org/' + id,
          rawHtmlChecksum: 'v1',
          normalizedTextJa: '猫がいる。',
          fetchStatus: 'fetched' as const,
        }))
      );
      await db.insert(translations).values(editions);
      const summary = {
        scanned: 3,
        queued: 1,
        skippedUnrepairable: 1,
        alreadyQueued: 0,
        failed: 0,
      };
      await expect(queueNovelResidueRepairs(novelId, mock.user)).resolves.toEqual(summary);
      await expect(queueNovelResidueRepairs(novelId, mock.user)).resolves.toEqual({
        ...summary,
        queued: 0,
        alreadyQueued: 1,
      });
      const jobs = mock.enqueue.mock.calls.filter(([type]) => type === 'translation.episode');
      expect(jobs).toHaveLength(1);
      const payload = jobs[0][1] as TranslationJobPayload;
      expect(payload.residueRepair).toMatchObject({
        translationId: editions[0].id,
        requireSelected: true,
      });
      expect(mock.translate).not.toHaveBeenCalled();

      await db.insert(translations).values({
        ...editions[0],
        id: randomUUID(),
        isCanonical: true,
        modelName: 'new-edition',
        translatedText: '고양이가 있다.',
      });
      await expect(processQueuedTranslation(payload)).rejects.toThrow(
        'Source or saved translation changed'
      );
      expect(mock.translate).not.toHaveBeenCalled();
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'queues only current actionable warnings of the selected type and excludes active episode work',
  async () => {
    const { db, cleanup } = await createTestDb();
    mock.getDb.mockReturnValue(db);
    mock.enqueue.mockClear();
    mock.translate.mockClear();
    const novelId = randomUUID();
    const chapterIds = Array.from({ length: 6 }, () => randomUUID());
    const [first, oldOnly, fallback, infoOnly, active, orphan] = chapterIds;
    const warning = { code: 'LINE_OMISSION', severity: 'error', message: 'Missing lines' };
    const other = { code: 'GLOSSARY_MISMATCH', severity: 'warning', message: 'Glossary' };
    const edition = (episodeId: string, qualityWarnings: unknown[], isCanonical = true) => ({
      episodeId,
      provider: 'cpa',
      modelName: randomUUID(),
      promptVersion: 'test',
      sourceChecksum: 'v1',
      targetLanguage: 'ko' as const,
      status: 'available' as const,
      isCanonical,
      translatedText: '번역',
      qualityWarnings,
    });
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.org/' + novelId,
        titleJa: '作品',
      });
      await db.insert(episodes).values(
        chapterIds.map((id, index) => ({
          id,
          novelId,
          episodeNumber: index + 1,
          sourceEpisodeId: String(index + 1),
          sourceUrl: 'https://example.org/' + id,
          rawHtmlChecksum: 'v1',
          normalizedTextJa: '翻訳',
          fetchStatus: 'fetched' as const,
          orphanedAt: id === orphan ? new Date() : null,
        }))
      );
      await db
        .insert(translations)
        .values([
          edition(first, [warning, warning]),
          edition(oldOnly, [other]),
          edition(oldOnly, [warning], false),
          edition(fallback, [warning], false),
          edition(infoOnly, [{ ...warning, severity: 'info' }, other]),
          edition(active, [warning]),
          { ...edition(active, [], false), status: 'queued' },
          edition(orphan, [warning]),
        ]);

      const created = await createTranslationSession(novelId, { qualityWarningCode: warning.code });
      expect(created.total).toBe(2);
      const [session] = await db
        .select()
        .from(translationSessions)
        .where(eq(translationSessions.id, created.sessionId));
      expect(session.episodePlan).toEqual([first, fallback]);
      expect(
        mock.enqueue.mock.calls.filter(([type]) => type === 'translation.session-advance')
      ).toHaveLength(1);
      expect(mock.translate).not.toHaveBeenCalled();
      await expect(
        createTranslationSession(novelId, { qualityWarningCode: other.code })
      ).rejects.toBeInstanceOf(ActiveTranslationSessionError);
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);
