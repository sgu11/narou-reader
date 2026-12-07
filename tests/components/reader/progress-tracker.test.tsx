// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProgressTracker } from '@/components/progress-tracker';
import { readerTextId } from '@/components/reader/reader-paragraphs';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ProgressTracker scroll snapshots', () => {
  it.each(['unmount', 'pagehide', 'visibilitychange', 'debounce'])(
    'flushes the last scroll snapshot when handling %s',
    (exit) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-21T12:00:00Z'));
      const fetchProgress = vi.fn().mockResolvedValue({ status: 200 });
      vi.stubGlobal('fetch', fetchProgress);
      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(500);
      vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1500);

      const body = document.createElement('div');
      body.id = readerTextId('departed');
      body.innerHTML = '<div data-original-text><p data-reader-paragraph="p-12">Old</p></div>';
      document.body.append(body);
      vi.spyOn(body.querySelector('p')!, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 80, 100, 30)
      );
      const view = render(<ProgressTracker episodeId="departed" initialLanguage="ja" />);
      act(() => vi.advanceTimersByTime(100));
      fetchProgress.mockClear();

      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(400);
      window.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(200);
      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(560);
      window.dispatchEvent(new Event('scroll'));
      const capturedAt = new Date().toISOString();

      body.remove();
      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
      vi.advanceTimersByTime(100);
      switch (exit) {
        case 'unmount':
          view.unmount();
          break;
        case 'pagehide':
          window.dispatchEvent(new Event('pagehide'));
          break;
        case 'visibilitychange':
          vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
          document.dispatchEvent(new Event('visibilitychange'));
          break;
        case 'debounce':
          vi.advanceTimersByTime(1500);
          break;
      }
      expect(fetchProgress).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchProgress.mock.calls[0][1].body)).toEqual({
        episodeId: 'departed',
        language: 'ja',
        scrollAnchor: 'p-12',
        progressPercent: 56,
        clientUpdatedAt: capturedAt,
      });
      view.unmount();
      vi.advanceTimersByTime(1500);
      expect(fetchProgress).toHaveBeenCalledTimes(1);
    }
  );
});
