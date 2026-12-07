// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReaderModeProvider } from '@/components/reader/reader-mode';
import { ReaderText } from '@/components/reader/reader-text';
import { TranslationToggle } from '@/components/translation-toggle';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const currentId = 'ac7c1eb0-dfe1-479c-a6f1-000000000001';
const otherId = 'ac7c1eb0-dfe1-479c-a6f1-000000000002';
const props = {
  initialAttempt: null,
  episodeId: 'episode',
  configuredModel: 'current',
  favoriteModels: [],
  initialTranslation: {
    id: currentId,
    translatedText: '본문',
    translatedPreface: null,
    translatedAfterword: null,
    modelName: 'current',
  },
  availableTranslations: [
    { id: otherId, modelName: 'other', completedAt: null },
    { id: currentId, modelName: 'current', completedAt: null },
  ],
};
function renderToggle(review?: string, warns = false) {
  return render(
    <ReaderModeProvider
      episodeId={props.episodeId}
      initialMode="ko"
      initialEditions={props.availableTranslations}
      initialTranslation={
        warns
          ? {
              ...props.initialTranslation,
              qualityWarnings: [
                { code: 'UNTRANSLATED_SEGMENTS', message: 'body 1', severity: 'warning' },
              ],
            }
          : props.initialTranslation
      }
    >
      <TranslationToggle {...props} review={review} />
      <ReaderText
        episodeId={props.episodeId}
        paragraphs={['原文']}
        preface={[]}
        afterword={[]}
        reviewMode={!!review}
      />
    </ReaderModeProvider>
  );
}
it('reports failed translation loading without losing the current translation', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  renderToggle();
  fireEvent.click(screen.getByRole('button', { name: /모델\s*current/ }));
  fireEvent.click(screen.getByRole('button', { name: 'other' }));
  expect(await screen.findByText(/번역을 불러오지 못했습니다/)).toBeVisible();
});
it('reports a rejected network request when discarding a translation via dialog', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  renderToggle();
  fireEvent.click(screen.getByRole('button', { name: /모델\s*current/ }));
  fireEvent.click(screen.getAllByRole('button', { name: '삭제' })[0]);
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '삭제' }));
  expect(await screen.findByText(/번역을 삭제하지 못했습니다/)).toBeVisible();
});

it('opens and closes warning details independently of the language control', () => {
  renderToggle(undefined, true);
  const warning = screen.getByRole('button', { name: '번역 주의 사항 보기' });
  expect(warning).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('region', { name: '품질 주의' })).toBeNull();
  fireEvent.click(warning);
  expect(warning).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('region', { name: '품질 주의' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'KO' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(warning);
  expect(screen.queryByRole('region', { name: '품질 주의' })).toBeNull();
});

it('normalizes loaded translation notes and compares against the active record in review', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        translation: {
          id: otherId,
          status: 'available',
          modelName: 'other',
          translatedText: '번역 첫 줄\r\n번역 둘째 줄',
          translatedPreface: '서문 첫 줄\r서문 둘째 줄',
          translatedAfterword: '후기 첫 줄\r\n후기 둘째 줄',
          qualityWarnings: [
            { code: 'POSSIBLE_LINE_OMISSION', message: '(lines 2)', severity: 'warning' },
          ],
        },
      }),
    })
  );
  renderToggle('workbench', true);
  fireEvent.click(screen.getByRole('button', { name: /모델\s*current/ }));
  fireEvent.click(screen.getByRole('button', { name: 'other' }));
  expect(await screen.findByText('번역 둘째 줄')).toBeVisible();
  expect(screen.getByText('서문 둘째 줄')).toBeVisible();
  expect(screen.getByText('후기 둘째 줄')).toBeVisible();
  expect(screen.getByRole('region', { name: '품질 주의' })).toHaveTextContent('줄 누락 가능성');

  fireEvent.click(screen.getByRole('button', { name: /모델\s*other/ }));
  expect(screen.getByRole('link', { name: '현재 번역본과 비교' })).toHaveAttribute(
    'href',
    `/reader/episode?primary=${otherId}&compare=${currentId}&review=workbench`
  );
  expect(screen.getByRole('link', { name: '모델 설정 열기' })).toHaveAttribute(
    'href',
    '/settings?section=translation'
  );
});

it('distinguishes same-model editions by canonical badge, origin and completion time', () => {
  render(
    <ReaderModeProvider
      episodeId={props.episodeId}
      initialMode="ko"
      initialTranslation={props.initialTranslation}
      initialEditions={[
        {
          id: currentId,
          modelName: 'provider/current',
          origin: 'reviewed-repair',
          isCanonical: true,
          completedAt: '2026-12-07T00:05:00Z',
        },
        {
          id: otherId,
          modelName: 'provider/current',
          origin: 'spelling',
          isCanonical: false,
          completedAt: '2026-12-06T07:40:00Z',
        },
      ]}
    >
      <TranslationToggle {...props} />
    </ReaderModeProvider>
  );
  fireEvent.click(screen.getByRole('button', { name: '모델 current' }));
  const current = screen.getByRole('button', { name: /current.*대표.*줄수정.*12\.07 09:05/ });
  expect(within(current).getByText('12.07 09:05')).toHaveAttribute(
    'datetime',
    '2026-12-07T00:05:00Z'
  );
  const old = screen.getByRole('button', { name: /current.*표기반영.*12\.06 16:40/ });
  expect(within(old).queryByText('대표')).toBeNull();
});

it('sends replacesTranslationId on normal-mode same-model retranslate and dispatches queue change once', async () => {
  const newId = 'ac7c1eb0-dfe1-479c-a6f1-000000000099';
  const queueEvents = vi.fn();
  window.addEventListener('translation-queue-changed', queueEvents);
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes('/request')) {
      return Response.json({ translationId: newId, status: 'queued' }, { status: 202 });
    }
    return Response.json({
      id: newId,
      status: 'queued',
      modelName: 'current',
      startedAt: null,
      completedAt: null,
      failure: null,
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  try {
    renderToggle();
    fireEvent.click(screen.getByRole('button', { name: /모델\s*current/ }));
    fireEvent.click(screen.getByRole('button', { name: /재번역\s*current/ }));
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/translations/episodes/episode/request',
        expect.objectContaining({
          body: JSON.stringify({ modelName: 'current', replacesTranslationId: currentId }),
        })
      );
      expect(queueEvents).toHaveBeenCalledTimes(1);
    });
  } finally {
    window.removeEventListener('translation-queue-changed', queueEvents);
  }
});

it.each(['residue_rejected', 'residue_failed'] as const)(
  'shows %s feedback while keeping the saved edition and removing inspection actions',
  async (failure) => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <ReaderModeProvider
        episodeId={props.episodeId}
        initialMode="ko"
        initialTranslation={props.initialTranslation}
        initialEditions={props.availableTranslations}
      >
        <TranslationToggle
          {...props}
          initialAttempt={{
            id: 'ac7c1eb0-dfe1-479c-a6f1-000000000077',
            status: 'failed',
            modelName: 'reviewer-model',
            replacesTranslationId: otherId,
            startedAt: null,
            completedAt: null,
            failure,
          }}
        />
        <ReaderText episodeId={props.episodeId} paragraphs={['原文']} preface={[]} afterword={[]} />
      </ReaderModeProvider>
    );
    expect(screen.getByText(/기존 번역은 그대로 읽을 수 있습니다/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /다시 검사|다시 시도/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /모델\s*current/ }));
    expect(screen.queryByRole('button', { name: /잔여 조각 검사/ })).toBeNull();
    expect(fetchMock.mock.calls).toHaveLength(0);
  }
);
