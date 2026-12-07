import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const PROFILE_A = '11111111-1111-4111-8111-111111111111';
const PROFILE_B = '22222222-2222-4222-8222-222222222222';

type WorkerMessageEvent = {
  data?: unknown;
  source?: { id?: string };
  ports?: Array<{ postMessage: (message: unknown) => void }>;
  waitUntil: (promise: Promise<unknown>) => void;
};

type WorkerFetchEvent = {
  request: Request;
  clientId: string;
  resultingClientId?: string;
  respondWith: (response: Response | Promise<Response>) => void;
};

type Listener = (event: WorkerMessageEvent | WorkerFetchEvent) => void;

function createWorkerHarness() {
  const listeners = new Map<string, Listener>();
  const cacheOpen = vi.fn();
  const fetchMock = vi.fn();
  const worker = {
    SHOSETU_OFFLINE_BUILD: 'fixture-build',
    navigator: { onLine: true },
    location: { origin: 'https://reader.test' },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  };
  const context = {
    self: worker,
    importScripts: vi.fn(),
    caches: {
      open: cacheOpen,
      keys: vi.fn().mockResolvedValue([]),
      delete: vi.fn(),
    },
    AbortController,
    crypto: globalThis.crypto,
    Error,
    setTimeout,
    clearTimeout,
    Map,
    Promise,
    Request,
    Headers,
    Response,
    Set,
    URL,
    fetch: fetchMock,
  };
  const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
  vm.runInNewContext(source, context, { filename: 'public/sw.js' });

  async function dispatch(
    data: unknown,
    clientId: string,
    port?: { postMessage: (message: unknown) => void }
  ) {
    const waits: Promise<unknown>[] = [];
    const listener = listeners.get('message');
    if (!listener) throw new Error('service worker message listener not registered');
    listener({
      data,
      source: { id: clientId },
      ports: port ? [port] : [],
      waitUntil: (promise) => waits.push(Promise.resolve(promise)),
    });
    await Promise.all(waits);
  }

  async function dispatchActivate() {
    const waits: Promise<unknown>[] = [];
    const listener = listeners.get('activate');
    if (!listener) throw new Error('service worker activate listener not registered');
    listener({
      waitUntil: (promise: Promise<unknown>) => waits.push(Promise.resolve(promise)),
    } as unknown as WorkerMessageEvent);
    await Promise.all(waits);
  }

  async function dispatchFetch(
    request: Request,
    clientId: string,
    resultingClientId?: string
  ): Promise<Response> {
    let responsePromise: Promise<Response> | null = null;
    const listener = listeners.get('fetch');
    if (!listener) throw new Error('service worker fetch listener not registered');
    listener({
      request,
      clientId,
      resultingClientId,
      respondWith: (response) => {
        responsePromise = Promise.resolve(response);
      },
    });
    if (!responsePromise) throw new Error('service worker did not respond to fetch event');
    return responsePromise;
  }

  return {
    cacheOpen,
    caches: context.caches,
    worker,
    dispatch,
    dispatchActivate,
    dispatchFetch,
    fetchMock,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('service worker profile trust boundary', () => {
  it("does not remove or query a message partition that differs from the sender's active profile", async () => {
    const { cacheOpen, dispatch } = createWorkerHarness();
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');

    const removeReplies: unknown[] = [];
    await dispatch(
      {
        type: 'REMOVE_EPISODES',
        profileKey: PROFILE_B,
        episodes: [{ apiUrl: '/api/reader/episodes/episode-b', readerUrl: '/reader/episode-b' }],
      },
      'client-a',
      { postMessage: (reply) => removeReplies.push(reply) }
    );

    const hasReplies: unknown[] = [];
    await dispatch(
      {
        type: 'HAS_DOWNLOAD',
        profileKey: PROFILE_B,
        apiUrl: '/api/reader/episodes/episode-b',
        readerUrl: '/reader/episode-b',
      },
      'client-a',
      { postMessage: (reply) => hasReplies.push(reply) }
    );

    const reconcileReplies: unknown[] = [];
    await dispatch(
      {
        type: 'RECONCILE_DOWNLOADS',
        profileKey: PROFILE_B,
        episodeIds: ['episode-b'],
      },
      'client-a',
      { postMessage: (reply) => reconcileReplies.push(reply) }
    );
    expect(reconcileReplies).toEqual([{ success: false }]);

    const nonMetaCalls = cacheOpen.mock.calls.filter(([name]) => name !== 'shosetu-offline-meta');
    expect(nonMetaCalls).toHaveLength(0);
    expect(removeReplies).toEqual([
      {
        success: false,
        error: 'Offline profile is not active for this client',
        removedCount: 0,
      },
    ]);
    expect(hasReplies).toEqual([{ exists: false }]);
  });

  it('returns a live response without refreshing profile A cache when the client switches during fetch', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    const metaCache = { match: vi.fn(), put: vi.fn(), delete: vi.fn() };
    const cache = {
      match: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    };
    cacheOpen.mockImplementation(async (name: string) =>
      name === 'shosetu-offline-meta' ? metaCache : cache
    );
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const slowNetwork = deferred<Response>();
    fetchMock.mockReturnValue(slowNetwork.promise);

    const responsePromise = dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/episode-a'),
      'client-a'
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await dispatch({ type: 'CLEAR_OFFLINE_PROFILE' }, 'client-a');
    slowNetwork.resolve(new Response('live profile B response', { status: 200 }));

    const response = await responsePromise;
    expect(await response.text()).toBe('live profile B response');
    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('does not use profile A fallback after a switch overlaps a failed network request', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    const metaCache = { match: vi.fn(), put: vi.fn(), delete: vi.fn() };
    const cache = {
      match: vi.fn().mockResolvedValue(new Response('A cached response', { status: 200 })),
      put: vi.fn(),
      delete: vi.fn(),
    };
    cacheOpen.mockImplementation(async (name: string) =>
      name === 'shosetu-offline-meta' ? metaCache : cache
    );
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const slowNetwork = deferred<Response>();
    fetchMock.mockReturnValue(slowNetwork.promise);

    const responsePromise = dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/episode-a'),
      'client-a'
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await dispatch({ type: 'CLEAR_OFFLINE_PROFILE' }, 'client-a');
    slowNetwork.reject(new Error('offline'));

    const response = await responsePromise;
    expect(response.type).toBe('error');
    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('keeps the saved snapshot intact when new live content is available', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    const metaCache = { match: vi.fn(), put: vi.fn(), delete: vi.fn() };
    const downloadCache = { match: vi.fn(), put: vi.fn() };
    cacheOpen.mockImplementation(async (name: string) =>
      name === 'shosetu-offline-meta' ? metaCache : downloadCache
    );
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    fetchMock.mockResolvedValue(new Response('new live translation'));
    const response = await dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/ep-1'),
      'client-a'
    );
    expect(await response.text()).toBe('new live translation');
    expect(downloadCache.put).not.toHaveBeenCalled();
  });
});

describe('explicit offline static assets', () => {
  const origin = 'https://reader.test';
  const message = {
    type: 'DOWNLOAD_EPISODE',
    profileKey: PROFILE_A,
    coordinated: true,
    episodeId: 'chapter',
    apiUrl: '/api/reader/episodes/chapter',
    readerUrl: '/reader/chapter',
  };

  const readable = { episode: { id: 'chapter', sourceTextJa: '原文' } };
  const readerIdentity = 'data-reader-episode-id="chapter" data-reader-translation-id=""';

  it('warms same-origin build assets and caches fonts in persistent reader-fonts-v1', async () => {
    const { cacheOpen, dispatch, fetchMock } = createWorkerHarness();
    const shared = {
      match: vi.fn(async (request: Request) =>
        request.url.endsWith('reader.css')
          ? new Response('@font-face{src:url("/fonts/maruburi/body.woff2")}')
          : undefined
      ),
      put: vi.fn(),
      addAll: vi.fn(),
    };
    const fontCache = {
      match: vi.fn(async () => undefined),
      put: vi.fn(),
    };
    const partition = { put: vi.fn(), delete: vi.fn() };
    cacheOpen.mockImplementation(async (name: string) => {
      if (name === 'reader-fonts-v1') return fontCache;
      return name.startsWith('static-v') ? shared : partition;
    });
    const html = `
      <!DOCTYPE html><html data-offline-profile="${PROFILE_A}">
      <div ${readerIdentity}></div>
      <link href="/_next/static/reader.css" rel="stylesheet" />
      <script src="${origin}/_next/static/reader.js?rev=1&amp;mode=reader"></script>
      <link rel="preload" href="/_next/static/reader.js?rev=1&mode=reader">
      <link href='/fonts/explicit.woff2'>
      <link href="https://external.test/fonts/external.woff2">
      <script src="/api/not-static.js"></script>
      <!-- <link href="/fonts/comment.woff2"> -->
      <script>const ignored = '<link href="/fonts/not-html.woff2">'</script>
    `;
    fetchMock.mockImplementation(
      async (request: Request) =>
        new Response(
          request.url.endsWith(message.readerUrl)
            ? html
            : request.url.endsWith(message.apiUrl)
              ? JSON.stringify(readable)
              : 'response',
          {
            headers: { 'X-Shosetu-Offline-Profile': PROFILE_A },
          }
        )
    );
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const postMessage = vi.fn();
    await dispatch(message, 'client-a', { postMessage });

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(fetchMock.mock.calls.map(([request]) => request.url)).toEqual([
      origin + message.apiUrl,
      origin + message.readerUrl,
      origin + '/fonts/explicit.woff2',
      origin + '/fonts/maruburi/body.woff2',
    ]);
    expect(
      fetchMock.mock.calls.slice(2).every(([, options]) => options.signal instanceof AbortSignal)
    ).toBe(true);
    expect(fontCache.put.mock.calls.map(([request]) => request.url)).toEqual(
      fetchMock.mock.calls.slice(2).map(([request]) => request.url)
    );
    expect(shared.put).not.toHaveBeenCalled();
  });

  it('rejects a download when the reader page and API belong to different profiles', async () => {
    const { cacheOpen, dispatch, fetchMock } = createWorkerHarness();
    cacheOpen.mockResolvedValue({ put: vi.fn() });
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify(readable), {
          headers: { 'X-Shosetu-Offline-Profile': PROFILE_A },
        })
      )
      .mockResolvedValueOnce(new Response(`<html data-offline-profile="${PROFILE_B}"></html>`));
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    cacheOpen.mockClear();

    const postMessage = vi.fn();
    await dispatch(message, 'client-a', { postMessage });

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    expect(cacheOpen).not.toHaveBeenCalled();
  });

  it('does not replace the downloaded page or report success after a static asset failure', async () => {
    const { cacheOpen, dispatch, fetchMock } = createWorkerHarness();
    cacheOpen.mockResolvedValue({ match: vi.fn(), put: vi.fn() });
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify(readable), {
          headers: { 'X-Shosetu-Offline-Profile': PROFILE_A },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          `<html data-offline-profile="${PROFILE_A}"><div ${readerIdentity}></div><link rel="stylesheet" href="/_next/static/missing.css"></html>`
        )
      )
      .mockResolvedValueOnce(new Response('', { status: 503 }));
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const postMessage = vi.fn();
    await dispatch(message, 'client-a', { postMessage });

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: 'Static asset fetch failed (503): /_next/static/missing.css',
      })
    );
    expect(
      cacheOpen.mock.calls.map(([name]) => name).filter((name) => name !== 'shosetu-offline-meta')
    ).toEqual([expect.stringMatching(/^static-v/)]);
  });
  it('keeps the previous readable edition through a failed or abandoned replacement', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    const stores = new Map<string, Map<string, Response>>();
    cacheOpen.mockImplementation(async (name: string) => {
      const entries = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, entries);
      return {
        match: async (key: Request) => entries.get(key.url)?.clone(),
        put: async (key: Request, value: Response) => entries.set(key.url, value.clone()),
        delete: async (key: Request) => entries.delete(key.url),
        addAll: async (requests: Request[]) =>
          requests.forEach((r) => entries.set(r.url, new Response('asset'))),
        keys: async () => [...entries.keys()].map((url) => new Request(url)),
      };
    });
    let edition = '33333333-3333-4333-8333-333333333333';
    const first = edition;
    let body = '本文';
    fetchMock.mockImplementation(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === message.apiUrl)
        return new Response(
          JSON.stringify({
            episode: { id: 'chapter', sourceTextJa: body },
            translation: {
              id: edition,
              modelName: 'fixture',
              status: 'available',
              translatedText: '본문',
            },
          }),
          { headers: { 'X-Shosetu-Offline-Profile': PROFILE_A } }
        );
      expect(url.searchParams.get('primary')).toBe(edition);
      return new Response(
        `<html data-offline-profile="${PROFILE_A}"><head></head><body><div data-reader-episode-id="chapter" data-reader-translation-id="${edition}"></div></body></html>`
      );
    });
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const save = async (primary: string) => {
      const postMessage = vi.fn();
      await dispatch(
        { ...message, type: 'DOWNLOAD_READER_SNAPSHOT', primaryTranslationId: primary },
        'client-a',
        { postMessage }
      );
      return postMessage.mock.calls[0][0];
    };
    const read = async () => {
      const request = new Request(origin + '/offline/reader/chapter');
      Object.defineProperty(request, 'mode', { value: 'navigate' });
      return (await dispatchFetch(request, 'client-a')).text();
    };
    expect(await save(first)).toMatchObject({ success: true, translationId: first });
    body = '';
    expect(await save(first)).toMatchObject({
      success: false,
      error: 'Episode text is not available',
    });
    body = '本文';
    edition = '44444444-4444-4444-8444-444444444444';
    expect(await save(first)).toMatchObject({
      success: false,
      error: 'The selected translation is no longer available',
    });
    const replaced = await save(edition);
    expect(replaced.success).toBe(true);
    expect(await read()).toContain(first);
    await dispatch(
      {
        type: 'RECONCILE_DOWNLOADS',
        profileKey: PROFILE_A,
        episodeIds: ['chapter'],
        replacementTokens: {},
      },
      'client-a',
      { postMessage: vi.fn() }
    );
    expect(await read()).toContain(first);
    const confirmed = await save(edition);
    await dispatch(
      {
        type: 'SETTLE_REPLACEMENT',
        episodeId: 'chapter',
        profileKey: PROFILE_A,
        token: confirmed.replacementToken,
        committed: true,
      },
      'client-a',
      { postMessage: vi.fn() }
    );
    expect(await read()).toContain(edition);
    expect(await read()).not.toContain(first);
  });

  it('opens legacy offline text with only the current adapter and an escaped saved payload', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    const legacy = `<html data-offline-profile="${PROFILE_A}"><head><link rel="preload" as="script" href="/old.js"><script src="/old.js"></script><link href="/_next/static/old.css"></head><body>Saved text<script>oldTracker()</script></body></html>`;
    const text = '</script><em>本</em>';
    cacheOpen.mockImplementation(async (name: string) => ({
      match: async () => {
        if (name === 'reader-page-download:' + PROFILE_A) return new Response(legacy);
        if (name === 'reader-api-download:' + PROFILE_A)
          return Response.json({ episode: { id: 'chapter', sourceTextJa: text } });
      },
      put: vi.fn(),
    }));
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const req = new Request(origin + '/offline/reader/chapter');
    Object.defineProperty(req, 'mode', { value: 'navigate' });
    const html = await (await dispatchFetch(req, 'client-a')).text();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(html).toContain('/_next/static/old.css');
    expect(html).toContain('/offline-reader.js');
    expect(html).toContain('data-offline-reader="true"');
    expect(html).not.toContain('oldTracker()');
    expect(html).not.toContain('/old.js');
    expect(html).not.toContain(text);
    expect(
      JSON.parse(/id="offline-payload">([^]*?)<\/script>/.exec(html)![1]).episode.sourceTextJa
    ).toBe(text);
  });
});

