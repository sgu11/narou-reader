// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearProfileReadingSessions,
  isSavedReaderDocument,
  listUnsyncedReadingSessions,
  markReadingSessionSynced,
  pruneReadingSessions,
  readReadingSession,
  writeReadingSession,
  type ReadingSession,
} from '@/lib/offline/reading-session';

function makeSession(overrides: Partial<ReadingSession> = {}): ReadingSession {
  return {
    updatedAt: 1000,
    progressPercent: 40,
    scrollAnchor: 'p-4',
    offset: -10,
    mode: 'ko',
    translationId: 'tr-1',
    ...overrides,
  };
}

describe('reading-session', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      get length() {
        return store.size;
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    });
    delete document.documentElement.dataset.offlineReader;
    window.history.replaceState({}, '', '/reader/ep-1');
  });

  afterEach(() => {
    delete document.documentElement.dataset.offlineReader;
    vi.unstubAllGlobals();
  });

  it('does not treat a live reader document as saved just because navigator.onLine is false', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(isSavedReaderDocument()).toBe(false);

    document.documentElement.dataset.offlineReader = 'true';
    expect(isSavedReaderDocument()).toBe(true);

    delete document.documentElement.dataset.offlineReader;
    window.history.replaceState({}, '', '/offline/reader/ep-1');
    expect(isSavedReaderDocument()).toBe(true);
  });

  it('tracks needsSync sessions via isolated ACK keys without clobbering same-ms cross-tab updates', () => {
    writeReadingSession(
      'guest',
      'ep-1',
      makeSession({ updatedAt: 2000, needsSync: true, syncToken: 'tok-a' })
    );
    writeReadingSession('guest', 'ep-2', makeSession({ updatedAt: 3000 }));

    expect(listUnsyncedReadingSessions('guest').map((entry) => entry.episodeId)).toEqual(['ep-1']);

    markReadingSessionSynced('guest', 'ep-1', 1500, 'tok-old');
    expect(listUnsyncedReadingSessions('guest').map((entry) => entry.episodeId)).toEqual(['ep-1']);

    writeReadingSession(
      'guest',
      'ep-1',
      makeSession({ updatedAt: 2000, progressPercent: 75, needsSync: true, syncToken: 'tok-b' })
    );

    markReadingSessionSynced('guest', 'ep-1', 2000, 'tok-a');
    expect(readReadingSession('guest', 'ep-1')?.progressPercent).toBe(75);
    expect(listUnsyncedReadingSessions('guest').map((entry) => entry.episodeId)).toEqual(['ep-1']);

    markReadingSessionSynced('guest', 'ep-1', 2000, 'tok-b');
    expect(listUnsyncedReadingSessions('guest')).toEqual([]);
  });

  it('prunes oldest synced sessions first while preserving unsynced entries', () => {
    writeReadingSession('guest', 'ep-old-synced', makeSession({ updatedAt: 100 }));
    writeReadingSession(
      'guest',
      'ep-old-unsynced',
      makeSession({ updatedAt: 200, needsSync: true })
    );
    writeReadingSession('guest', 'ep-mid-synced', makeSession({ updatedAt: 300 }));
    writeReadingSession('guest', 'ep-new-synced', makeSession({ updatedAt: 400 }));

    const removed = pruneReadingSessions('guest', 2);
    expect(removed).toBe(2);
    expect(readReadingSession('guest', 'ep-old-synced')).toBeNull();
    expect(readReadingSession('guest', 'ep-mid-synced')).toBeNull();
    expect(readReadingSession('guest', 'ep-old-unsynced')).not.toBeNull();
    expect(readReadingSession('guest', 'ep-new-synced')).not.toBeNull();
  });

  it('clears all reading sessions and locale keys for a deleted profile without touching others', () => {
    store.set('shosetu:offline-locale:profile-a', 'ko');
    store.set('shosetu:offline-locale:profile-b', 'en');
    writeReadingSession('profile-a', 'ep-1', makeSession({ updatedAt: 100 }));
    writeReadingSession('profile-b', 'ep-1', makeSession({ updatedAt: 200 }));

    clearProfileReadingSessions('profile-a');

    expect(store.has('shosetu:offline-locale:profile-a')).toBe(false);
    expect(readReadingSession('profile-a', 'ep-1')).toBeNull();
    expect(store.get('shosetu:offline-locale:profile-b')).toBe('en');
    expect(readReadingSession('profile-b', 'ep-1')).not.toBeNull();
  });
});
