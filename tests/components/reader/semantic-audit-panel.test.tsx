// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReaderQualityBanner } from '@/components/reader/reader-quality-banner';
import { useReaderMode } from '@/components/reader/reader-mode';
import { SemanticAuditReaderProvider } from '@/components/reader/semantic-audit-panel';
import { TranslationToggle } from '@/components/translation-toggle';
import type { SemanticAuditSnapshot } from '@/modules/translation/application/semantic-audit-jobs';

const watch = vi.hoisted(() => vi.fn<(options: unknown) => () => void>(() => () => {}));
vi.mock('@/lib/http/watch-job', () => ({ watchJob: watch }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const episodeId = '02f1777f-9802-49e3-a192-a1d7db0e455b';
const editionId = '34c95631-0cc1-4e81-8fed-24b568ad51bc';
const jobId = 'b9f8e568-a6a8-4ceb-be44-642a02c95b9b';
const newId = '673a569f-07b9-4f6e-a610-07ace402c785';
const endpoint = `/api/translations/episodes/${episodeId}/semantic-audit`;
const warnings = [{ code: 'POSSIBLE_LINE_OMISSION', message: 'line 3', severity: 'info' as const }];
const original = {
  id: editionId,
  modelName: 'translator',
  isCanonical: true,
  canRepairLines: true,
  translatedText: '잘못된 주체.\n\n잘못된 말투.',
  translatedPreface: null,
  translatedAfterword: null,
  qualityWarnings: warnings,
};
const snapshot: SemanticAuditSnapshot = {
  jobId,
  editionId,
  status: 'completed',
  stage: 'completed',
  stale: false,
  modelName: 'reviewer',
  checkedLines: 2,
  totalLines: 2,
  suggestions: [
    {
      line: 1,
      category: 'actor_inversion',
      before: '잘못된 주체.',
      source: '主体。',
      after: '바른 주체.',
      reason: '주체가 뒤바뀌었습니다.',
    },
    {
      line: 3,
      category: 'register_break',
      before: '잘못된 말투.',
      source: '話し方。',
      after: '맞는 말투.',
      reason: '말투가 전환됩니다.',
    },
  ],
};

function renderReader({ reviewMode = true, canonical = true } = {}) {
  const jump = vi.fn();
  function CurrentEdition() {
    const { translation } = useReaderMode();
    return (
      <p data-testid="current-edition" data-edition={translation?.id}>
        {translation?.translatedText}
      </p>
    );
  }
  render(
    <SemanticAuditReaderProvider
      episodeId={episodeId}
      reviewMode={reviewMode}
      initialMode="both"
      initialTranslation={{ ...original, isCanonical: canonical }}
      restoreSession={false}
    >
      <TranslationToggle
        episodeId={episodeId}
        configuredModel="translator"
        favoriteModels={[]}
        initialAttempt={null}
      />
      <ReaderQualityBanner episodeId={episodeId} warnings={warnings} jumpToLine={jump} />
      <CurrentEdition />
    </SemanticAuditReaderProvider>
  );
  return jump;
}

it('loads an existing audit from the banner, keeps edits across a jump, and publishes checked patches', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json({ error: 'active_translation' }, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({
        editionId: newId,
        origin: 'reviewed-repair',
        translatedText: '직접 수정한 문장.\n\n잘못된 말투.',
        translatedPreface: null,
        translatedAfterword: null,
        qualityWarnings: [],
        completedAt: '2026-12-07T01:00:00Z',
      })
    );
  vi.stubGlobal('fetch', fetchMock);
  const jump = renderReader();
  const banner = screen.getByRole('region', { name: '품질 주의' });
  fireEvent.click(within(banner).getByRole('button', { name: 'AI 의미 검수' }));
  expect(await screen.findByText('주체가 뒤바뀌었습니다.')).toBeVisible();
  expect(screen.getByText('主体。')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: '1줄' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: '3줄' }));
  fireEvent.change(screen.getByRole('textbox', { name: '1줄 한국어 수정안' }), {
    target: { value: '직접 수정한 문장.' },
  });
  fireEvent.click(screen.getAllByRole('button', { name: '줄로 이동' })[0]);
  expect(jump).toHaveBeenCalledExactlyOnceWith({ section: 'body', line: 1 });
  fireEvent.click(within(banner).getByRole('button', { name: 'AI 의미 검수' }));
  expect(screen.getByRole('textbox', { name: '1줄 한국어 수정안' })).toHaveValue(
    '직접 수정한 문장.'
  );
  fireEvent.click(screen.getByRole('button', { name: '선택한 1줄 반영' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('번역이 진행 중');
  expect(screen.getByTestId('current-edition')).toHaveAttribute('data-edition', editionId);

  fireEvent.click(screen.getByRole('button', { name: '선택한 1줄 반영' }));
  expect(await screen.findByText('수정한 1줄을 새 번역판에 반영했습니다.')).toBeVisible();
  expect(screen.getByTestId('current-edition')).toHaveAttribute('data-edition', newId);
  expect(screen.getByTestId('current-edition')).toHaveTextContent('직접 수정한 문장.');
  expect(fetchMock.mock.calls[0][0]).toBe(`${endpoint}?editionId=${editionId}`);
  const [path, request] = fetchMock.mock.calls.at(-1)!;
  expect(path).toBe(`${endpoint}/apply`);
  expect(JSON.parse(request.body)).toEqual({
    jobId,
    patches: [{ line: 1, before: '잘못된 주체.', after: '직접 수정한 문장.' }],
  });
});

it('starts from the model menu, watches the job, and shows a completed audit with zero findings', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ jobId }, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({ ...snapshot, status: 'queued', stage: 'queued', suggestions: [] })
    )
    .mockResolvedValueOnce(Response.json({ ...snapshot, suggestions: [] }));
  vi.stubGlobal('fetch', fetchMock);
  renderReader({ reviewMode: false });
  expect(screen.queryByRole('button', { name: 'AI 의미 검수' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /모델\s*translator/ }));
  fireEvent.click(screen.getByRole('button', { name: 'AI 의미 검수' }));
  fireEvent.click(await screen.findByRole('button', { name: '의미 검수 시작' }));
  expect(await screen.findByText('의미 검수가 대기 중입니다.')).toBeVisible();
  const options = watch.mock.calls[0][0] as {
    id: string;
    onSnapshot: (
      job: { status: string; result?: { processed: number; total: number } },
      signal: AbortSignal
    ) => Promise<void>;
  };
  expect(options.id).toBe(jobId);
  await act(() => options.onSnapshot({ status: 'running' }, new AbortController().signal));
  expect(screen.getByText('이 번역판의 의미를 검수하는 중…')).toBeVisible();
  await act(() =>
    options.onSnapshot(
      { status: 'running', result: { processed: 1, total: 2 } },
      new AbortController().signal
    )
  );
  expect(screen.getByText('의미 검수 중 · 2개 구간 중 1개 완료')).toBeVisible();
  await act(() => options.onSnapshot({ status: 'completed' }, new AbortController().signal));
  expect(screen.getByText('심각한 의미 오류가 발견되지 않았습니다.')).toBeVisible();
});

it.each([
  [{ ...snapshot, stale: true }, '번역판이나 원문이 바뀌었습니다', false],
  [{ ...snapshot, status: 'failed', stage: 'failed' }, '의미 검수를 완료하지 못했습니다', true],
])('shows a safe terminal state for %j', async (result, message, retry) => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ jobId }, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({ ...snapshot, status: 'queued', stage: 'queued', suggestions: [] })
    );
  vi.stubGlobal('fetch', fetchMock);
  renderReader();
  fireEvent.click(screen.getByRole('button', { name: 'AI 의미 검수' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(screen.queryByRole('button', { name: /줄 반영/ })).toBeNull();
  if (retry) {
    fireEvent.click(screen.getByRole('button', { name: '검수 다시 시도' }));
    expect(await screen.findByText('의미 검수가 대기 중입니다.')).toBeVisible();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ editionId, force: true });
  }
});
