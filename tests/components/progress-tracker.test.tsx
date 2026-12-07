// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProgressTracker } from '@/components/progress-tracker';
import { readerTextId } from '@/components/reader/reader-paragraphs';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  document.body.innerHTML = `<div id="${readerTextId('one')}">
    <div data-original-text class="hidden"><p data-reader-paragraph="p-1"></p></div>
    <div data-reader-text><p data-reader-paragraph="p-1"></p></div>
  </div>`;
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('restores the visible language and initializes each episode after navigation', async () => {
  const hidden = document.querySelector('.hidden p')!;
  const visible = document.querySelector('[data-reader-text] p')!;
  hidden.scrollIntoView = vi.fn();
  visible.scrollIntoView = vi.fn();
  const { rerender } = render(
    <ProgressTracker episodeId="one" initialLanguage="ko" initialScrollAnchor="p-1" />
  );
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(hidden.scrollIntoView).not.toHaveBeenCalled();
  expect(visible.scrollIntoView).toHaveBeenCalledOnce();
  document.getElementById(readerTextId('one'))!.id = readerTextId('two');
  hidden.parentElement!.classList.remove('hidden');
  visible.parentElement!.classList.add('hidden');
  rerender(<ProgressTracker episodeId="two" initialLanguage="ja" />);
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(JSON.parse(vi.mocked(fetch).mock.calls.at(-1)![1]!.body as string)).toMatchObject({
    episodeId: 'two',
    language: 'ja',
  });
});

it('cancels restoration retries when leaving the reader', async () => {
  const { unmount } = render(
    <ProgressTracker episodeId="one" initialLanguage="ko" initialScrollAnchor={'missing"['} />
  );
  await act(() => vi.advanceTimersByTimeAsync(50));
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(fetch).not.toHaveBeenCalled();
});

it('flushes pending scroll progress when the page is hidden', async () => {
  render(<ProgressTracker episodeId="one" initialLanguage="ko" />);
  await act(() => vi.advanceTimersByTimeAsync(100));
  vi.mocked(fetch).mockClear();
  window.dispatchEvent(new Event('scroll'));
  window.dispatchEvent(new Event('pagehide'));
  expect(fetch).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ keepalive: true });
  const payload = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(payload.clientUpdatedAt).toBeDefined();
});

it('saves anchors from the bilingual reader', async () => {
  document.querySelector('[data-reader-text]')!.classList.add('hidden');
  const bilingual = document.createElement('div');
  bilingual.setAttribute('data-bilingual-text', '');
  bilingual.innerHTML = '<div data-reader-paragraph="p-8">pair</div>';
  document.getElementById(readerTextId('one'))!.appendChild(bilingual);
  render(<ProgressTracker episodeId="one" initialLanguage="ko" />);
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toMatchObject({
    scrollAnchor: 'p-8',
  });
});

it('restores the local paragraph offset without replacing it with an older download position', async () => {
  const key = 'shosetu:reader-session:guest:one';
  const saved = {
    scrollAnchor: 'p-1',
    offset: -42,
    progressPercent: 60,
    updatedAt: Date.now() - 1000,
    mode: 'both',
    translationId: 'selected',
  };
  const cache = new Map([[key, JSON.stringify(saved)]]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => cache.get(k) ?? null,
    setItem: (k: string, v: string) => cache.set(k, v),
  });
  document.documentElement.dataset.offlineReader = 'true';
  const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  try {
    render(
      <ProgressTracker
        episodeId="one"
        initialTranslationId="selected"
        initialLanguage="ja"
        initialScrollAnchor="p-old"
      />
    );
    await act(() => vi.advanceTimersByTimeAsync(1800));
    expect(scrollBy).toHaveBeenCalledWith({ top: 42, behavior: 'instant' });
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual({
      ...saved,
      lastOpenedAt: expect.any(Number),
    });
  } finally {
    scrollBy.mockRestore();
    delete document.documentElement.dataset.offlineReader;
  }
});

it('persists needsSync synchronously on offline scroll and flushes on navigation click', async () => {
  const key = 'shosetu:reader-session:guest:one';
  const cache = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return cache.size;
    },
    key: (index: number) => [...cache.keys()][index] ?? null,
    getItem: (k: string) => cache.get(k) ?? null,
    setItem: (k: string, v: string) => cache.set(k, v),
    removeItem: (k: string) => cache.delete(k),
  });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

  const link = document.createElement('a');
  link.href = '/offline/reader/two';
  link.textContent = 'Next';
  document.body.appendChild(link);

  render(<ProgressTracker episodeId="one" initialLanguage="ko" />);
  await act(() => vi.advanceTimersByTimeAsync(120));

  window.dispatchEvent(new Event('scroll'));
  link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

  const stored = JSON.parse(cache.get(key)!);
  expect(stored.needsSync).toBe(true);
  expect(stored.scrollAnchor).toBe('p-1');
  expect(fetch).not.toHaveBeenCalled();
});

it('does not acknowledge sync when PUT /api/progress returns captive-portal 200 HTML', async () => {
  const ackKey = 'shosetu:reader-synced:guest:one';
  const cache = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return cache.size;
    },
    key: (index: number) => [...cache.keys()][index] ?? null,
    getItem: (k: string) => cache.get(k) ?? null,
    setItem: (k: string, v: string) => cache.set(k, v),
    removeItem: (k: string) => cache.delete(k),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response('<html>Portal Login</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    )
  );

  render(<ProgressTracker episodeId="one" initialLanguage="ko" />);
  await act(() => vi.advanceTimersByTimeAsync(120));

  expect(fetch).toHaveBeenCalledOnce();
  expect(cache.has(ackKey)).toBe(false);
});
