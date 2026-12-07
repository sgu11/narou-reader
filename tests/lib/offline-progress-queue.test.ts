import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROFILE_A = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  openOfflineDB: vi.fn(),
  getPendingProgress: vi.fn(),
  deletePendingProgress: vi.fn(),
  updatePendingProgressFailure: vi.fn(),
  upsertPendingProgress: vi.fn(),
  captureOfflineProfileSnapshot: vi.fn(),
  isOfflineProfileSnapshotCurrent: vi.fn(),
}));

vi.mock('@/lib/offline/db', () => ({
  openOfflineDB: mocks.openOfflineDB,
  getPendingProgress: mocks.getPendingProgress,
  deletePendingProgress: mocks.deletePendingProgress,
  updatePendingProgressFailure: mocks.updatePendingProgressFailure,
  upsertPendingProgress: mocks.upsertPendingProgress,
}));

vi.mock('@/lib/offline/profile', () => ({
  captureOfflineProfileSnapshot: mocks.captureOfflineProfileSnapshot,
  getOfflineProfileKey: () => PROFILE_A,
  isOfflineProfileSnapshotCurrent: mocks.isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_HEADER: 'X-Shosetu-Offline-Profile',
  OFFLINE_PROFILE_READY_EVENT: 'offline-profile-ready',
}));

