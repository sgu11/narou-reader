import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/novels/[novelId]/episode-work/route';
import { episodes, novels, translationSessions } from '@/lib/db/schema';
import { episodeWorkSelectionSchema } from '@/modules/translation/api/episode-work-schema';
import {
  DEEPSEEK_EPISODE_WORKER,
  MUSE_EPISODE_WORKER,
} from '@/modules/translation/domain/episode-pipeline';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => {
  vi.stubEnv('TRANSLATION_PROVIDER', 'opencode-go');
  vi.stubEnv('OPENCODE_API_KEY', 'fixture-provider-key');
  vi.stubEnv('OPENROUTER_REASONING_TRANSLATE', 'off');
  return { getDb: vi.fn(), enqueue: vi.fn(), supported: vi.fn(), settings: vi.fn() };
});
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/translation/application/server-model-settings', () => ({
  getServerModelSettings: mocks.settings,
}));
vi.mock('@/modules/translation/infra/model-catalog', async (original) => ({
  ...(await original<typeof import('@/modules/translation/infra/model-catalog')>()),
  isSupportedTranslationModel: mocks.supported,
}));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => '00000000-0000-4000-a000-000000000001',
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));

afterAll(() => vi.unstubAllEnvs());

it('accepts bounded model and reasoning options only for translation actions', () => {
  const selection = { action: 'translate', limit: 10 };
  expect(
    episodeWorkSelectionSchema.safeParse({ ...selection, modelName: ' Worker ', reasoning: 'low' })
      .data
  ).toMatchObject({ modelName: 'Worker', reasoning: 'low' });
  expect(episodeWorkSelectionSchema.safeParse({ ...selection, modelName: ' ' }).success).toBe(
    false
  );
  expect(episodeWorkSelectionSchema.safeParse({ ...selection, reasoning: 'high' }).success).toBe(
    false
  );
  expect(
    episodeWorkSelectionSchema.safeParse({ ...selection, action: 'repair', reasoning: 'low' })
      .success
  ).toBe(false);
});

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'episode work preview and frozen session admission',
  () => {
    let database: Awaited<ReturnType<typeof createTestDb>>;
    const novelId = randomUUID();
    const selection = { action: 'translate', limit: 10 } as const;

    function request(options: Record<string, unknown> = {}, expected?: string) {
      return POST(
        new NextRequest(`http://localhost/api/novels/${novelId}/episode-work`, {
          method: 'POST',
          body: JSON.stringify({ selection: { ...selection, ...options }, expected }),
        }),
        { params: Promise.resolve({ novelId }) }
      );
    }

    beforeAll(async () => {
      database = await createTestDb();
      mocks.getDb.mockReturnValue(database.db);
    });
    afterAll(async () => database?.cleanup());
    beforeEach(async () => {
      mocks.supported.mockReset().mockResolvedValue(true);
      mocks.enqueue.mockReset();
      mocks.settings.mockReturnValue({
        globalPrompt: '',
        modelName: MUSE_EPISODE_WORKER,
        provider: 'opencode-go',
        workloadOverrides: { translate: MUSE_EPISODE_WORKER },
        favoriteModels: [
          DEEPSEEK_EPISODE_WORKER,
          MUSE_EPISODE_WORKER,
          DEEPSEEK_EPISODE_WORKER,
          'other/model',
        ],
      });
      await database.db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test',
        titleJa: 'Work',
      });
      await database.db.insert(episodes).values({
        novelId,
        episodeNumber: 1,
        sourceEpisodeId: '1',
        sourceUrl: 'https://example.test/1',
        fetchStatus: 'fetched',
        normalizedTextJa: '最初の行。',
      });
    });
    afterEach(async () => {
      await database.db.delete(novels).where(eq(novels.id, novelId));
    });
    const sessions = () =>
      database.db
        .select()
        .from(translationSessions)
        .where(eq(translationSessions.novelId, novelId));

    it('binds the effective model and requested reasoning to the preview and freezes Flash low on admission', async () => {
      const base = await (await request()).json();
      expect(base).toMatchObject({
        model: MUSE_EPISODE_WORKER,
        modelLocked: false,
        total: 1,
        availableModels: [MUSE_EPISODE_WORKER, DEEPSEEK_EPISODE_WORKER],
      });
      const flash = { modelName: DEEPSEEK_EPISODE_WORKER };
      const defaultFlash = await (await request(flash)).json();
      const precise = { ...flash, reasoning: 'low' };
      const preview = await (await request(precise)).json();
      expect(preview.model).toBe(DEEPSEEK_EPISODE_WORKER);
      expect(defaultFlash.signature).not.toBe(base.signature);
      expect(preview.signature).not.toBe(defaultFlash.signature);
      const changed = await request(flash, preview.signature);
      expect(changed.status).toBe(409);
      expect(await changed.json()).toEqual({ code: 'plan_changed' });
      expect(await sessions()).toEqual([]);

      const accepted = await request(precise, preview.signature);
      expect(accepted.status).toBe(202);
      expect(await accepted.json()).toEqual({ queued: 1 });
      expect(await sessions()).toMatchObject([
        {
          modelName: DEEPSEEK_EPISODE_WORKER,
          runtimeProfileSnapshot: { reasoning: 'low', episodePipeline: 'opencode-go-deepseek-v2' },
        },
      ]);
      expect(mocks.enqueue).toHaveBeenCalledWith(
        'translation.session-advance',
        expect.any(Object),
        expect.any(Object)
      );
    });

    it('detects a changed default Worker and rejects catalog-incompatible overrides', async () => {
      const base = await (await request()).json();
      const previous = mocks.settings();
      mocks.settings.mockReturnValue({
        ...previous,
        workloadOverrides: { translate: DEEPSEEK_EPISODE_WORKER },
      });
      expect((await request({}, base.signature)).status).toBe(409);
      const invalid = await request({ modelName: 'other/model' });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ code: 'unsupported_model' });
      expect(mocks.supported).not.toHaveBeenCalled();
      mocks.supported.mockResolvedValue(false);
      expect((await request({ modelName: MUSE_EPISODE_WORKER })).status).toBe(400);
      expect(await sessions()).toEqual([]);
    });

    it('retains the Muse pipeline default when precision is selected', async () => {
      const options = { reasoning: 'low' };
      const preview = await (await request(options)).json();
      expect((await request(options, preview.signature)).status).toBe(202);
      expect(await sessions()).toMatchObject([
        {
          modelName: MUSE_EPISODE_WORKER,
          runtimeProfileSnapshot: { reasoning: 'off', episodePipeline: 'opencode-go-muse-v2' },
        },
      ]);
    });

    it('locks Nocturne to Flash while retaining its explicit low effort', async () => {
      await database.db
        .update(novels)
        .set({ sourceSite: 'nocturne' })
        .where(eq(novels.id, novelId));
      const options = { modelName: MUSE_EPISODE_WORKER, reasoning: 'low' };
      const preview = await (await request(options)).json();
      expect(preview).toMatchObject({
        model: DEEPSEEK_EPISODE_WORKER,
        availableModels: [DEEPSEEK_EPISODE_WORKER],
        modelLocked: true,
      });
      expect((await request(options, preview.signature)).status).toBe(202);
      expect(mocks.supported).not.toHaveBeenCalled();
      expect(await sessions()).toMatchObject([
        { modelName: DEEPSEEK_EPISODE_WORKER, runtimeProfileSnapshot: { reasoning: 'low' } },
      ]);
    });
  }
);
