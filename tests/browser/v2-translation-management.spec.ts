import { expect, test } from '@playwright/test';
import type {
  V2LibraryIndexResponse,
  V2NovelDetailResponse,
  V2ReaderEpisodeResponse,
} from '../../v2/src/types/api';

test('manages editions and confirms work on the v2 translation tab', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await page.request.get('/api/v2/library/index');
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  if (!novel) throw new Error('The browser library fixture is required');
  const novelPath = `/api/v2/novels/${novel.novelId}`;
  const { episodes, translatedByModel } = (await (
    await page.request.get(novelPath)
  ).json()) as V2NovelDetailResponse;
  const episode = episodes.find(({ translationStatus }) => translationStatus === 'available')!;
  const readerPath = `/api/v2/reader/episodes/${episode.id}`;
  const reader = (await (await page.request.get(readerPath)).json()) as V2ReaderEpisodeResponse;
  const edition = reader.translations[0];
  const archiveModel = translatedByModel.find(({ modelName }) => modelName === edition.modelName)!;
  let removed = false;
  await page.route(`**${readerPath}`, (route) =>
    route.fulfill({
      json: {
        ...reader,
        configuredModel: edition.modelName,
        translations: removed ? reader.translations.slice(1) : reader.translations,
      },
    })
  );
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );

  const actionPath = `/api/translations/episodes/${episode.id}`;
  await page.route(`**${actionPath}/request`, async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({
      modelName: edition.modelName,
      replacesTranslationId: edition.id,
    });
    await route.fulfill({ status: 202, json: { translationId: edition.id, status: 'queued' } });
  });
  const deletedScopes: unknown[] = [];
  await page.route(`**${actionPath}/discard`, async (route) => {
    expect(route.request().method()).toBe('DELETE');
    deletedScopes.push(route.request().postDataJSON());
    removed = true;
    await route.fulfill({ json: { deletedCount: 1 } });
  });
  await page.route(`**/api/novels/${novel.novelId}/translations/discard`, async (route) => {
    expect(route.request().method()).toBe('DELETE');
    deletedScopes.push(route.request().postDataJSON());
    await route.fulfill({ json: { deletedCount: 2 } });
  });
  await page.route(`**/api/novels/${novel.novelId}/bulk-retranslate`, async (route) => {
    expect(route.request().method()).toBe('POST');
    await route.fulfill({ status: 202, json: { total: 2 } });
  });

  const workPath = `/v2/novels/${novel.novelId}`;
  await page.goto(workPath);
  await page.getByRole('button', { name: '번역 정보', exact: true }).click();
  await expect(page).toHaveURL(`${workPath}?tab=translation`);
  const archive = page.getByRole('region', { name: '번역 보관함' });
  await archive.getByRole('spinbutton', { name: '회차 번호' }).fill(String(episode.episodeNumber));
  await archive.getByRole('button', { name: '판본 보기' }).click();
  await expect(archive.getByRole('link', { name: '판본 읽기' }).first()).toHaveAttribute(
    'href',
    `/v2/reader/${episode.id}?primary=${edition.id}`
  );
  await archive.getByRole('button', { name: '이 회차 재번역' }).click();
  await expect(archive.getByRole('status')).toContainText('번역을 요청했습니다.');

  const removeEdition = archive.getByRole('button', { name: '판본 삭제', exact: true }).first();
  const deleteDialog = page.getByRole('dialog', { name: '번역 삭제 확인' });
  await removeEdition.click();
  await expect(deleteDialog).toContainText(
    `${episode.episodeNumber}화의 ${edition.modelName} 판본`
  );
  await deleteDialog.getByRole('button', { name: '취소' }).click();
  expect(deletedScopes).toHaveLength(0);
  await removeEdition.click();
  await deleteDialog.getByRole('button', { name: '삭제', exact: true }).click();
  await expect(archive.getByRole('status')).toHaveText('번역판 1개를 삭제했습니다.');
  expect(deletedScopes).toEqual([{ translationId: edition.id }]);

  await archive.getByText('작품 단위 작업', { exact: true }).click();
  await archive.getByRole('combobox', { name: '보관 모델' }).selectOption(archiveModel.modelName);
  await archive.getByRole('button', { name: '선택 모델 번역 삭제' }).click();
  await expect(deleteDialog).toContainText(archiveModel.modelName);
  await deleteDialog.getByRole('button', { name: '삭제', exact: true }).click();
  await expect(archive.getByRole('status')).toHaveText('번역판 2개를 삭제했습니다.');
  expect(deletedScopes).toHaveLength(2);
  expect(deletedScopes[1]).toEqual({ modelName: archiveModel.modelName });

  await archive.getByRole('button', { name: '작품 전체 번역 삭제' }).click();
  await expect(deleteDialog).toContainText('전체 번역을 영구 삭제합니다.');
  await deleteDialog.getByRole('button', { name: '삭제', exact: true }).click();
  await expect(archive.getByRole('status')).toHaveText('번역판 2개를 삭제했습니다.');
  expect(deletedScopes).toHaveLength(3);
  expect(deletedScopes[2]).toEqual({});

  await archive.getByRole('button', { name: '기존 번역 일괄 재번역' }).click();
  await page
    .getByRole('dialog', { name: '일괄 재번역 확인' })
    .getByRole('button', { name: '재번역 요청' })
    .click();
  await expect(archive.getByRole('status')).toHaveText('2화의 재번역을 요청했습니다.');
});
