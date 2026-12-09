import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/v2/events/stream/route';
import { subscribeToNovelEvents } from '@/modules/v2/application/subscribe-novel-events';

vi.mock('@/modules/v2/application/subscribe-novel-events', () => ({
  subscribeToNovelEvents: vi.fn(),
}));

const url = 'http://localhost/api/v2/events/stream';
const id = 'a8314c83-6b8c-48e7-bd64-26c1bb095ff2';
const decoder = new TextDecoder();

describe('v2 unified event stream', () => {
  beforeEach(() => {
    vi.mocked(subscribeToNovelEvents).mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T01:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('provides ready and 15-second heartbeats when Redis is unconfigured', async () => {
    const res = GET(new Request(url));
    const reader = res.body!.getReader();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(decoder.decode((await reader.read()).value)).toBe(
      'event: ready\ndata: {"novelId":null}\n\n'
    );
    expect(subscribeToNovelEvents).toHaveBeenCalledWith(null, expect.any(Function));

    vi.advanceTimersByTime(15_000);
    expect(decoder.decode((await reader.read()).value)).toBe(
      'event: heartbeat\ndata: {"at":"2026-12-07T01:00:15.000Z"}\n\n'
    );

    await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forwards valid scoped events and releases the subscription on request abort', async () => {
    const disconnect = vi.fn();
    vi.mocked(subscribeToNovelEvents).mockReturnValue(disconnect);
    const abort = new AbortController();
    const response = GET(
      new Request(`${url}?novelId=${id.toUpperCase()}`, { signal: abort.signal })
    );
    const reader = response.body!.getReader();
    expect(decoder.decode((await reader.read()).value)).toContain(id);

    const [[novelId, onMessage]] = vi.mocked(subscribeToNovelEvents).mock.calls;
    expect(novelId).toBe(id);
    onMessage('{malformed');
    onMessage(JSON.stringify({ type: 'bad\nevent' }));
    const event = { type: 'novel.episodes.changed', novelId };
    onMessage(JSON.stringify(event));
    expect(decoder.decode((await reader.read()).value)).toBe(
      `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
    );

    abort.abort();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects malformed novel IDs before subscribing', () => {
    expect(GET(new Request(`${url}?novelId=bad`)).status).toBe(400);
    expect(subscribeToNovelEvents).not.toHaveBeenCalled();
  });
});
