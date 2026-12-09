import { expect, test } from '@playwright/test';
import type {
  V2LibraryIndexResponse,
  V2NovelDetailResponse,
  V2ReaderEpisodeResponse,
} from '../../v2/src/types/api';

test('reviews warnings and saves one aligned line without moving reading progress', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await page.request.get('/api/v2/library/index');
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  if (!novel) throw new Error('The browser library fixture is required');
  const workApi = `/api/v2/novels/${novel.novelId}`;
  const { episodes } = (await (await page.request.get(workApi)).json()) as V2NovelDetailResponse;
  const episode = episodes.find((row) => row.translationStatus === 'available');
  if (!episode) throw new Error('The translated episode fixture is required');
  const readerApi = `/api/v2/reader/episodes/${episode.id}`;
  const reader = (await (await page.request.get(readerApi)).json()) as V2ReaderEpisodeResponse;
  if (!reader.translation || !reader.translations[0])
    throw new Error('The translated episode fixture has no translation');

  const edition = reader.translations[0];
  const repairedId = '7787fc45-45e1-4f4f-8e84-147cf492a402';
  const auditedId = '85293e53-fe90-4a6a-8bde-8c74d2df688f';
  const jobId = '07f67f09-6734-424b-88d2-2fdb93053ecb';
  const ja = '扉を開けた。\n\n鳥が鳴いた。';
  const before = '鳥가 울었다.';
  const after = '새가 울었다.';
  const warning = {
    code: 'UNTRANSLATED_SEGMENTS',
    severity: 'warning',
    message: 'Japanese text remains on body 3.',
  } as const;
  let saved = false;
  let applied = false;
  let snapshots = 0;
  let progressWrites = 0;
  await page.route('**/api/progress', (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    progressWrites += 1;
    return route.fulfill({ status: 204 });
  });
  await page.route(`**${readerApi}**`, (route) => {
    const primary = new URL(route.request().url()).searchParams.get('primary');
    const audited = primary === auditedId;
    const repaired = primary === repairedId || audited;
    return route.fulfill({
      json: {
        ...reader,
        episode: { ...reader.episode, sourceTextJa: ja },
        translation: {
          ...reader.translation,
          id: audited ? auditedId : repaired ? repairedId : edition.id,
          translatedText: `${audited ? '그는 문을 열었다.' : '문을 열었다.'}\n\n${repaired ? after : before}`,
          canRepairLines: true,
          isCanonical: true,
          qualityWarnings: repaired ? [] : [warning],
        },
        translations: audited
          ? [{ ...edition, id: auditedId }, { ...edition, id: repairedId }, edition]
          : repaired
            ? [{ ...edition, id: repairedId }, edition]
            : [edition],
        alignedPairs: [],
      },
    });
  });
  await page.route('**/api/translations/quality/summary?**', (route) =>
    route.fulfill({
      json: {
        total: 1,
        bySeverity: { info: 0, warning: 1, error: 0 },
        byCode: [{ code: warning.code, count: 1, severity: warning.severity }],
      },
    })
  );
  await page.route('**/api/translations/quality/list?**', (route) => {
    const severity = new URL(route.request().url()).searchParams.get('severity');
    return route.fulfill({
      json: {
        items:
          severity === 'error'
            ? []
            : [
                {
                  translationId: edition.id,
                  episodeId: episode.id,
                  episodeNumber: episode.episodeNumber,
                  episodeTitleJa: '試験章',
                  episodeTitleKo: '교정 연습',
                  warnings: [warning],
                },
              ],
        nextOffset: null,
      },
    });
  });
  await page.route(`**/api/novels/${novel.novelId}/quality/rescan`, (route) => {
    expect(route.request().method()).toBe('POST');
    return route.fulfill({ json: { scanned: 3, updated: 1, flagged: 1, cleared: 1 } });
  });
  await page.route(`**/api/translations/episodes/${episode.id}/line-repair`, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      editionId: edition.id,
      section: 'body',
      line: 3,
      before,
      after,
    });
    saved = true;
    return route.fulfill({ json: { editionId: repairedId } });
  });
  await page.route(/\/semantic-audit(?:\?|$)/, (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ editionId: repairedId, force: false });
      return route.fulfill({ status: 202, json: { jobId } });
    }
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('jobId')) return route.fulfill({ status: 404 });
    expect(params.get('jobId')).toBe(jobId);
    snapshots += 1;
    return route.fulfill({
      json: {
        jobId,
        editionId: repairedId,
        status: snapshots === 1 ? 'queued' : 'completed',
        stale: false,
        modelName: 'test/reviewer',
        checkedLines: snapshots === 1 ? 0 : 2,
        totalLines: 2,
        suggestions:
          snapshots === 1
            ? []
            : [
                {
                  line: 1,
                  source: '扉を開けた。',
                  before: '문을 열었다.',
                  after: '그는 문을 열었다.',
                  reason: '앞 문장의 주어를 유지합니다.',
                  category: 'actor_inversion',
                },
                {
                  line: 3,
                  source: '鳥が鳴いた。',
                  before: after,
                  after: '새가 지저귀었다.',
                  reason: '원문의 소리를 살립니다.',
                  category: 'idiom_literalism',
                },
              ],
      },
    });
  });
  await page.route('**/semantic-audit/apply', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      jobId,
      patches: [{ line: 1, before: '문을 열었다.', after: '그는 문을 열었다.' }],
    });
    applied = true;
    return route.fulfill({ json: { editionId: auditedId } });
  });

  const detailPath = `/v2/novels/${novel.novelId}?tab=translation`;
  await page.goto(detailPath);
  const section = page.locator('#translation-quality');
  await section.locator('summary').click();
  await section.getByRole('button', { name: /오류/ }).click();
  await expect(section.getByText('이 조건에 맞는 회차가 없습니다.')).toBeVisible();
  await section.getByRole('button', { name: /^경고/ }).click();
  await section.getByRole('button', { name: '전체 경고 재검사' }).click();
  await expect(section.getByRole('status')).toHaveText('3화 검사 · 1화 경고 · 1화 경고 해소');
  await section.getByRole('link', { name: /교정 연습/ }).click();
  await expect(page).toHaveURL(/review=quality/);
  await expect(page.locator('#reader-line-body-3')).toBeFocused();
  const line = page.getByRole('region', { name: '본문 3줄 교정' });
  await expect(line.getByText('鳥が鳴いた。', { exact: true })).toBeVisible();
  await line.getByRole('button', { name: '이 줄 수정' }).click();
  const input = line.getByRole('textbox', { name: '한국어 번역 줄' });
  await expect(input).toHaveValue(before);
  await input.fill(after);
  await line.getByRole('button', { name: '수정한 줄 저장' }).click();
  await expect(page).toHaveURL(new RegExp(repairedId));
  await expect(line.getByRole('status')).toHaveText('수정한 줄을 새 판본에 저장했습니다.');
  await expect(line.getByText(after, { exact: true })).toBeVisible();
  expect(saved).toBe(true);

  await page.getByRole('button', { name: '판본 비교', exact: true }).click();
  const comparison = page.getByRole('dialog', { name: '번역 판본 비교' });
  await expect(comparison.getByText(before, { exact: true })).toBeVisible();
  await expect(comparison.getByText(after, { exact: true })).toBeVisible();
  await comparison.getByRole('checkbox', { name: '다른 줄만 보기' }).check();
  await expect(comparison.getByText('문을 열었다.', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(comparison).not.toBeVisible();
  await page.getByRole('button', { name: 'AI 의미 검수', exact: true }).click();
  const audit = page.getByRole('dialog', { name: 'AI 의미 검수' });
  await audit.getByRole('button', { name: '검수 요청' }).click();
  await expect(audit.getByText('검수 대기 중…')).toBeVisible();
  const unselected = audit.getByRole('checkbox', { name: '3줄 반영' });
  await expect(unselected).toBeVisible({ timeout: 10_000 });
  await expect(unselected).not.toBeChecked();
  await audit.getByRole('checkbox', { name: '1줄 반영' }).check();
  await audit.getByRole('button', { name: '선택한 1줄 반영' }).click();
  await expect(page).toHaveURL(new RegExp(auditedId));
  await expect(audit).not.toBeVisible();
  await expect(page.getByText('검수 제안 1줄을 새 판본에 반영했습니다.')).toBeVisible();
  expect(applied).toBe(true);
  await page.getByRole('link', { name: '작품 경고 목록' }).click();
  await expect(page).toHaveURL(`${detailPath}#translation-quality`);
  await expect(section).toHaveAttribute('open', '');
  expect(progressWrites).toBe(0);
});
