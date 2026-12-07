// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EpisodeWorkDialog } from '@/components/episode-work-dialog';
import {
  DEEPSEEK_EPISODE_WORKER,
  MUSE_EPISODE_WORKER,
} from '@/modules/translation/domain/episode-pipeline';
import type { EpisodeWorkPreview } from '@/modules/translation/api/episode-work-schema';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const preview = {
  available: 1,
  total: 1,
  excluded: 0,
  busy: 0,
  translate: 1,
  collect: 0,
  numbers: [4],
  signature: 'default-plan',
  model: DEEPSEEK_EPISODE_WORKER,
  availableModels: [DEEPSEEK_EPISODE_WORKER, MUSE_EPISODE_WORKER],
  modelLocked: false,
} satisfies EpisodeWorkPreview;

function renderDialog() {
  const onQueued = vi.fn();
  render(
    <EpisodeWorkDialog
      novelId="novel"
      draft={{ action: 'translate', label: '번역 대상' }}
      episodes={[]}
      saved={null}
      batchDownloading={false}
      onClose={vi.fn()}
      onDownload={vi.fn()}
      onQueued={onQueued}
    />
  );
  return onQueued;
}

it('refreshes the preview for both settings and submits only the active signature', async () => {
  const precisePreview = Promise.withResolvers<Response>();
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const { selection, expected } = JSON.parse(String(init.body));
    if (expected) return Response.json({ queued: 1 }, { status: 202 });
    if (selection.reasoning === 'low') return precisePreview.promise;
    return Response.json({ ...preview, model: selection.modelName ?? preview.model });
  });
  vi.stubGlobal('fetch', fetchMock);
  const onQueued = renderDialog();
  const model = await screen.findByRole('combobox', { name: '번역 모델' });
  const submit = screen.getByRole('button', { name: '대기열에 추가' });
  expect(model).toHaveValue(DEEPSEEK_EPISODE_WORKER);
  fireEvent.change(model, { target: { value: MUSE_EPISODE_WORKER } });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '정밀 번역 · 추론 low' }));
  expect(model).toHaveValue(MUSE_EPISODE_WORKER);
  expect(submit).toBeDisabled();
  expect(screen.getByText('Muse는 모델 기본 추론 설정을 사용합니다.')).toBeVisible();
  precisePreview.resolve(
    Response.json({ ...preview, signature: 'precise-plan', model: MUSE_EPISODE_WORKER })
  );
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(onQueued).toHaveBeenCalledWith(1));
  expect(JSON.parse(String(fetchMock.mock.lastCall?.[1].body))).toEqual({
    selection: { action: 'translate', limit: 10, modelName: MUSE_EPISODE_WORKER, reasoning: 'low' },
    expected: 'precise-plan',
  });
});

it('shows the locked worker and omits both controls for collection', async () => {
  const fetchMock = vi.fn(async () =>
    Response.json({ ...preview, modelLocked: true, availableModels: [DEEPSEEK_EPISODE_WORKER] })
  );
  vi.stubGlobal('fetch', fetchMock);
  renderDialog();
  expect(await screen.findByText(`실행 모델 · ${DEEPSEEK_EPISODE_WORKER}`)).toBeVisible();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByRole('button', { name: '기본 속도' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: '원문 수집' }));
  expect(screen.queryByRole('group', { name: '번역 추론' })).toBeNull();
});
