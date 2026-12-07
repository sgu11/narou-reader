import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/translations/episodes/[episodeId]/line-repair/route';
import { episodes, novels, translations, translationSessions } from '@/lib/db/schema';
import { createTestDb } from '../../helpers/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb }));

const episodeId = randomUUID();
const novelId = randomUUID();
const editionId = randomUUID();
const input = {
  editionId,
  section: 'body',
  line: 3,
  before: '카ナ가 떠났다.',
  after: '카나가 떠났다.',
};

function post(changes: Record<string, unknown> = {}) {
  return POST(
    new Request('http://localhost/line-repair', {
      method: 'POST',
      body: JSON.stringify({ ...input, ...changes }),
    }),
    { params: Promise.resolve({ episodeId }) }
  );
}

it.each(['', '   ', '두\n줄', '두\r줄', '두\u2028줄'])(
  'rejects an invalid line before opening a DB connection (%j)',
  async (after) => {
    const res = await post({ after });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_input' });
  }
);

describe.skipIf(!process.env.TEST_DATABASE_URL)('line repair with persisted editions', () => {
  let database: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    database = await createTestDb();
    getDb.mockReturnValue(database.db);
  });
  afterAll(async () => database?.cleanup());

  beforeEach(async () => {
    await database.db.insert(novels).values({
      id: novelId,
      sourceId: novelId,
      sourceUrl: 'https://example.test/line-repair',
      titleJa: '修正版',
    });
    await database.db.insert(episodes).values({
      id: episodeId,
      novelId,
      episodeNumber: 1,
      sourceEpisodeId: '1',
      sourceUrl: 'https://example.test/line-repair/1',
      rawHtmlChecksum: 'fixture-checksum',
      normalizedTextJa: '「カ」の字を見た。\n\nカナが出かけた。',
      prefaceJa: '前書き。',
      afterwordJa: '後書き。',
    });
    await database.db.insert(translations).values({
      id: editionId,
      episodeId,
      targetLanguage: 'ko',
      provider: 'test',
      modelName: 'test/model',
      promptVersion: 'v4',
      sourceChecksum: 'fixture-checksum',
      status: 'available',
      isCanonical: true,
      translatedText: '‘カ’자를 보았다.\r\n\r\n카ナ가 떠났다.',
      translatedPreface: '서문.',
      translatedAfterword: '후기.',
      qualityWarnings: [
        { code: 'UNTRANSLATED_SEGMENTS', severity: 'warning', message: 'body 3' },
        {
          code: 'API_TRUNCATION',
          severity: 'info',
          message: 'Earlier provider attempt hit a limit.',
        },
      ],
    });
  });
  afterEach(async () => {
    await database.db.delete(novels).where(eq(novels.id, novelId));
  });

  const storedEditions = () =>
    database.db.select().from(translations).where(eq(translations.episodeId, episodeId));

  it('publishes an immutable canonical replacement, recomputes diagnostics and allows a subsequent note edit', async () => {
    const response = await post();
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({
      origin: 'reviewed-repair',
      translatedText: '‘カ’자를 보았다.\r\n\r\n카나가 떠났다.',
      translatedPreface: '서문.',
      translatedAfterword: '후기.',
      qualityWarnings: [{ code: 'API_TRUNCATION', severity: 'info' }],
    });
    const saved = await storedEditions();
    expect(saved).toHaveLength(2);
    expect(saved.find(({ isCanonical }) => isCanonical)).toMatchObject({
      id: result.editionId,
      status: 'available',
      sourceChecksum: 'fixture-checksum',
      modelName: 'test/model',
      replacesTranslationId: editionId,
      promptFingerprint: expect.stringMatching(/^web-line-repair:[0-9a-f]{64}$/),
      qualityRepair: { webLineRepair: { section: 'body', line: 3 } },
    });
    expect(saved.find(({ id }) => id === editionId)).toMatchObject({
      isCanonical: false,
      translatedText: '‘カ’자를 보았다.\r\n\r\n카ナ가 떠났다.',
    });
    expect((await post()).status).toBe(409);
    const note = await post({
      editionId: result.editionId,
      section: 'preface',
      line: 1,
      before: '서문.',
      after: '고친 서문.',
    });
    expect(note.status).toBe(200);
    expect(await note.json()).toMatchObject({
      translatedPreface: '고친 서문.',
      translatedAfterword: '후기.',
    });
  });

  it.each([
    [{ before: '이미 바뀐 내용' }, 409, 'stale_line'],
    [{ line: 2 }, 409, 'stale_line'],
    [{ editionId: randomUUID() }, 409, 'stale_edition'],
    [{ after: '카ナ가 떠났다.' }, 422, 'invalid_replacement'],
    [{ after: '카나가 떠났다 カタカナ。' }, 422, 'invalid_replacement'],
    [{ line: 1, before: '‘カ’자를 보았다.', after: '글자를 보았다.' }, 422, 'invalid_replacement'],
  ])('rejects %j without changing the selected edition', async (changes, status, error) => {
    const res = await post(changes);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(await storedEditions()).toMatchObject([{ id: editionId, isCanonical: true }]);
  });

  it('rejects a stale source checksum and a misaligned section', async () => {
    await database.db
      .update(episodes)
      .set({ rawHtmlChecksum: 'new-source' })
      .where(eq(episodes.id, episodeId));
    expect(await (await post()).json()).toEqual({ error: 'stale_edition' });
    await database.db
      .update(episodes)
      .set({
        rawHtmlChecksum: 'fixture-checksum',
        normalizedTextJa: 'カナが出かけた。',
      })
      .where(eq(episodes.id, episodeId));
    expect(await (await post()).json()).toEqual({ error: 'unaligned' });
    expect(await storedEditions()).toHaveLength(1);
  });

  it('returns 409 during an active translation session', async () => {
    await database.db.insert(translationSessions).values({ novelId, modelName: 'test/model' });
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'active_translation' });
    expect(await storedEditions()).toMatchObject([{ id: editionId, isCanonical: true }]);
  });
});
