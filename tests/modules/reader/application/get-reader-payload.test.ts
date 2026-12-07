import { beforeEach, describe, expect, it, vi } from 'vitest';
import { episodes, novels, readingProgress, translations } from '@/lib/db/schema';
import { getReaderPayload } from '@/modules/reader/application/get-reader-payload';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb }));
vi.mock('@/modules/translation/application/server-model-settings', () => ({
  getServerModelSettings: async () => ({
    modelName: 'stored-model',
    favoriteModels: ['another-model'],
  }),
}));
vi.mock('@/lib/translate-cache', () => ({ lookupCachedTranslations: async () => new Map() }));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => 'reader',
}));

const episodeId = '00000000-0000-4000-8000-000000000012';
const novelId = '00000000-0000-4000-8000-000000000011';
const current = '00000000-0000-4000-8000-0000000000a1';
const older = '00000000-0000-4000-8000-0000000000a2';
const sameModel = '00000000-0000-4000-8000-0000000000a3';
const pending = '00000000-0000-4000-8000-0000000000a4';
const otherEpisode = '00000000-0000-4000-8000-0000000000a5';

const source = { site: 'syosetu' };
const completedAt = new Date('2026-04-11T01:00:00.000Z');
const warning = { code: 'UNTRANSLATED_SEGMENTS', message: 'Check body 3', severity: 'warning' };

beforeEach(() => {
  source.site = 'syosetu';
  const novel = {
    id: novelId,
    titleJa: 'Book',
    get sourceSite() {
      return source.site;
    },
  };
  const episode = {
    id: episodeId,
    novelId,
    episodeNumber: 2,
    normalizedTextJa: '原文',
    rawHtmlChecksum: 'current-source',
  };
  const history = [
    { id: pending, status: 'queued', modelName: 'pending' },
    {
      id: current,
      status: 'available',
      modelName: 'current',
      isCanonical: true,
      promptFingerprint: 'web-line-repair:hash',
      replacesTranslationId: sameModel,
      sourceChecksum: 'current-source',
      completedAt,
      hasWarnings: true,
      qualityRepair: { glossarySpelling: {}, webLineRepair: { section: 'body', line: 1 } },
      qualityWarnings: [warning, { code: 'bad_legacy_value' }],
    },
    { id: older, status: 'available', modelName: 'older', isCanonical: false, hasWarnings: false },
    {
      id: sameModel,
      status: 'available',
      modelName: 'older',
      isCanonical: false,
      replacesTranslationId: older,
      promptFingerprint: 'another-prompt',
      completedAt,
      hasWarnings: false,
    },
  ];
  getDb.mockReturnValue({
    select: (columns?: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: () => {
          if (table === episodes) {
            return columns
              ? { orderBy: () => Object.assign(Promise.resolve([]), { limit: async () => [] }) }
              : { limit: async () => [episode] };
          }
          if (table === novels) return { limit: async () => [novel] };
          if (table === translations && columns?.status) return { orderBy: async () => history };
          if (table === translations)
            return Promise.resolve(
              history.map(({ id, qualityWarnings }) => ({
                id,
                translatedText: id,
                qualityWarnings,
              }))
            );
          if (table === readingProgress) return { limit: async () => [] };
          return { limit: async () => [] };
        },
      }),
    }),
  });
});

describe('reader translation selection', () => {
  it('loads diagnostics and source revision, plus edition distinctions for the menu and compare view', async () => {
    const payload = await getReaderPayload(episodeId, sameModel);
    expect(payload?.translation).toMatchObject({
      id: current,
      qualityWarnings: [warning],
      sourceChecksum: 'current-source',
      origin: 'reviewed-repair',
      hasWarnings: true,
      canRepairLines: true,
    });
    expect(payload?.translations).toEqual([
      {
        id: current,
        modelName: 'current',
        isCanonical: true,
        origin: 'reviewed-repair',
        hasWarnings: true,
        completedAt: completedAt.toISOString(),
      },
      {
        id: older,
        modelName: 'older',
        isCanonical: false,
        origin: 'initial',
        hasWarnings: false,
        completedAt: null,
      },
      {
        id: sameModel,
        modelName: 'older',
        isCanonical: false,
        origin: 'retranslation',
        hasWarnings: false,
        completedAt: completedAt.toISOString(),
      },
    ]);
    expect(payload?.compareTranslation).toMatchObject({
      origin: 'retranslation',
      completedAt: completedAt.toISOString(),
    });
    expect((await getReaderPayload(episodeId, undefined, older))?.translation?.canRepairLines).toBe(
      false
    );
  });
  it('offers only the fixed model for new Nocturne translations and keeps older editions readable', async () => {
    source.site = 'nocturne';
    const payload = await getReaderPayload(episodeId, sameModel, older);
    expect(payload?.configuredModel).toBe('opencode-go/deepseek-v4.1-flash');
    expect(payload?.favoriteModels).toEqual([]);
    expect(payload?.translation?.id).toBe(older);
  });

  it('selects the specified older primary and compares by record ID, including a shared model name', async () => {
    const payload = await getReaderPayload(episodeId, sameModel, older.toUpperCase());
    expect(payload?.translation?.id).toBe(older);
    expect(payload?.compareTranslation?.translatedText).toBe(sameModel);
  });

  it('accepts the legacy compare model name and excludes the selected primary ID', async () => {
    const payload = await getReaderPayload(episodeId, 'older', older);
    expect(payload?.translation?.id).toBe(older);
    expect(payload?.compareTranslation?.translatedText).toBe(sameModel);
    expect((await getReaderPayload(episodeId, older, older))?.compareTranslation).toBeNull();
  });

  it.each(['invalid', pending, otherEpisode])(
    'falls back for an unavailable primary (%s)',
    async (primary) => {
      const payload = await getReaderPayload(episodeId, older, primary);
      expect(payload?.translation?.id).toBe(current);
      expect(payload?.compareTranslation?.translatedText).toBe(older);
    }
  );

  it('prefers the canonical available translation over a newer non-canonical translation by default', async () => {
    const novel = { id: novelId, titleJa: 'Book' };
    const episode = { id: episodeId, novelId, episodeNumber: 2, normalizedTextJa: '原文' };
    const history = [
      { id: current, status: 'available', isCanonical: false, modelName: 'newest-non-canonical' },
      { id: older, status: 'available', isCanonical: true, modelName: 'canonical-model' },
    ];
    getDb.mockReturnValue({
      select: (columns?: Record<string, unknown>) => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === episodes) {
              return columns
                ? { orderBy: () => Object.assign(Promise.resolve([]), { limit: async () => [] }) }
                : { limit: async () => [episode] };
            }
            if (table === novels) return { limit: async () => [novel] };
            if (table === translations && columns?.status) return { orderBy: async () => history };
            if (table === translations)
              return Promise.resolve(history.map(({ id }) => ({ id, translatedText: id })));
            if (table === readingProgress) return { limit: async () => [] };
            return { limit: async () => [] };
          },
        }),
      }),
    });

    const payload = await getReaderPayload(episodeId);
    expect(payload?.translation?.id).toBe(older);
    expect(payload?.translation?.modelName).toBe('canonical-model');
  });
});
