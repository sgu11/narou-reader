// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { ReaderModeProvider, useReaderMode } from '@/components/reader/reader-mode';
import { ReaderText } from '@/components/reader/reader-text';
import { getVisibleReaderParagraphs } from '@/components/reader/reader-paragraphs';
import { InspectLinesControl } from '@/components/reader/inspect-lines-control';
import { StickyToolbar } from '@/components/reader/sticky-toolbar';

const episodeId = 'episode';
const translation = {
  id: 'translation',
  modelName: 'model',
  translatedText: '하나\n둘\n셋',
  translatedPreface: '번역 서문',
  translatedAfterword: null,
};
const text = (
  <ReaderText
    episodeId={episodeId}
    paragraphs={['一', '二', '三']}
    preface={['原文の前書き']}
    afterword={['原文の後書き']}
  />
);

function ModeControls() {
  const { update } = useReaderMode();
  return (
    <>
      <button onClick={() => update('ko', translation)}>Korean</button>
      <button onClick={() => update('both', translation)}>Both</button>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('peeks in Korean, edits one physical line, and updates both the current body and edition history', async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({
      editionId: '00000000-0000-4000-8000-000000000032',
      origin: 'reviewed-repair',
      translatedText: '하나\r\n\r\n고친 줄',
      translatedPreface: null,
      translatedAfterword: null,
      completedAt: '2026-12-07T00:00:00.000Z',
      qualityWarnings: [],
    })
  );
  vi.stubGlobal('fetch', fetchMock);
  const initialTranslation = {
    ...translation,
    translatedText: '하나\n\n  둘',
    translatedPreface: null,
    canRepairLines: true,
    isCanonical: true,
  };
  function CurrentEdition() {
    const { mode, translation, editions } = useReaderMode();
    return (
      <output aria-label="edition">
        {[
          mode,
          translation?.id,
          ...editions.map(({ origin, isCanonical }) => `${origin} ${isCanonical}`),
        ].join('|')}
      </output>
    );
  }
  const { container } = render(
    <ReaderModeProvider
      episodeId={episodeId}
      initialMode="ko"
      initialTranslation={initialTranslation}
      initialEditions={[
        {
          id: translation.id,
          modelName: translation.modelName,
          origin: 'initial',
          isCanonical: true,
          completedAt: null,
        },
      ]}
    >
      <StickyToolbar>
        <InspectLinesControl />
      </StickyToolbar>
      <main className="reader-area">
        <ReaderText
          episodeId={episodeId}
          paragraphs={['一', '', '二']}
          preface={[]}
          afterword={[]}
        />
      </main>
      <CurrentEdition />
    </ReaderModeProvider>
  );
  expect(screen.queryByRole('button', { name: '원문 · 3줄' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '원문·수정' }));
  const trigger = screen.getByRole('button', { name: '원문 · 3줄' });
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const panel = container.querySelector<HTMLElement>('[data-reader-inline-panel]')!;
  expect(within(panel).getByText('二')).toBeVisible();
  expect(screen.getByRole('navigation')).not.toHaveAttribute('inert');
  fireEvent.click(within(panel).getByRole('button', { name: '수정' }));
  const editor = screen.getByRole('textbox', { name: '한국어 번역 줄' });
  expect(editor).toHaveValue('  둘');
  expect(editor).toHaveFocus();
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  fireEvent.change(editor, { target: { value: '고친 줄' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByText('저장됨')).toBeVisible();
  expect(screen.getByText('고친 줄', { exact: false })).toBeVisible();
  expect(screen.getByLabelText('edition')).toHaveTextContent(
    'ko|00000000-0000-4000-8000-000000000032|reviewed-repair true|initial false'
  );
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/translations/episodes/episode/line-repair',
    expect.objectContaining({
      body: JSON.stringify({
        editionId: translation.id,
        section: 'body',
        line: 3,
        before: '  둘',
        after: '고친 줄',
      }),
    })
  );
});

it('starts bilingual editing directly below the source, reports conflict and allows cancellation', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ error: 'stale_line' }, { status: 409 }))
  );
  const { container } = render(
    <ReaderModeProvider
      episodeId={episodeId}
      initialTranslation={{ ...translation, canRepairLines: true }}
      initialMode="both"
    >
      {text}
    </ReaderModeProvider>
  );
  fireEvent.click(screen.getByRole('button', { name: '수정 · 서문 1줄' }));
  const note = container.querySelector<HTMLElement>(
    '[data-bilingual-text] [data-section=preface]'
  )!;
  const editor = within(note).getByRole('textbox');
  expect(note.querySelector('.para-ja')?.nextElementSibling).toContainElement(editor);
  fireEvent.change(editor, { target: { value: '바뀐 서문' } });
  fireEvent.click(within(note).getByRole('button', { name: '저장' }));
  expect(await within(note).findByRole('alert')).toHaveTextContent('최신 번역본');
  expect(editor).toHaveValue('바뀐 서문');
  fireEvent.click(within(note).getByRole('button', { name: '취소' }));
  expect(within(note).queryByRole('textbox')).toBeNull();
  expect(within(note).getByText('번역 서문')).toBeVisible();
});