import { flushPendingProgress, queueProgressUpdate } from '@/lib/offline/progress-queue';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('flushPendingProgress profile fence', () => {
  const db = { close: vi.fn() } as unknown as IDBDatabase;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue(db);
    mocks.getPendingProgress.mockResolvedValue([
      {
        episodeId: 'episode-a',
        language: 'ko',
        scrollAnchor: null,
        progressPercent: 25,
        createdAt: 1,
        updatedAt: 2,
        attemptCount: 1,
        lastError: null,
      },
    ]);
    mocks.captureOfflineProfileSnapshot.mockReturnValue({ profileKey: PROFILE_A, generation: 7 });
    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([408, 429, 503])('preserves queued progress on transient HTTP %s', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await flushPendingProgress();
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();
    expect(mocks.updatePendingProgressFailure).toHaveBeenCalledWith(
      db,
      PROFILE_A,
      'episode-a',
      `HTTP ${status}`,
      2
    );
  });

  it('retains an unacknowledged row when another tab changed the profile cookie', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 409 }));
    vi.stubGlobal('fetch', fetch);

    await expect(flushPendingProgress()).resolves.toEqual({ flushed: 0, remaining: 1 });
    expect(fetch).toHaveBeenCalledWith(
      '/api/progress',
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Shosetu-Offline-Profile': PROFILE_A }),
      })
    );
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();
    expect(mocks.updatePendingProgressFailure).not.toHaveBeenCalled();
  });

  it('acknowledges only the version that was sent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await flushPendingProgress();
    expect(mocks.deletePendingProgress).toHaveBeenCalledWith(db, PROFILE_A, 'episode-a', 2);
  });

  it('does not delete or continue an A queue row after a slow PUT overlaps a profile switch', async () => {
    const slowResponse = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(slowResponse.promise));

    const flush = flushPendingProgress();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    slowResponse.resolve(new Response(null, { status: 204 }));

    await expect(flush).resolves.toEqual({ flushed: 0, remaining: -1 });
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();
    expect(mocks.updatePendingProgressFailure).not.toHaveBeenCalled();
    expect(mocks.getPendingProgress).toHaveBeenCalledTimes(1);
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('captures the profile before opening IndexedDB and no-ops when that open crosses a switch', async () => {
    const slowDb = deferred<IDBDatabase>();
    mocks.openOfflineDB.mockReturnValue(slowDb.promise);

    const queue = queueProgressUpdate({
      episodeId: 'episode-a',
      language: 'ko',
      scrollAnchor: 'p:1',
      progressPercent: 10,
    });
    expect(mocks.captureOfflineProfileSnapshot).toHaveBeenCalledTimes(1);

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    slowDb.resolve(db);

    await expect(queue).resolves.toBeUndefined();
    expect(mocks.getPendingProgress).not.toHaveBeenCalled();
    expect(mocks.upsertPendingProgress).not.toHaveBeenCalled();
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('checks the profile again at the IndexedDB write boundary', async () => {
    const beforeWrite = deferred<void>();
    const put = vi.fn();
    mocks.upsertPendingProgress.mockImplementation(async (_db, _profileKey, _input, canWrite) => {
      await beforeWrite.promise;
      if (!canWrite()) return false;
      put();
      return true;
    });

    const queue = queueProgressUpdate({
      episodeId: 'episode-a',
      language: 'ko',
      scrollAnchor: null,
      progressPercent: 10,
    });
    await vi.waitFor(() => expect(mocks.upsertPendingProgress).toHaveBeenCalledTimes(1));

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    beforeWrite.resolve();

    await expect(queue).resolves.toBeUndefined();
    expect(put).not.toHaveBeenCalled();
    expect(mocks.getPendingProgress).not.toHaveBeenCalled();
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('releases a stalled flush and leaves the unacknowledged row queued', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, { signal }: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          })
      )
    );

    const flush = flushPendingProgress();
    await vi.advanceTimersByTimeAsync(15_000);

    await expect(flush).resolves.toEqual({ flushed: 0, remaining: 1 });
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();
    expect(mocks.updatePendingProgressFailure).toHaveBeenCalledWith(
      db,
      PROFILE_A,
      'episode-a',
      expect.any(String),
      2
    );
  });

  it('reconciles unsynced localStorage sessions into pending_progress and clears needsSync on success', async () => {
    const storage = new Map<string, string>([
      [
        `shosetu:reader-session:${PROFILE_A}:episode-local`,
        JSON.stringify({
          updatedAt: 5000,
          progressPercent: 64.4,
          scrollAnchor: 'p-12',
          offset: -15,
          mode: 'both',
          translationId: 'tr-1',
          needsSync: true,
        }),
      ],
    ]);
    vi.stubGlobal('window', {
      localStorage: {
        get length() {
          return storage.size;
        },
        key: (index: number) => [...storage.keys()][index] ?? null,
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    mocks.upsertPendingProgress.mockResolvedValue(true);
    mocks.getPendingProgress
      .mockResolvedValueOnce([
        {
          episodeId: 'episode-local',
          language: 'ko',
          scrollAnchor: 'p-12',
          progressPercent: 64,
          createdAt: 5000,
          updatedAt: 5000,
          attemptCount: 1,
          lastError: null,
        },
      ])
      .mockResolvedValueOnce([]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    const result = await flushPendingProgress();
    expect(result).toEqual({ flushed: 1, remaining: 0 });
    expect(mocks.upsertPendingProgress).toHaveBeenCalledWith(
      db,
      PROFILE_A,
      {
        episodeId: 'episode-local',
        language: 'ko',
        scrollAnchor: 'p-12',
        progressPercent: 64,
        updatedAt: 5000,
      },
      expect.any(Function)
    );
    const ack = JSON.parse(storage.get(`shosetu:reader-synced:${PROFILE_A}:episode-local`)!);
    expect(ack.updatedAt).toBe(5000);
  });

  it('preserves pending progress when a captive portal responds with 200 HTML or redirected 200', async () => {
    const portalHtml = new Response('<html>Portal Login</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(portalHtml));

    const htmlResult = await flushPendingProgress();
    expect(htmlResult).toEqual({ flushed: 0, remaining: 1 });
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();
    expect(mocks.updatePendingProgressFailure).toHaveBeenCalledWith(
      db,
      PROFILE_A,
      'episode-a',
      'Unconfirmed progress response',
      2
    );

    mocks.updatePendingProgressFailure.mockReset();
    const redirectedRes = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    Object.defineProperty(redirectedRes, 'redirected', { value: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(redirectedRes));

    const redirectResult = await flushPendingProgress();
    expect(redirectResult).toEqual({ flushed: 0, remaining: 1 });
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();

    const gatewayJson = new Response(JSON.stringify({ error: 'Login required' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(gatewayJson));
    const gatewayResult = await flushPendingProgress();
    expect(gatewayResult).toEqual({ flushed: 0, remaining: 1 });
    expect(mocks.deletePendingProgress).not.toHaveBeenCalled();
  });

  it('captures syncToken before PUT so a same-ms write during fetch is never falsely acknowledged', async () => {
    const storage = new Map<string, string>([
      [
        `shosetu:reader-session:${PROFILE_A}:episode-a`,
        JSON.stringify({
          updatedAt: 2,
          progressPercent: 25,
          scrollAnchor: null,
          offset: 0,
          mode: 'ko',
          translationId: null,
          needsSync: true,
          syncToken: 'tok-older',
        }),
      ],
    ]);
    vi.stubGlobal('window', {
      localStorage: {
        get length() {
          return storage.size;
        },
        key: (index: number) => [...storage.keys()][index] ?? null,
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    const inFlight = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(inFlight.promise));
    mocks.getPendingProgress
      .mockResolvedValueOnce([
        {
          episodeId: 'episode-a',
          language: 'ko',
          scrollAnchor: null,
          progressPercent: 25,
          syncToken: 'tok-older',
          createdAt: 1,
          updatedAt: 2,
          attemptCount: 1,
          lastError: null,
        },
      ])
      .mockResolvedValueOnce([]);

    const flush = flushPendingProgress();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    storage.set(
      `shosetu:reader-session:${PROFILE_A}:episode-a`,
      JSON.stringify({
        updatedAt: 2,
        progressPercent: 80,
        scrollAnchor: 'p-10',
        offset: 0,
        mode: 'ko',
        translationId: null,
        needsSync: true,
        syncToken: 'tok-newer',
      })
    );
    inFlight.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await flush;
    const ack = JSON.parse(storage.get(`shosetu:reader-synced:${PROFILE_A}:episode-a`)!);
    expect(ack.tokens).toEqual(['tok-older']);
    expect(ack.tokens).not.toContain('tok-newer');
  });
});
