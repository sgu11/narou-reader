import { expect, test } from '@playwright/test';
import type {
  V2GlossaryItem,
  V2LibraryIndexResponse,
  V2NovelDetailResponse,
  V2ReaderEpisodeResponse,
} from '../../v2/src/types/api';

test('reviews glossary suggestions from the v2 reader inspector', async ({ page }) => {
  const library = await page.request.get('/api/v2/library/index');
  expect(library.ok()).toBe(true);
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  if (!novel) throw new Error('The browser library fixture is required');

  const detail = await page.request.get(`/api/v2/novels/${novel.novelId}`);
  expect(detail.ok()).toBe(true);
  const { episodes } = (await detail.json()) as V2NovelDetailResponse;
  const entriesPath = `/api/novels/${novel.novelId}/glossary/entries`;
  const entries: V2GlossaryItem[] = [];

  try {
    for (const [termJa, termKo] of [
      ['アカネ', '아카네'],
      ['ミズキ', '미즈키'],
    ]) {
      const response = await page.request.post(entriesPath, {
        data: { termJa, termKo, category: 'character', status: 'suggested' },
      });
      expect(response.status()).toBe(201);
      entries.push((await response.json()).entry);
    }
    const [confirmed, rejected] = entries;

    const episodeId = episodes[0].id;
    const legacy = {
      id: '00000000-0000-4000-8000-000000000001',
      termJa: '旧用語',
      termKo: '예전 용어',
      category: 'term',
      status: 'suggested',
      reading: null,
      notes: null,
      importance: 3,
    } satisfies V2GlossaryItem;
    await page.route(`**/api/v2/reader/episodes/${episodeId}`, async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as V2ReaderEpisodeResponse;
      await route.fulfill({
        response,
        json: { ...data, v2Glossary: [...data.v2Glossary, legacy] },
      });
    });
    await page.goto(`/v2/reader/${episodeId}`);
    const inspector = page.getByRole('complementary', { name: '인스펙터' });
    await page.getByRole('button', { name: '조판 설정' }).click();
    await inspector.getByRole('tab', { name: '용어집' }).click();
    const card = (termKo: string) =>
      inspector.getByRole('article').filter({ has: page.getByRole('button', { name: termKo }) });

    await expect(card(legacy.termKo)).toContainText('용어 · 참고');
    await expect(card(legacy.termKo).getByRole('button', { name: /확정|반려/ })).toHaveCount(0);

    await page.route(
      `**${entriesPath}/${confirmed.id}`,
      (route) => route.fulfill({ status: 409, json: { error: 'A translation session is active' } }),
      { times: 1 }
    );
    await card(confirmed.termKo).getByRole('button', { name: '✓ 확정', exact: true }).click();
    await expect(card(confirmed.termKo).getByRole('alert')).toHaveText(
      '번역 세션이 끝난 뒤 다시 시도해 주세요.'
    );

    for (const [entry, action] of [
      [confirmed, '✓ 확정'],
      [rejected, '반려'],
    ] as const) {
      const response = page.waitForResponse((candidate) =>
        new URL(candidate.url()).pathname.endsWith(`${entriesPath}/${entry.id}`)
      );
      await card(entry.termKo).getByRole('button', { name: action, exact: true }).click();
      expect((await response).status()).toBe(200);
    }
    await expect(card(confirmed.termKo)).toContainText('인물 · 확정');
    await expect(card(rejected.termKo)).toHaveCount(0);

    const saved = await page.request.get(entriesPath);
    expect(saved.ok()).toBe(true);
    expect((await saved.json()).entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: confirmed.id, status: 'confirmed' }),
        expect.objectContaining({ id: rejected.id, status: 'rejected' }),
      ])
    );
  } finally {
    for (const entry of entries) {
      const response = await page.request.delete(`${entriesPath}/${entry.id}`);
      expect(response.ok()).toBe(true);
    }
  }
});