it('jumps to the supplied physical warning line after blank lines, then clears the temporary highlight', () => {
  vi.useFakeTimers();
  const scroll = vi.fn();
  const { container } = render(
    <ReaderModeProvider
      episodeId={episodeId}
      initialTranslation={{
        ...translation,
        translatedText: '하나\n\n둘',
        qualityWarnings: [
          { code: 'SEVERE_LINE_OMISSION', message: 'Found issues (lines 1, 3)', severity: 'error' },
          { code: 'UNTRANSLATED_SEGMENTS', message: 'preface 1, body 3', severity: 'warning' },
        ],
      }}
      initialMode="both"
    >
      <ReaderText
        episodeId={episodeId}
        paragraphs={['一', '', '二']}
        preface={['前書き']}
        afterword={[]}
        reviewMode
      />
    </ReaderModeProvider>
  );
  const banner = screen.getByRole('region', { name: '품질 주의' });
  expect(banner).toHaveTextContent('심각한 줄 누락');
  expect(banner).toHaveTextContent('오류');
  const line = container.querySelector<HTMLElement>(
    '[data-bilingual-text] [data-reader-line="body:3"]'
  )!;
  line.scrollIntoView = scroll;
  expect(line).toHaveAttribute('data-warning-line', '3');
  fireEvent.click(within(banner).getAllByRole('button', { name: '3줄' })[0]);
  expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  expect(line).toHaveAttribute('data-warning-highlight', 'true');
  act(() => vi.advanceTimersByTime(2200));
  expect(line).not.toHaveAttribute('data-warning-highlight');
  expect(line).toHaveAttribute('data-warning-line', '3');
});

it('server-renders the Korean body and notes with the original hidden', () => {
  const html = renderToString(
    <ReaderModeProvider episodeId={episodeId} initialTranslation={translation} initialMode="ko">
      {text}
    </ReaderModeProvider>
  );
  const dom = document.createElement('div');
  dom.innerHTML = html;
  expect(dom.querySelector('[data-original-text]')).toHaveClass('hidden');
  expect(dom.querySelector('[data-reader-text]')).not.toHaveClass('hidden');
  expect(dom.querySelector('[data-reader-text] [data-reader-paragraph="p-1"]')).toHaveTextContent(
    '둘'
  );
  expect(dom.querySelector('[data-reader-text] [data-section="preface"]')).toHaveTextContent(
    '번역 서문'
  );
});

it('renders bilingual notes around the body and keeps one-sided notes', () => {
  const { container } = render(
    <ReaderModeProvider episodeId={episodeId} initialTranslation={translation} initialMode="both">
      {text}
    </ReaderModeProvider>
  );
  const body = container.querySelector('[data-bilingual-text]')!;
  expect(body).not.toHaveClass('hidden');
  expect(body.querySelector('[data-section="preface"] p[lang=ja]')).toHaveTextContent(
    '原文の前書き'
  );
  expect(body.querySelector('[data-section="preface"] p[lang=ko]')).toHaveTextContent('번역 서문');
  expect(body.querySelector('[data-section="afterword"] p[lang=ja]')).toHaveTextContent(
    '原文の後書き'
  );
  expect(body.querySelectorAll('hr')).toHaveLength(2);
  expect(body.firstElementChild?.nextElementSibling?.tagName).toBe('HR');
  expect(body.lastElementChild?.previousElementSibling?.tagName).toBe('HR');
});

it('swaps DOM, restores the paragraph offset, then notifies progress, including KO to both', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const index = Number(this.dataset.readerParagraph?.slice(2));
    const offset = this.closest('[data-bilingual-text]')
      ? 140
      : this.closest('[data-reader-text]')
        ? 90
        : 40;
    return new DOMRect(0, index === 0 ? -80 : offset, 100, 30);
  });
  const order: string[] = [];
  const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {
    order.push(`scroll:${getVisibleReaderParagraphs(episodeId)[1].textContent}`);
  });
  const listener = (event: Event) => {
    order.push(`event:${(event as CustomEvent).detail.language}`);
  };
  window.addEventListener('reader-language-change', listener);
  try {
    render(
      <ReaderModeProvider episodeId={episodeId} initialTranslation={translation} initialMode="ja">
        <ModeControls />
        {text}
      </ReaderModeProvider>
    );
    expect(order).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Korean' }));
    fireEvent.click(screen.getByRole('button', { name: 'Both' }));
    expect(order).toEqual(['scroll:둘', 'event:ko', 'scroll:二둘', 'event:ko']);
    expect(scroll.mock.calls.map(([options]) => options)).toEqual([
      { top: 50, behavior: 'instant' },
      { top: 50, behavior: 'instant' },
    ]);
  } finally {
    window.removeEventListener('reader-language-change', listener);
  }
});

it('collapses consecutive blank lines into a single reader-break while preserving paragraph anchors', () => {
  const { container } = render(
    <ReaderModeProvider
      episodeId={episodeId}
      initialTranslation={{
        ...translation,
        translatedPreface: null,
        translatedText: '\n첫 문단\n\n\n둘째 문단\n\n',
      }}
      initialMode="ko"
    >
      <ReaderText
        episodeId={episodeId}
        paragraphs={['A', '', '', 'B']}
        preface={[]}
        afterword={[]}
      />
    </ReaderModeProvider>
  );

  const koBody = container.querySelector('[data-reader-text]')!;
  expect(koBody.querySelectorAll('.reader-break')).toHaveLength(1);
  expect(koBody.querySelectorAll('p')).toHaveLength(2);
  expect(koBody.querySelector('[data-reader-paragraph="p-1"]')).toHaveTextContent('첫 문단');
  expect(koBody.querySelector('[data-reader-paragraph="p-4"]')).toHaveTextContent('둘째 문단');
});