describe('household offline resilience and SW lifecycle', () => {
  it('serves cached episode on cold-start navigation after SW restart using persisted household profile', async () => {
    const { cacheOpen, dispatchFetch, fetchMock } = createWorkerHarness();
    const metaCache = {
      match: vi.fn().mockResolvedValue(new Response(PROFILE_A)),
      put: vi.fn(),
    };
    const intentsCache = {
      match: vi.fn().mockResolvedValue(undefined),
    };
    const pageCache = {
      match: vi
        .fn()
        .mockResolvedValue(
          new Response(
            '<html><div data-reader-episode-id="chapter-1">cached chapter</div></html>',
            { status: 200 }
          )
        ),
      put: vi.fn(),
    };
    cacheOpen.mockImplementation(async (name: string) => {
      if (name === 'shosetu-offline-meta') return metaCache;
      if (name === `reader-download-intents:${PROFILE_A}`) return intentsCache;
      if (name === `reader-page-download:${PROFILE_A}`) return pageCache;
      if (name === `reader-api-download:${PROFILE_A}`)
        return {
          match: vi.fn(async () =>
            Response.json({ episode: { id: 'chapter-1', sourceTextJa: '本文' } })
          ),
        };
      return { match: vi.fn(), put: vi.fn(), keys: vi.fn().mockResolvedValue([]) };
    });
    fetchMock.mockRejectedValue(new Error('offline'));

    const navReq = new Request('https://reader.test/reader/chapter-1');
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    const response = await dispatchFetch(navReq, '');

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('cached chapter');
    expect(response.headers.get('X-Shosetu-Offline-Reader')).toBe('1');
  });

  it('opens the saved shelf after a stalled launch, and passes live authentication responses through', async () => {
    vi.useFakeTimers();
    try {
      const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
      cacheOpen.mockImplementation(async (name: string) => ({
        match: async () =>
          name.startsWith('static-v')
            ? new Response('<html data-offline-profile="" data-offline-path=""></html>')
            : undefined,
        put: vi.fn(),
      }));
      await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
      const req = new Request('https://reader.test/library');
      Object.defineProperty(req, 'mode', { value: 'navigate' });
      fetchMock.mockImplementationOnce(
        (_req, { signal }) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted')))
          )
      );
      const stalled = dispatchFetch(req, 'client-a', 'shelf');
      await vi.advanceTimersByTimeAsync(2500);
      expect(await (await stalled).text()).toContain(
        `data-offline-profile="${PROFILE_A}" data-offline-path="/offline"`
      );
      fetchMock.mockResolvedValueOnce(new Response('auth', { status: 403 }));
      expect((await dispatchFetch(req, 'client-a')).status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the network for a known disconnected launch', async () => {
    const { worker, cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    worker.navigator.onLine = false;
    cacheOpen.mockImplementation(async (name: string) => ({
      match: async () =>
        name.startsWith('static-v')
          ? new Response('<html data-offline-profile="" data-offline-path=""></html>')
          : undefined,
      put: vi.fn(),
    }));
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const req = new Request('https://reader.test/novels/book');
    Object.defineProperty(req, 'mode', { value: 'navigate' });
    const response = await dispatchFetch(req, 'client-a');
    expect(await response.text()).toContain('data-offline-path="/offline/novels/book"');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves intent, profile, and prior reader asset caches during activate', async () => {
    const { caches, dispatchActivate } = createWorkerHarness();
    caches.keys.mockResolvedValue([
      'static-v20260730-1',
      'static-v20261128-1',
      'obsolete-passive-shell',
      'shosetu-offline-meta',
      `reader-download-intents:${PROFILE_A}`,
      `reader-page-download:${PROFILE_A}`,
    ]);
    caches.delete.mockResolvedValue(true);

    await dispatchActivate();

    expect(caches.delete).toHaveBeenCalledWith('obsolete-passive-shell');
    expect(caches.delete).not.toHaveBeenCalledWith('static-v20260730-1');
    expect(caches.delete).not.toHaveBeenCalledWith('shosetu-offline-meta');
    expect(caches.delete).not.toHaveBeenCalledWith(`reader-download-intents:${PROFILE_A}`);
    expect(caches.delete).not.toHaveBeenCalledWith(`reader-page-download:${PROFILE_A}`);
  });

  it('serves a prior build asset offline when the current cache has no copy', async () => {
    const { caches, cacheOpen, dispatchFetch, fetchMock } = createWorkerHarness();
    caches.keys.mockResolvedValue(['static-v20260730-1', 'static-v20261128-1']);
    cacheOpen.mockImplementation(async (name: string) => ({
      match: vi
        .fn()
        .mockResolvedValue(
          name === 'static-v20260730-1' ? new Response('prior build CSS') : undefined
        ),
    }));
    fetchMock.mockRejectedValue(new Error('offline'));

    const response = await dispatchFetch(
      new Request('https://reader.test/_next/static/chunks/previous.css'),
      'client-a'
    );
    expect(await response.text()).toBe('prior build CSS');
  });

  it('does not use the device fallback for an unknown existing client with an API request', async () => {
    const { cacheOpen, dispatchFetch, fetchMock } = createWorkerHarness();
    const metaMatch = vi.fn(async (key: Request) =>
      key.url.endsWith('/active-profile') ? new Response(PROFILE_A) : undefined
    );
    cacheOpen.mockResolvedValue({ match: metaMatch });
    fetchMock.mockRejectedValue(new Error('offline'));

    const response = await dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/chapter-1'),
      'client-without-its-mapping'
    );
    expect(response.type).toBe('error');
    expect(metaMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://reader.test/__offline_meta/clients/client-without-its-mapping',
      })
    );
  });

  it('recovers the existing client partition after a restart without using the last-used profile', async () => {
    const { cacheOpen, dispatchFetch, fetchMock } = createWorkerHarness();
    const metaMatch = vi.fn(
      async (key: Request) => new Response(key.url.endsWith('/client-a') ? PROFILE_A : PROFILE_B)
    );
    cacheOpen.mockImplementation(async (name: string) => ({
      match:
        name === 'shosetu-offline-meta'
          ? metaMatch
          : vi
              .fn()
              .mockResolvedValue(
                name === `reader-api-download:${PROFILE_A}` ? new Response('profile A') : undefined
              ),
    }));
    fetchMock.mockRejectedValue(new Error('offline'));

    const response = await dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/chapter-1'),
      'client-a'
    );
    expect(await response.text()).toBe('profile A');
    expect(cacheOpen).not.toHaveBeenCalledWith(`reader-api-download:${PROFILE_B}`);
  });

  it('discards a restored partition if a profile switch overlaps the storage read', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    const storedProfile = deferred<Response>();
    const metaCache = { match: vi.fn().mockReturnValue(storedProfile.promise), delete: vi.fn() };
    cacheOpen.mockResolvedValue(metaCache);
    fetchMock.mockRejectedValue(new Error('offline'));

    const reply = dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/chapter-1'),
      'client-a'
    );
    await vi.waitFor(() => expect(metaCache.match).toHaveBeenCalledOnce());
    await dispatch({ type: 'CLEAR_OFFLINE_PROFILE' }, 'client-a');
    storedProfile.resolve(new Response(PROFILE_A));

    expect((await reply).type).toBe('error');
    expect(cacheOpen).not.toHaveBeenCalledWith(`reader-api-download:${PROFILE_A}`);
  });

  it('honors SKIP_WAITING messages even without a MessageChannel port', async () => {
    const { dispatch, worker } = createWorkerHarness();
    await dispatch({ type: 'SKIP_WAITING' }, 'client-a');
    expect(worker.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('opens a saved book without fetching and binds the shelf and following chapter to the restored profile', async () => {
    const { cacheOpen, dispatchFetch, fetchMock } = createWorkerHarness();
    const meta = new Map<string, string>();
    const shelf = '<html data-offline-profile="" data-offline-path=""></html>';
    cacheOpen.mockImplementation(async (name: string) => ({
      match: vi.fn(async (key: Request) => {
        if (name === 'shosetu-offline-meta') {
          const profile = key.url.endsWith('/active-profile') ? PROFILE_A : meta.get(key.url);
          return profile ? new Response(profile) : undefined;
        }
        if (name === 'reader-api-download:' + PROFILE_A)
          return Response.json({ episode: { id: 'chapter', sourceTextJa: '本文' } });
        if (key.url.endsWith('/offline-shell.html')) return new Response(shelf);
        if (name === `reader-page-download:${PROFILE_A}`)
          return new Response(
            '<html><div data-reader-episode-id="chapter">Saved chapter</div></html>'
          );
      }),
      put: async (key: Request, value: Response) => meta.set(key.url, await value.text()),
    }));
    const navigate = (path: string, client: string, result: string) => {
      const req = new Request('https://reader.test' + path);
      Object.defineProperty(req, 'mode', { value: 'navigate' });
      return dispatchFetch(req, client, result);
    };
    const shelfResponse = await navigate('/offline/novels/book-id', '', 'shelf');
    expect(shelfResponse.status).toBe(200);
    expect(await shelfResponse.text()).toBe(
      `<html data-offline-profile="${PROFILE_A}" data-offline-path="/offline/novels/book-id"></html>`
    );
    const reader = await navigate('/offline/reader/chapter', 'shelf', 'reader');
    expect(await reader.text()).toContain('Saved chapter');
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(new Response('Gateway unavailable', { status: 503 }));
    const gateway = await navigate('/reader/chapter?review=novel', 'reader', 'fallback');
    expect(await gateway.text()).toContain('Saved chapter');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('ignores cross-origin font stylesheets and woff2 assets so CDN fonts bypass SW and CSP', async () => {
    const listeners = new Map<string, Listener>();
    const cacheOpen = vi.fn();
    const fetchMock = vi.fn();
    const worker = {
      location: { origin: 'https://reader.test' },
      addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn() },
    };
    const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
    vm.runInNewContext(
      source,
      {
        self: worker,
        importScripts: vi.fn(),
        caches: { open: cacheOpen, keys: vi.fn().mockResolvedValue([]), delete: vi.fn() },
        AbortController,
        Error,
        setTimeout,
        clearTimeout,
        Map,
        Promise,
        Request,
        Response,
        Set,
        URL,
        fetch: fetchMock,
      },
      { filename: 'public/sw.js' }
    );
    const fetchListener = listeners.get('fetch');
    expect(fetchListener).toBeDefined();

    for (const url of [
      'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css',
      'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/woff2-dynamic-subset/PretendardVariable.subset.0.woff2',
      'https://hangeul.pstatic.net/hangeul_static/css/nanum-barun-gothic.css',
    ]) {
      const respondWith = vi.fn();
      fetchListener!({
        request: new Request(url),
        clientId: 'client-a',
        respondWith,
      });
      expect(respondWith).not.toHaveBeenCalled();
    }
    expect(cacheOpen).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to saved content on captive portal redirects, HTML API responses, and API timeouts', async () => {
    vi.useFakeTimers();
    try {
      const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
      cacheOpen.mockImplementation(async (name: string) => ({
        match: async () => {
          if (name.startsWith('static-v')) {
            return new Response('<html data-offline-profile="" data-offline-path=""></html>');
          }
          if (name === `reader-api-download:${PROFILE_A}`) {
            return Response.json({ episode: { id: 'ep-1', sourceTextJa: '本文' } });
          }
          if (name === `reader-page-download:${PROFILE_A}`) {
            return new Response(
              '<html><head></head><body><div data-reader-episode-id="ep-1">Saved</div></body></html>'
            );
          }
          return undefined;
        },
        put: vi.fn(),
      }));
      await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');

      const portalNav = new Response('<html>Portal Login</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
      Object.defineProperty(portalNav, 'redirected', { value: true });
      Object.defineProperty(portalNav, 'url', { value: 'https://wifi-portal.example/login' });
      fetchMock.mockResolvedValueOnce(portalNav);
      const navReq = new Request('https://reader.test/library');
      Object.defineProperty(navReq, 'mode', { value: 'navigate' });
      const navRes = await dispatchFetch(navReq, 'client-a');
      expect(await navRes.text()).toContain('data-offline-fallback="true"');

      fetchMock.mockResolvedValueOnce(
        new Response('<html>Portal Login</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      );
      const apiRes = await dispatchFetch(
        new Request('https://reader.test/api/reader/episodes/ep-1'),
        'client-a'
      );
      expect((await apiRes.json()).episode.id).toBe('ep-1');

      fetchMock.mockImplementationOnce(
        (_req, { signal }) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted')))
          )
      );
      const stalledApi = dispatchFetch(
        new Request('https://reader.test/api/reader/episodes/ep-1'),
        'client-a'
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect((await (await stalledApi).json()).episode.id).toBe('ep-1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers persisted device profile on navigation when clientId was unmapped, but fails closed when cleared', async () => {
    const { cacheOpen, dispatch, dispatchFetch } = createWorkerHarness();
    cacheOpen.mockImplementation(async (name: string) => ({
      match: async (key: Request) => {
        if (name === 'shosetu-offline-meta') {
          return key.url.endsWith('/active-profile') ? new Response(PROFILE_A) : undefined;
        }
        if (name.startsWith('static-v')) {
          return new Response('<html data-offline-profile="" data-offline-path=""></html>');
        }
        return undefined;
      },
      put: vi.fn(),
      delete: vi.fn(),
    }));

    const navReq = new Request('https://reader.test/offline/novels/book-1');
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    const recovered = await dispatchFetch(navReq, 'unmapped-client');
    expect(await recovered.text()).toContain(`data-offline-profile="${PROFILE_A}"`);

    await dispatch({ type: 'CLEAR_OFFLINE_PROFILE' }, 'cleared-client');
    const blocked = await dispatchFetch(navReq, 'cleared-client');
    expect(await blocked.text()).toContain('data-offline-profile=""');
  });

  it('migrates fonts to reader-fonts-v1 and prunes unreferenced old static caches on activate', async () => {
    const { caches, cacheOpen, dispatchActivate } = createWorkerHarness();
    const stores = new Map<string, Map<string, Response>>([
      [
        'static-v-stale',
        new Map([
          ['https://reader.test/_next/static/unused.css', new Response('unused')],
          ['https://reader.test/offline-reader.js', new Response('old-shell')],
          [
            'https://reader.test/fonts/maruburi/body.woff2',
            new Response('woff2-bytes', { headers: { 'Content-Type': 'font/woff2' } }),
          ],
        ]),
      ],
      [
        'static-v-referenced',
        new Map([
          ['https://reader.test/_next/static/still-used.css', new Response('used')],
          ['https://reader.test/_next/static/dead.css', new Response('dead')],
        ]),
      ],
      [
        `reader-page-download:${PROFILE_A}`,
        new Map([
          [
            `https://reader.test/reader/ep-1?__offline_profile=${PROFILE_A}`,
            new Response('<html><head><link href="/_next/static/still-used.css"></head></html>'),
          ],
        ]),
      ],
      ['reader-fonts-v1', new Map()],
    ]);

    caches.keys.mockResolvedValue([...stores.keys()]);
    caches.delete.mockImplementation(async (name: string) => stores.delete(name));
    cacheOpen.mockImplementation(async (name: string) => {
      const entries = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, entries);
      return {
        keys: async () => [...entries.keys()].map((url) => new Request(url)),
        match: async (req: Request) => entries.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => entries.set(req.url, res.clone()),
        delete: async (req: Request) => entries.delete(req.url),
      };
    });

    await dispatchActivate();

    expect(stores.has('static-v-stale')).toBe(false);
    expect(
      stores.get('reader-fonts-v1')?.has('https://reader.test/fonts/maruburi/body.woff2')
    ).toBe(true);
    expect(stores.has('static-v-referenced')).toBe(true);
    expect(
      stores.get('static-v-referenced')?.has('https://reader.test/_next/static/still-used.css')
    ).toBe(true);
    expect(
      stores.get('static-v-referenced')?.has('https://reader.test/_next/static/dead.css')
    ).toBe(false);
  });

  it('injects pre-paint reader-prefs script in savedReaderDocument and clears profile caches on CLEAR_PROFILE_CACHE', async () => {
    const { caches, cacheOpen, dispatch, dispatchFetch } = createWorkerHarness();
    cacheOpen.mockImplementation(async (name: string) => ({
      match: async () => {
        if (name === `reader-page-download:${PROFILE_A}`) {
          return new Response('<html><head></head><body>Saved</body></html>');
        }
        if (name === `reader-api-download:${PROFILE_A}`) {
          return Response.json({ episode: { id: 'ep-1', sourceTextJa: '本文' } });
        }
        return undefined;
      },
      put: vi.fn(),
    }));
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    const req = new Request('https://reader.test/offline/reader/ep-1');
    Object.defineProperty(req, 'mode', { value: 'navigate' });
    const html = await (await dispatchFetch(req, 'client-a')).text();
    expect(html).toContain('--reader-font-size');
    expect(html).toContain('--reader-content-width');
    const script = html.match(/<script>(.*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    for (const [fontSize, expected] of [
      ['16', '16px'],
      ['22', '22px'],
      ['large', '19px'],
      ['23', '17px'],
    ]) {
      const setProperty = vi.fn();
      vm.runInNewContext(script!, {
        document: {
          cookie: `reader-prefs=${encodeURIComponent(JSON.stringify({ fontSize }))}`,
          documentElement: { dataset: {}, style: { setProperty } },
        },
      });
      expect(setProperty).toHaveBeenCalledWith('--reader-font-size', expected);
    }

    caches.delete.mockResolvedValue(true);
    const postMessage = vi.fn();
    await dispatch({ type: 'CLEAR_PROFILE_CACHE', profileKey: PROFILE_A }, 'client-a', {
      postMessage,
    });
    expect(postMessage).toHaveBeenCalledWith({ success: true });
    expect(caches.delete).toHaveBeenCalledWith(`reader-page-download:${PROFILE_A}`);
    expect(caches.delete).toHaveBeenCalledWith(`reader-api-download:${PROFILE_A}`);
    expect(caches.delete).toHaveBeenCalledWith(`reader-download-intents:${PROFILE_A}`);
  });

  it('passes same-origin navigation opaqueredirect through and returns Response.error on API captive-portal cache miss', async () => {
    const { cacheOpen, dispatch, dispatchFetch, fetchMock } = createWorkerHarness();
    cacheOpen.mockImplementation(async (name: string) => ({
      match: async () =>
        name.startsWith('static-v')
          ? new Response('<html data-offline-profile="" data-offline-path=""></html>')
          : undefined,
      put: vi.fn(),
    }));
    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');

    const navRedirect = new Response(null, { status: 200 });
    Object.defineProperty(navRedirect, 'type', { value: 'opaqueredirect' });
    fetchMock.mockResolvedValueOnce(navRedirect);
    const rootReq = new Request('https://reader.test/');
    Object.defineProperty(rootReq, 'mode', { value: 'navigate' });
    const navRes = await dispatchFetch(rootReq, 'client-a');
    expect(navRes.type).toBe('opaqueredirect');

    fetchMock.mockResolvedValueOnce(
      new Response('<html>Portal Login</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );
    const apiRes = await dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/uncached-ep'),
      'client-a'
    );
    expect(apiRes.type).toBe('error');
  });

  it('keeps CLEAR_OFFLINE_PROFILE failed closed across SW restarts and blocks empty-clientId API requests', async () => {
    const metaStore = new Map<string, string>();
    const makeHarnessWithSharedMeta = () => {
      const h = createWorkerHarness();
      h.cacheOpen.mockImplementation(async (name: string) => {
        if (name === 'shosetu-offline-meta') {
          return {
            match: async (req: Request) => {
              const v = metaStore.get(req.url);
              return v ? new Response(v) : undefined;
            },
            put: async (req: Request, res: Response) => {
              metaStore.set(req.url, await res.text());
            },
            delete: async (req: Request) => metaStore.delete(req.url),
            keys: async () => [...metaStore.keys()].map((u) => new Request(u)),
          };
        }
        if (name.startsWith('static-v')) {
          return {
            match: async () =>
              new Response('<html data-offline-profile="" data-offline-path=""></html>'),
          };
        }
        if (name === `reader-api-download:${PROFILE_A}`) {
          return {
            match: async () => Response.json({ episode: { id: 'ep-1', sourceTextJa: '本文' } }),
          };
        }
        return { match: async () => undefined, put: vi.fn(), delete: vi.fn() };
      });
      return h;
    };

    const first = makeHarnessWithSharedMeta();
    await first.dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-a');
    await first.dispatch({ type: 'CLEAR_OFFLINE_PROFILE' }, 'client-a');

    const restarted = makeHarnessWithSharedMeta();
    const navReq = new Request('https://reader.test/offline/novels/book-1');
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    const navAfterRestart = await restarted.dispatchFetch(navReq, 'client-a');
    expect(await navAfterRestart.text()).toContain('data-offline-profile=""');

    await restarted.dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-b');
    restarted.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const emptyClientApi = await restarted.dispatchFetch(
      new Request('https://reader.test/api/reader/episodes/ep-1'),
      ''
    );
    expect(emptyClientApi.type).toBe('error');
  });

  it('preserves old font entry if font migration fails and refuses caching HTML into reader-fonts-v1', async () => {
    const { caches, cacheOpen, dispatchActivate, dispatchFetch, fetchMock } = createWorkerHarness();
    const oldStatic = new Map<string, Response>([
      [
        'https://reader.test/fonts/maruburi/body.woff2',
        new Response('woff2', { headers: { 'Content-Type': 'font/woff2' } }),
      ],
    ]);
    const fontPut = vi.fn().mockRejectedValueOnce(new Error('quota'));
    caches.keys.mockResolvedValue(['static-v-old', 'reader-fonts-v1']);
    caches.delete.mockResolvedValue(true);
    cacheOpen.mockImplementation(async (name: string) => {
      if (name === 'static-v-old') {
        return {
          keys: async () => [...oldStatic.keys()].map((u) => new Request(u)),
          match: async (req: Request) => oldStatic.get(req.url)?.clone(),
          delete: async (req: Request) => oldStatic.delete(req.url),
        };
      }
      if (name === 'reader-fonts-v1') {
        return {
          match: async () => undefined,
          put: fontPut,
        };
      }
      return { keys: async () => [], match: async () => undefined, put: vi.fn() };
    });

    await dispatchActivate();
    expect(oldStatic.has('https://reader.test/fonts/maruburi/body.woff2')).toBe(true);
    expect(caches.delete).not.toHaveBeenCalledWith('static-v-old');

    fontPut.mockReset();
    fetchMock.mockResolvedValueOnce(
      new Response('<html>Portal</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    await dispatchFetch(new Request('https://reader.test/fonts/maruburi/new.woff2'), 'client-a');
    expect(fontPut).not.toHaveBeenCalled();
  });

  it('does not let a stale async __cleared__ read clobber a newer SET_OFFLINE_PROFILE', async () => {
    const { cacheOpen, dispatch, dispatchFetch } = createWorkerHarness();
    const slowCleared = deferred<Response>();
    cacheOpen.mockImplementation(async (name: string) => {
      if (name === 'shosetu-offline-meta') {
        return {
          match: vi.fn().mockReturnValueOnce(slowCleared.promise).mockResolvedValue(undefined),
          put: vi.fn(),
          delete: vi.fn(),
          keys: vi.fn().mockResolvedValue([]),
        };
      }
      if (name.startsWith('static-v')) {
        return {
          match: async () =>
            new Response('<html data-offline-profile="" data-offline-path=""></html>'),
        };
      }
      return { match: async () => undefined, put: vi.fn(), delete: vi.fn() };
    });

    const navReq = new Request('https://reader.test/offline/novels/book-1');
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    const firstNav = dispatchFetch(navReq, 'client-race');
    await vi.waitFor(() => expect(cacheOpen).toHaveBeenCalledWith('shosetu-offline-meta'));

    await dispatch({ type: 'SET_OFFLINE_PROFILE', profileKey: PROFILE_A }, 'client-race');
    slowCleared.resolve(new Response('__cleared__'));
    await firstNav;

    const nextNav = await dispatchFetch(navReq, 'client-race');
    expect(await nextNav.text()).toContain(`data-offline-profile="${PROFILE_A}"`);
  });

  it('drops poisoned HTML font entries on migration and evicts poisoned cacheFirst hits', async () => {
    const { caches, cacheOpen, dispatchActivate, dispatchFetch, fetchMock } = createWorkerHarness();
    const poisonedHtml = () =>
      new Response('<html>Portal</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    const oldStatic = new Map<string, Response>([
      ['https://reader.test/fonts/maruburi/poisoned.woff2', poisonedHtml()],
    ]);
    const fontStore = new Map<string, Response>([
      ['https://reader.test/fonts/maruburi/cached-poison.woff2', poisonedHtml()],
    ]);
    caches.keys.mockResolvedValue(['static-v-old', 'reader-fonts-v1']);
    caches.delete.mockResolvedValue(true);
    cacheOpen.mockImplementation(async (name: string) => {
      if (name === 'static-v-old') {
        return {
          keys: async () => [...oldStatic.keys()].map((u) => new Request(u)),
          match: async (req: Request) => oldStatic.get(req.url)?.clone(),
          delete: async (req: Request) => oldStatic.delete(req.url),
        };
      }
      if (name === 'reader-fonts-v1') {
        return {
          match: async (req: Request) => fontStore.get(req.url)?.clone(),
          put: async (req: Request, res: Response) => fontStore.set(req.url, res.clone()),
          delete: async (req: Request) => fontStore.delete(req.url),
        };
      }
      return { keys: async () => [], match: async () => undefined, put: vi.fn() };
    });

    await dispatchActivate();
    expect(oldStatic.size).toBe(0);
    expect(fontStore.has('https://reader.test/fonts/maruburi/poisoned.woff2')).toBe(false);

    fetchMock.mockResolvedValueOnce(
      new Response('real-woff2', { status: 200, headers: { 'Content-Type': 'font/woff2' } })
    );
    const res = await dispatchFetch(
      new Request('https://reader.test/fonts/maruburi/cached-poison.woff2'),
      'client-a'
    );
    expect(await res.text()).toBe('real-woff2');
    expect(
      await fontStore.get('https://reader.test/fonts/maruburi/cached-poison.woff2')?.text()
    ).toBe('real-woff2');
  });
});
