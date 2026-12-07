import type { ReaderMode } from '@/components/reader/reader-mode';

export interface ReadingSession {
  updatedAt: number;
  lastOpenedAt?: number;
  needsSync?: boolean;
  syncToken?: string;
  progressPercent: number;
  scrollAnchor: string | null;
  offset: number;
  mode: ReaderMode;
  translationId: string | null;
}

interface ReadingSessionSyncAck {
  updatedAt: number;
  tokens?: string[];
}

const SESSION_PREFIX = 'shosetu:reader-session:';
const SYNC_ACK_PREFIX = 'shosetu:reader-synced:';
const LOCALE_PREFIX = 'shosetu:offline-locale:';
export const MAX_READING_SESSIONS_PER_PROFILE = 300;

export function isSavedReaderDocument(): boolean {
  if (typeof document === 'undefined' || typeof location === 'undefined') return false;
  return (
    document.documentElement.dataset.offlineReader === 'true' ||
    location.pathname.startsWith('/offline/reader/')
  );
}

function sessionKey(profileKey: string, episodeId: string) {
  return SESSION_PREFIX + profileKey + ':' + episodeId;
}

function syncAckKey(profileKey: string, episodeId: string) {
  return SYNC_ACK_PREFIX + profileKey + ':' + episodeId;
}

export function createReadingSyncToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isValidReadingSession(value: unknown): value is ReadingSession {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    Number.isFinite(candidate.updatedAt) &&
    Number.isFinite(candidate.offset) &&
    Number.isFinite(candidate.progressPercent) &&
    (candidate.progressPercent as number) >= 0 &&
    (candidate.progressPercent as number) <= 100 &&
    (candidate.scrollAnchor === null || typeof candidate.scrollAnchor === 'string') &&
    (candidate.translationId === null || typeof candidate.translationId === 'string') &&
    ['ja', 'ko', 'both'].includes(candidate.mode as string)
  );
}

function readSyncAck(profileKey: string, episodeId: string): ReadingSessionSyncAck | null {
  try {
    const raw = window.localStorage.getItem(syncAckKey(profileKey, episodeId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReadingSessionSyncAck>;
    if (typeof parsed?.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    const tokens = Array.isArray(parsed.tokens)
      ? parsed.tokens.filter((t): t is string => typeof t === 'string')
      : undefined;
    return { updatedAt: parsed.updatedAt, tokens };
  } catch {
    return null;
  }
}

export function isReadingSessionUnsynced(
  profileKey: string,
  episodeId: string,
  session: ReadingSession | null
): boolean {
  if (!session || session.needsSync !== true || session.updatedAt <= 0) return false;
  const ack = readSyncAck(profileKey, episodeId);
  if (!ack) return true;
  if (ack.updatedAt > session.updatedAt) return false;
  if (ack.updatedAt < session.updatedAt) return true;
  if (session.syncToken) {
    return !ack.tokens?.includes(session.syncToken);
  }
  return false;
}

function storageKeys(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const storage = window.localStorage;
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key !== null) keys.push(key);
      }
      return keys;
    }
    return Object.keys(storage);
  } catch {
    return [];
  }
}

export function readReadingSession(profileKey: string, episodeId: string): ReadingSession | null {
  try {
    const value = JSON.parse(
      window.localStorage.getItem(sessionKey(profileKey, episodeId)) ?? 'null'
    );
    return isValidReadingSession(value) ? value : null;
  } catch {
    return null;
  }
}

export function readSessionForRestore(
  profileKey: string,
  episodeId: string,
  lastReadAt?: string | null
) {
  const session = readReadingSession(profileKey, episodeId);
  if (!session) return null;
  if (lastReadAt === undefined) return isSavedReaderDocument() ? session : null;
  return session.updatedAt >= (lastReadAt ? Date.parse(lastReadAt) : 0) ? session : null;
}

