import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { episodes, jobRuns, novels, novelGlossaryEntries, translations } from '@/lib/db/schema';
import {
  adoptGlossarySpellingReview,
  applyGlossarySpelling,
  GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION,
  glossaryReviewKey,
  getGlossarySpellingShortName,
  previewGlossarySpelling,
  reviewGlossarySpelling,
} from '@/modules/translation/application/glossary-spelling';
import {
  applyReviewedGlossarySpelling,
  getGlossarySpellingReview,
  runGlossarySpellingReviewJob,
  startGlossarySpellingReview,
  type GlossarySpellingJobPayload,
} from '@/modules/translation/application/glossary-spelling-jobs';
import {
  bulkConfirmGlossaryEntries,
  createGlossaryEntry,
  listGlossaryEntries,
  updateGlossaryEntry,
} from '@/modules/translation/application/glossary-entries';
import { loadConfirmedGlossaryTerms } from '@/modules/translation/application/load-translation-context';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), complete: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/translation/infra/chat-completion', () => ({
  callChatCompletion: mocks.complete,
}));
vi.mock('@/modules/translation/application/resolve-server-workload-runtime', () => ({
  resolveServerWorkloadRuntime: async () => ({
    modelName: 'test',
    providerKind: 'cpa',
    profile: { reasoning: 'low', maxTokens: 100 },
  }),
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)('glossary spelling editions', () => {
  it('retries only failed rows and applies selected reviews and verified changes as one edition', async () => {
    const { db, cleanup } = await createTestDb();
    mocks.getDb.mockReturnValue(db);
    mocks.complete.mockReset();
    const [novel] = await db
      .insert(novels)
      .values({
        sourceId: 'n9378gl',
        sourceUrl: 'https://ncode.syosetu.com/n9378gl/',
        titleJa: '用語一括確認',
      })
      .returning();
    try {
      const source = ['ストリゴに行った。', ...Array(7).fill('ストリゴ送りを恐れた。')].join('\n');
      const draft = ['스트리거로 갔다.', ...Array(7).fill('스트리거 송치를 두려워했다.')].join(
        '\r\n'
      );
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          episodeNumber: 1,
          sourceEpisodeId: '1',
          sourceUrl: 'https://ncode.syosetu.com/n9378gl/1/',
          rawHtmlChecksum: 'original',
          normalizedTextJa: source,
        })
        .returning();
      const [term] = await db
        .insert(novelGlossaryEntries)
        .values({
          novelId: novel.id,
          termJa: 'ストリゴ',
          termKo: '스트리고',
          status: 'confirmed',
          category: 'place',
        })
        .returning();
      const [original] = await db
        .insert(translations)
        .values({
          episodeId: episode.id,
          targetLanguage: 'ko',
          sourceChecksum: 'original',
          status: 'available',
          provider: 'test',
          modelName: 'test',
          promptVersion: 'v4',
          isCanonical: true,
          translatedText: draft,
        })
        .returning();
      const preview = await previewGlossarySpelling(novel.id, term.id, '스트리거');
      expect(preview).toMatchObject({ applicable: 1, reviewable: 7 });
      const payload = {
        novelId: novel.id,
        entryId: term.id,
        previous: '스트리거',
        digest: preview.digest,
        ownerUserId: 'fixture-owner',
        review: {
          promptVersion: GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION,
          runtime: {
            providerKind: 'cpa' as const,
            modelName: 'frozen-reviewer',
            profile: { reasoning: 'low' as const, maxTokens: 100 },
          },
        },
      };
      const kind = 'glossary.spelling-review' as const;
      async function run(input: GlossarySpellingJobPayload) {
        const [job] = await db
          .insert(jobRuns)
          .values({
            jobType: kind,
            entityType: 'novel',
            entityId: novel.id,
            status: 'running',
            payloadJson: input,
            dedupeKey: [kind, input.novelId, input.entryId, input.ownerUserId, input.digest].join(
              ':'
            ),
          })
          .returning();
        const result = await runGlossarySpellingReviewJob(input, {
          job: {
            id: job.id,
            kind,
            payload: input,
            runner: 'inline',
            acceptedAt: job.createdAt.toISOString(),
            entityType: 'novel',
            entityId: novel.id,
          },
          guard: { assertLease: vi.fn(async () => undefined) },
          updateProgress: async (progress) => {
            await db.update(jobRuns).set({ resultJson: progress }).where(eq(jobRuns.id, job.id));
          },
        });
        await db
          .update(jobRuns)
          .set({ status: 'completed', resultJson: result })
          .where(eq(jobRuns.id, job.id));
        return job.id;
      }
      function response(input: { messages: Array<{ content: string }> }) {
        const { lines } = JSON.parse(input.messages[1].content) as { lines: Array<{ id: string }> };
        return {
          content: JSON.stringify({
            lines: lines.map(({ id }) => ({ id, line: '스트리고로 발령 날까 두려워했다.' })),
          }),
          finishReason: 'stop',
        };
      }
      mocks.complete
        .mockImplementationOnce(async (input) => response(input))
        .mockRejectedValueOnce(new Error('fixture timeout'));
      const firstJob = await run(payload);
      expect(await startGlossarySpellingReview(payload, false)).toBe(firstJob);
      expect(mocks.complete).toHaveBeenCalledTimes(2);
      expect(mocks.complete.mock.calls[0][0].modelName).toBe('frozen-reviewer');
      const first = await getGlossarySpellingReview(firstJob, payload);
      expect(first?.rows.filter(({ status }) => status === 'ready')).toHaveLength(6);
      expect(first?.rows.at(-1)?.status).toBe('failed');
      expect(
        await getGlossarySpellingReview(firstJob, { ...payload, ownerUserId: 'another-owner' })
      ).toBeNull();

      mocks.complete.mockImplementationOnce(async (input) => response(input));
      const retryJob = await run({ ...payload, retryJobId: firstJob });
      expect(mocks.complete).toHaveBeenCalledTimes(3);
      const retried = JSON.parse(mocks.complete.mock.calls[2][0].messages[1].content);
      expect(retried.lines.map(({ id }: { id: string }) => id)).toEqual([`${episode.id}:body:8`]);
      const ready = (await getGlossarySpellingReview(retryJob, payload))!.rows;
      const keys = [
        glossaryReviewKey(ready[0].location),
        glossaryReviewKey(ready.at(-1)!.location),
      ];
      await expect(
        applyReviewedGlossarySpelling(payload, {
          jobId: retryJob,
          keys: ['unknown'],
          includeVerified: true,
        })
      ).rejects.toMatchObject({ code: 'invalid-review' });
      expect(
        await applyReviewedGlossarySpelling(payload, {
          jobId: retryJob,
          keys,
          includeVerified: true,
        })
      ).toMatchObject({ applied: 3, episodes: 1, needsReview: 5 });
      const editions = await db
        .select()
        .from(translations)
        .where(eq(translations.episodeId, episode.id));
      expect(editions).toHaveLength(2);
      expect(editions.find(({ id }) => id === original.id)?.translatedText).toBe(draft);
      expect(
        editions.find(({ isCanonical }) => isCanonical)?.translatedText?.split('\r\n')
      ).toEqual([
        '스트리고로 갔다.',
        '스트리고로 발령 날까 두려워했다.',
        ...Array(5).fill('스트리거 송치를 두려워했다.'),
        '스트리고로 발령 날까 두려워했다.',
      ]);
      await expect(
        applyReviewedGlossarySpelling(payload, { jobId: retryJob, keys, includeVerified: true })
      ).rejects.toMatchObject({ code: 'stale' });
    } finally {
      await db.delete(jobRuns).where(eq(jobRuns.entityId, novel.id));
      await db.delete(novels).where(eq(novels.id, novel.id));
      await cleanup();
    }
  });

  it('previews, rejects stale or competing writes, applies linked names and adopts one reviewed line', async () => {
    const { db, cleanup } = await createTestDb();
    mocks.getDb.mockReturnValue(db);
    mocks.complete.mockReset();
    const [novel] = await db
      .insert(novels)
      .values({
        sourceId: 'n9377gl',
        sourceUrl: 'https://ncode.syosetu.com/n9377gl/',
        titleJa: '用語確認',
      })
      .returning();
    try {
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          episodeNumber: 1,
          sourceEpisodeId: '1',
          sourceUrl: 'https://ncode.syosetu.com/n9377gl/1/',
          rawHtmlChecksum: 'original',
          normalizedTextJa:
            'ストリゴに行った。\nストリゴ防衛戦が始まった。\nストリゴ送りを恐れた。\n晴れた。',
        })
        .returning();
      const [term, battle] = await db
        .insert(novelGlossaryEntries)
        .values([
          {
            novelId: novel.id,
            termJa: 'ストリゴ',
            termKo: '스트리고',
            status: 'confirmed',
            category: 'place',
          },
          {
            novelId: novel.id,
            termJa: 'ストリゴ防衛戦',
            termKo: '스트리거 방위전',
            status: 'confirmed',
            category: 'place',
          },
        ])
        .returning();
      const [legacySkill] = await db
        .insert(novelGlossaryEntries)
        .values({
          novelId: novel.id,
          termJa: '雷光',
          termKo: '뇌광',
          status: 'suggested',
          category: 'skill',
        })
        .returning();
      expect((await listGlossaryEntries(novel.id)).map(({ id }) => id)).toEqual([term.id]);
      expect((await loadConfirmedGlossaryTerms(novel.id)).map(({ id }) => id)).toEqual([term.id]);
      expect(await bulkConfirmGlossaryEntries(novel.id, { entryIds: [legacySkill.id] })).toEqual({
        confirmed: 0,
        entries: [],
      });
      expect(
        await updateGlossaryEntry(legacySkill.id, novel.id, { status: 'confirmed' })
      ).toBeNull();
      expect(
        await createGlossaryEntry(novel.id, {
          termJa: '先生',
          termKo: '선생님',
          category: 'honorific',
        })
      ).toBeNull();
      const [archived] = await db
        .select()
        .from(novelGlossaryEntries)
        .where(eq(novelGlossaryEntries.id, legacySkill.id));
      expect(archived.status).toBe('suggested');
      const old =
        '스트리거로 갔다.\r\n스트리거 방위전이 시작됐다.\r\n스트리거 송치를 두려워했다.\r\n스트리거가 말했다.';
      const [original] = await db
        .insert(translations)
        .values({
          episodeId: episode.id,
          targetLanguage: 'ko',
          sourceChecksum: 'original',
          status: 'available',
          provider: 'test',
          modelName: 'test',
          promptVersion: 'v4',
          isCanonical: true,
          translatedText: old,
        })
        .returning();
      const preview = await previewGlossarySpelling(novel.id, term.id, '스트리거');
      expect(preview).toMatchObject({ applicable: 2, needsReview: 2, episodes: 1 });
      expect(preview.related).toEqual([
        { termJa: battle.termJa, before: '스트리거 방위전', after: '스트리고 방위전' },
      ]);
      expect(preview.review.map(({ line, canReview }) => [line, canReview])).toEqual([
        [3, true],
        [4, false],
      ]);
      const [queued] = await db
        .insert(translations)
        .values({
          episodeId: episode.id,
          targetLanguage: 'ko',
          sourceChecksum: 'original',
          status: 'queued',
          provider: 'test',
          modelName: 'queued',
          promptVersion: 'v4',
        })
        .returning();
      await expect(
        applyGlossarySpelling(novel.id, term.id, '스트리거', preview.digest)
      ).rejects.toMatchObject({ code: 'translation-active' });
      await db.delete(translations).where(eq(translations.id, queued.id));
      await db
        .update(episodes)
        .set({ rawHtmlChecksum: 'changed' })
        .where(eq(episodes.id, episode.id));
      await expect(
        applyGlossarySpelling(novel.id, term.id, '스트리거', preview.digest)
      ).rejects.toMatchObject({ code: 'stale' });
      await db
        .update(episodes)
        .set({ rawHtmlChecksum: 'original' })
        .where(eq(episodes.id, episode.id));

      expect(
        await applyGlossarySpelling(novel.id, term.id, '스트리거', preview.digest)
      ).toMatchObject({ applied: 2, needsReview: 2 });
      await expect(
        applyGlossarySpelling(novel.id, term.id, '스트리거', preview.digest)
      ).rejects.toMatchObject({ code: 'stale' });
      const [linked] = await db
        .select()
        .from(novelGlossaryEntries)
        .where(eq(novelGlossaryEntries.id, battle.id));
      expect(linked).toMatchObject({ placeBaseId: term.id, termKo: '스트리고 방위전' });
      const saved = await db
        .select()
        .from(translations)
        .where(eq(translations.episodeId, episode.id));
      const current = saved.find(({ isCanonical }) => isCanonical)!;
      expect(saved.find(({ id }) => id === original.id)?.translatedText).toBe(old);
      expect(current).toMatchObject({
        replacesTranslationId: original.id,
        translatedText: old
          .replace('스트리거로', '스트리고로')
          .replace('스트리거 방위전', '스트리고 방위전'),
        glossaryOccurrences: [
          expect.objectContaining({ termId: term.id, line: 1, suffix: '' }),
          expect.objectContaining({ termId: term.id, line: 2, suffix: '방위전' }),
        ],
      });

      const pending = await previewGlossarySpelling(novel.id, term.id, '스트리거');
      const location = { episodeId: episode.id, section: 'body', line: 3 } as const;
      const candidate = '스트리고로 발령 날까 두려워했다.';
      expect(mocks.complete).not.toHaveBeenCalled();
      mocks.complete.mockResolvedValueOnce({
        content: JSON.stringify({ line: candidate }),
        finishReason: 'stop',
      });
      expect(
        await reviewGlossarySpelling(novel.id, term.id, '스트리거', pending.digest, location)
      ).toEqual({ candidate });
      const request = mocks.complete.mock.calls[0][0];
      expect(request.workload).toBe('compare');
      expect(JSON.parse(request.messages[1].content)).toMatchObject({
        source: 'ストリゴ送りを恐れた。',
        adjacent: expect.arrayContaining([
          expect.objectContaining({ draft: '스트리고 방위전이 시작됐다.' }),
        ]),
      });
      await expect(
        adoptGlossarySpellingReview(
          novel.id,
          term.id,
          '스트리거',
          pending.digest,
          location,
          '뇌광(雷光)으로 보냈다.'
        )
      ).rejects.toMatchObject({ code: 'invalid-review' });
      await adoptGlossarySpellingReview(
        novel.id,
        term.id,
        '스트리거',
        pending.digest,
        location,
        candidate
      );
      const reviewed = (
        await db.select().from(translations).where(eq(translations.episodeId, episode.id))
      ).find(({ isCanonical }) => isCanonical)!;
      expect(reviewed.replacesTranslationId).toBe(current.id);
      expect(reviewed.translatedText).toBe(
        current.translatedText!.replace('스트리거 송치를 두려워했다.', candidate)
      );

      await updateGlossaryEntry(term.id, novel.id, { termKo: '스트리고르' });
      const [updated] = await db
        .select()
        .from(novelGlossaryEntries)
        .where(eq(novelGlossaryEntries.id, battle.id));
      expect(updated.termKo).toBe('스트리고르 방위전');

      const [longEpisode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          episodeNumber: 2,
          sourceEpisodeId: '2',
          sourceUrl: 'https://ncode.syosetu.com/n9377gl/2/',
          rawHtmlChecksum: 'long',
          normalizedTextJa: Array.from({ length: 52 }, () => 'ストリゴに行った。').join('\n'),
        })
        .returning();
      await db.insert(translations).values({
        episodeId: longEpisode.id,
        targetLanguage: 'ko',
        sourceChecksum: 'long',
        status: 'available',
        provider: 'test',
        modelName: 'test',
        promptVersion: 'v4',
        isCanonical: true,
        translatedText: Array.from({ length: 52 }, () => '스트리고에 갔다.').join('\n'),
      });
      const firstPage = await previewGlossarySpelling(novel.id, term.id, '스트리고');
      const secondPage = await previewGlossarySpelling(novel.id, term.id, '스트리고', {
        changes: 1,
        review: 0,
      });
      expect(secondPage.digest).toBe(firstPage.digest);
      expect(secondPage).toMatchObject({ pages: { changes: 1 }, totalPages: { changes: 2 } });
      expect(secondPage.changes).not.toEqual(firstPage.changes);
    } finally {
      await db.delete(novels).where(eq(novels.id, novel.id));
      await cleanup();
    }
  });
});

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'propagates the implicit short name across episodes using a scope-bound digest',
  async () => {
    const { db, cleanup } = await createTestDb();
    mocks.getDb.mockReturnValue(db);
    const [novel] = await db
      .insert(novels)
      .values({
        sourceId: 'n7932wf',
        sourceUrl: 'https://example.test/short-name',
        titleJa: '短縮名',
      })
      .returning();
    try {
      const [entry] = await db
        .insert(novelGlossaryEntries)
        .values({
          novelId: novel.id,
          termJa: 'カーク＝ライト',
          termKo: '커크=라이트',
          status: 'confirmed',
          category: 'character',
        })
        .returning();
      const rows = await db
        .insert(episodes)
        .values(
          Array.from({ length: 16 }, (_, index) => ({
            novelId: novel.id,
            episodeNumber: index + 1,
            sourceEpisodeId: String(index + 1),
            sourceUrl: `https://example.test/short-name/${index}`,
            rawHtmlChecksum: 'current',
            normalizedTextJa:
              'カークが歩いた。\nカーク＝ライトが来た。\nカーク送りという噂だ。\nカークとカーク ＝ ライトが話した。',
          }))
        )
        .returning();
      const draft =
        '카크가 걸었다.\r\n카크 라이트가 왔다.\r\n카크 송치라는 소문이다.\r\n카크와 카크 라이트가 이야기했다.';
      await db.insert(translations).values(
        rows.map(({ id }) => ({
          episodeId: id,
          targetLanguage: 'ko' as const,
          sourceChecksum: 'current',
          status: 'available' as const,
          isCanonical: true,
          translatedText: draft,
          provider: 'test',
          modelName: 'test',
          promptVersion: 'v1',
        }))
      );
      await expect(getGlossarySpellingShortName(novel.id, entry.id)).resolves.toEqual({
        termJa: 'カーク',
        termKo: '커크',
      });
      const shortPreview = await previewGlossarySpelling(
        novel.id,
        entry.id,
        '카크',
        undefined,
        'short-name'
      );
      const fullPreview = await previewGlossarySpelling(novel.id, entry.id, '카크');
      expect(shortPreview).toMatchObject({
        current: '커크',
        applicable: 16,
        episodes: 16,
        reviewable: 16,
      });
      expect(shortPreview.changes.every(({ line }) => line === 1)).toBe(true);
      expect(
        shortPreview.review.filter(({ canReview }) => canReview).every(({ line }) => line === 3)
      ).toBe(true);
      expect(shortPreview.digest).not.toBe(fullPreview.digest);
      await expect(
        applyGlossarySpelling(novel.id, entry.id, '카크', shortPreview.digest)
      ).rejects.toMatchObject({ code: 'stale' });

      mocks.complete.mockResolvedValueOnce({
        content: '{"line":"커크 송치라는 소문이다."}',
        finishReason: 'stop',
      });
      const location = { episodeId: rows[0].id, section: 'body' as const, line: 3 };
      await expect(
        reviewGlossarySpelling(
          novel.id,
          entry.id,
          '카크',
          shortPreview.digest,
          location,
          'short-name'
        )
      ).resolves.toEqual({ candidate: '커크 송치라는 소문이다.' });
      expect(mocks.complete.mock.calls.at(-1)?.[0].messages[1].content).toContain(
        '"japanese":"カーク"'
      );
      await expect(
        applyGlossarySpelling(
          novel.id,
          entry.id,
          '카크',
          shortPreview.digest,
          undefined,
          'short-name'
        )
      ).resolves.toMatchObject({ applied: 16, episodes: 16 });
      const saved = await db
        .select()
        .from(translations)
        .where(eq(translations.episodeId, rows[0].id));
      expect(saved.find(({ isCanonical }) => isCanonical)).toMatchObject({
        translatedText: draft.replace('카크가 걸었다.', '커크가 걸었다.'),
        qualityRepair: {
          glossarySpelling: { scope: 'short-name', termId: entry.id, current: '커크' },
        },
      });
      expect(saved.find(({ isCanonical }) => !isCanonical)?.translatedText).toBe(draft);
      const glossary = await db
        .select()
        .from(novelGlossaryEntries)
        .where(eq(novelGlossaryEntries.novelId, novel.id));
      expect(glossary).toHaveLength(1);
      expect(glossary[0]).toMatchObject({ termJa: 'カーク＝ライト', termKo: '커크=라이트' });

      await db.insert(novelGlossaryEntries).values({
        novelId: novel.id,
        termJa: 'カーク',
        termKo: '커크',
        status: 'confirmed',
        category: 'character',
      });
      await expect(getGlossarySpellingShortName(novel.id, entry.id)).resolves.toBeNull();
      await expect(
        previewGlossarySpelling(novel.id, entry.id, '카크', undefined, 'short-name')
      ).rejects.toMatchObject({ code: 'unsupported' });
    } finally {
      await db.delete(novels).where(eq(novels.id, novel.id));
      await cleanup();
    }
  }
);