export function pruneReadingSessions(
  profileKey: string,
  maxEntries: number = MAX_READING_SESSIONS_PER_PROFILE,
  excludeEpisodeId?: string
): number {
  try {
    const prefix = SESSION_PREFIX + profileKey + ':';
    const entries: Array<{ key: string; episodeId: string; recency: number; unsynced: boolean }> =
      [];
    for (const key of storageKeys()) {
      if (!key.startsWith(prefix)) continue;
      const episodeId = key.slice(prefix.length);
      if (!episodeId || episodeId === excludeEpisodeId) continue;
      const raw = window.localStorage.getItem(key);
      let recency = 0;
      let unsynced = false;
      try {
        const parsed = JSON.parse(raw ?? 'null');
        if (isValidReadingSession(parsed)) {
          recency = parsed.lastOpenedAt ?? parsed.updatedAt;
          unsynced = isReadingSessionUnsynced(profileKey, episodeId, parsed);
        }
      } catch {}
      entries.push({ key, episodeId, recency, unsynced });
    }
    const total = entries.length + (excludeEpisodeId ? 1 : 0);
    if (total <= maxEntries) return 0;
    const toRemove = total - maxEntries;
    entries.sort((a, b) => {
      if (a.unsynced !== b.unsynced) return a.unsynced ? 1 : -1;
      return a.recency - b.recency;
    });
    let removed = 0;
    for (const entry of entries.slice(0, toRemove)) {
      window.localStorage.removeItem?.(entry.key);
      window.localStorage.removeItem?.(syncAckKey(profileKey, entry.episodeId));
      removed += 1;
    }
    return removed;
  } catch {
    return 0;
  }
}

export function writeReadingSession(
  profileKey: string,
  episodeId: string,
  session: ReadingSession
) {
  try {
    const previous = readReadingSession(profileKey, episodeId);
    if (!previous || previous.updatedAt <= session.updatedAt) {
      const lastOpenedAt = Math.max(
        previous?.lastOpenedAt ?? 0,
        session.lastOpenedAt ?? session.updatedAt
      );
      const next: ReadingSession = { ...session, lastOpenedAt };
      if (!next.needsSync) {
        delete next.needsSync;
        delete next.syncToken;
      }
      const serialized = JSON.stringify(next);
      const key = sessionKey(profileKey, episodeId);
      try {
        window.localStorage.setItem(key, serialized);
      } catch {
        pruneReadingSessions(
          profileKey,
          Math.max(20, Math.floor(MAX_READING_SESSIONS_PER_PROFILE / 2)),
          episodeId
        );
        window.localStorage.setItem(key, serialized);
      }
      if (!previous) {
        pruneReadingSessions(profileKey, MAX_READING_SESSIONS_PER_PROFILE, episodeId);
      }
    }
  } catch {}
}

/** Stores the acknowledgment separately to preserve newer reading positions from other tabs. */
export function markReadingSessionSynced(
  profileKey: string,
  episodeId: string,
  syncedUpdatedAt: number,
  syncToken?: string
): void {
  if (!Number.isFinite(syncedUpdatedAt) || syncedUpdatedAt <= 0) return;
  try {
    const previous = readSyncAck(profileKey, episodeId);
    let next: ReadingSessionSyncAck;
    if (!previous || syncedUpdatedAt > previous.updatedAt) {
      next = syncToken
        ? { updatedAt: syncedUpdatedAt, tokens: [syncToken] }
        : { updatedAt: syncedUpdatedAt };
    } else if (syncedUpdatedAt === previous.updatedAt) {
      if (syncToken) {
        const tokens = new Set(previous.tokens ?? []);
        tokens.add(syncToken);
        next = { updatedAt: syncedUpdatedAt, tokens: [...tokens].slice(-8) };
      } else {
        next = previous.tokens ? { updatedAt: syncedUpdatedAt, tokens: previous.tokens } : previous;
      }
    } else {
      return;
    }
    window.localStorage.setItem(syncAckKey(profileKey, episodeId), JSON.stringify(next));
  } catch {}
}

export function listUnsyncedReadingSessions(
  profileKey: string
): Array<{ episodeId: string; session: ReadingSession }> {
  const results: Array<{ episodeId: string; session: ReadingSession }> = [];
  const prefix = SESSION_PREFIX + profileKey + ':';
  for (const key of storageKeys()) {
    if (!key.startsWith(prefix)) continue;
    const episodeId = key.slice(prefix.length);
    if (!episodeId) continue;
    const session = readReadingSession(profileKey, episodeId);
    if (session && isReadingSessionUnsynced(profileKey, episodeId, session)) {
      results.push({ episodeId, session });
    }
  }
  results.sort((a, b) => a.session.updatedAt - b.session.updatedAt);
  return results;
}

export function clearProfileReadingSessions(profileKey: string): void {
  try {
    const sessionPref = SESSION_PREFIX + profileKey + ':';
    const ackPref = SYNC_ACK_PREFIX + profileKey + ':';
    for (const key of storageKeys()) {
      if (key.startsWith(sessionPref) || key.startsWith(ackPref)) {
        window.localStorage.removeItem?.(key);
      }
    }
    window.localStorage.removeItem?.(LOCALE_PREFIX + profileKey);
  } catch {}
}
