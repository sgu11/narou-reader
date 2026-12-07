import {
  openOfflineDB,
  upsertPendingProgress,
  getPendingProgress,
  deletePendingProgress,
  updatePendingProgressFailure,
} from './db';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_HEADER,
  OFFLINE_PROFILE_READY_EVENT,
} from './profile';
import type { ProgressFlushResult } from './types';

const PROGRESS_REQUEST_TIMEOUT_MS = 15_000;
const SESSION_PREFIX = 'shosetu:reader-session:';
const SYNC_ACK_PREFIX = 'shosetu:reader-synced:';

export interface ProgressPayload {
  episodeId: string;
  language: 'ja' | 'ko';
  scrollAnchor: string | null;
  progressPercent: number | null;
  clientUpdatedAt?: string;
  syncToken?: string;
}

interface SyncAckRecord {
  updatedAt: number;
  tokens?: string[];
}

function readLocalStorageKeys(): string[] {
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

function readLocalSyncAck(profileKey: string, episodeId: string): SyncAckRecord | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(SYNC_ACK_PREFIX + profileKey + ':' + episodeId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SyncAckRecord>;
    if (typeof parsed?.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    const tokens = Array.isArray(parsed.tokens)
      ? parsed.tokens.filter((t): t is string => typeof t === 'string')
      : undefined;
    return { updatedAt: parsed.updatedAt, tokens };
  } catch {
    return null;
  }
}

function recordLocalSyncAck(
  profileKey: string,
  episodeId: string,
  syncedUpdatedAt: number,
  syncToken?: string
): void {
  if (!Number.isFinite(syncedUpdatedAt) || syncedUpdatedAt <= 0) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const previous = readLocalSyncAck(profileKey, episodeId);
    let next: SyncAckRecord;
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
        next = previous;
      }
    } else {
      return;
    }
    window.localStorage.setItem(
      SYNC_ACK_PREFIX + profileKey + ':' + episodeId,
      JSON.stringify(next)
    );
  } catch {}
}

function isLocalSessionStillUnsynced(
  profileKey: string,
  episodeId: string,
  updatedAt: number,
  syncToken?: string
): boolean {
  const ack = readLocalSyncAck(profileKey, episodeId);
  if (!ack) return true;
  if (ack.updatedAt > updatedAt) return false;
  if (ack.updatedAt < updatedAt) return true;
  if (syncToken) return !ack.tokens?.includes(syncToken);
  return false;
}

/** Captive portals can return 200 HTML or a redirect for a progress PUT. */
export async function isConfirmedProgressAck(response: Response): Promise<boolean> {
  if (!response.ok) return false;
  if (response.redirected || response.type === 'opaqueredirect') return false;
  if (response.status === 204) return true;
  const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) return false;
  if (typeof response.json !== 'function') return true;
  try {
    const body = (await response.clone().json()) as { ok?: unknown } | null;
    return body !== null && typeof body === 'object' && body.ok === true;
  } catch {
    return false;
  }
}

function isCaptivePortalErrorResponse(response: Response): boolean {
  if (response.redirected || response.type === 'opaqueredirect') return true;
  const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
  return contentType.includes('text/html');
}

export async function reconcileUnsyncedReadingSessions(
  db: IDBDatabase,
  profileKey: string,
  canWrite: () => boolean = () => true
): Promise<boolean> {
  const prefix = SESSION_PREFIX + profileKey + ':';
  let promoted = false;
  for (const key of readLocalStorageKeys()) {
    if (!key.startsWith(prefix)) continue;
    if (!canWrite()) break;
    const episodeId = key.slice(prefix.length);
    if (!episodeId) continue;
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const session = JSON.parse(raw) as {
        needsSync?: boolean;
        syncToken?: string;
        updatedAt?: number;
        progressPercent?: number;
        scrollAnchor?: string | null;
        mode?: string;
      };
      if (
        session?.needsSync !== true ||
        typeof session.updatedAt !== 'number' ||
        !Number.isFinite(session.updatedAt) ||
        session.updatedAt <= 0
      ) {
        continue;
      }
      if (
        !isLocalSessionStillUnsynced(profileKey, episodeId, session.updatedAt, session.syncToken)
      ) {
        continue;
      }
      const language: 'ja' | 'ko' = session.mode === 'ja' ? 'ja' : 'ko';
      const percent =
        typeof session.progressPercent === 'number' && Number.isFinite(session.progressPercent)
          ? Math.round(Math.max(0, Math.min(100, session.progressPercent)))
          : null;
      const queued = await upsertPendingProgress(
        db,
        profileKey,
        {
          episodeId,
          language,
          scrollAnchor: typeof session.scrollAnchor === 'string' ? session.scrollAnchor : null,
          progressPercent: percent,
          updatedAt: session.updatedAt,
          ...(typeof session.syncToken === 'string' ? { syncToken: session.syncToken } : {}),
        },
        canWrite
      );
      if (queued) promoted = true;
    } catch {}
  }
  return promoted;
}

function broadcastChange() {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('offline-downloads-changed'));
    }
  } catch {}
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('shosetu-offline');
      channel.postMessage({ type: 'downloads-changed' });
      channel.close();
    }
  } catch {}
}

/** Queued updates for the same episode use last-write-wins ordering. */
export async function queueProgressUpdate(input: ProgressPayload): Promise<void> {
  const profileSnapshot = captureOfflineProfileSnapshot();
  if (!profileSnapshot) return;

  let db: IDBDatabase | null = null;
  let queued = false;
  try {
    if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) return;
    db = await openOfflineDB();
    if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) return;

    const profileKey = profileSnapshot.profileKey;
    const now = input.clientUpdatedAt ? Date.parse(input.clientUpdatedAt) : Date.now();
    if (!Number.isFinite(now)) return;

    queued = await upsertPendingProgress(
      db,
      profileKey,
      {
        episodeId: input.episodeId,
        language: input.language,
        scrollAnchor: input.scrollAnchor,
        progressPercent: input.progressPercent,
        updatedAt: now,
        ...(typeof input.syncToken === 'string' ? { syncToken: input.syncToken } : {}),
      },
      () => isOfflineProfileSnapshotCurrent(profileSnapshot)
    );
  } catch {
  } finally {
    db?.close();
    if (queued) broadcastChange();
  }
}

/** Drops successful and permanent 4xx rows. Preserves 408/409/429 and stops on network or server failures. */
export async function flushPendingProgress(): Promise<ProgressFlushResult> {
  let flushed = 0;
  let mutated = false;
  let db: IDBDatabase | null = null;

  try {
    const profileSnapshot = captureOfflineProfileSnapshot();
    if (!profileSnapshot) return { flushed: 0, remaining: -1 };
    const profileKey = profileSnapshot.profileKey;

    db = await openOfflineDB();
    if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) {
      return { flushed, remaining: -1 };
    }
    if (
      await reconcileUnsyncedReadingSessions(db, profileKey, () =>
        isOfflineProfileSnapshotCurrent(profileSnapshot)
      )
    ) {
      mutated = true;
    }
    if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) {
      return { flushed, remaining: -1 };
    }
    const rows = await getPendingProgress(db, profileKey);

    for (const row of rows) {
      if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) break;
      let matchingSyncToken: string | undefined =
        typeof row.syncToken === 'string' ? row.syncToken : undefined;
      if (!matchingSyncToken) {
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            const localRaw = window.localStorage.getItem(
              SESSION_PREFIX + profileKey + ':' + row.episodeId
            );
            if (localRaw) {
              const localParsed = JSON.parse(localRaw) as {
                updatedAt?: number;
                syncToken?: string;
              };
              if (
                localParsed.updatedAt === row.updatedAt &&
                typeof localParsed.syncToken === 'string'
              ) {
                matchingSyncToken = localParsed.syncToken;
              }
            }
          }
        } catch {}
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PROGRESS_REQUEST_TIMEOUT_MS);
      try {
        const res = await fetch('/api/progress', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            [OFFLINE_PROFILE_HEADER]: profileKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            episodeId: row.episodeId,
            language: row.language,
            scrollAnchor: row.scrollAnchor,
            progressPercent: row.progressPercent,
            clientUpdatedAt: new Date(row.updatedAt).toISOString(),
          }),
        });

        if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) break;
        if (res.ok) {
          const confirmed = await isConfirmedProgressAck(res);
          if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) break;
          if (!confirmed) {
            await updatePendingProgressFailure(
              db,
              profileKey,
              row.episodeId,
              'Unconfirmed progress response',
              row.updatedAt
            );
            break;
          }
          await deletePendingProgress(db, profileKey, row.episodeId, row.updatedAt);
          recordLocalSyncAck(profileKey, row.episodeId, row.updatedAt, matchingSyncToken);
          flushed++;
          mutated = true;
        } else if (res.status === 409) {
          break;
        } else if (
          res.status >= 400 &&
          res.status < 500 &&
          res.status !== 408 &&
          res.status !== 429 &&
          !isCaptivePortalErrorResponse(res)
        ) {
          if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) break;
          await deletePendingProgress(db, profileKey, row.episodeId, row.updatedAt);
          recordLocalSyncAck(profileKey, row.episodeId, row.updatedAt, matchingSyncToken);
          mutated = true;
        } else {
          if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) break;
          await updatePendingProgressFailure(
            db,
            profileKey,
            row.episodeId,
            `HTTP ${res.status}`,
            row.updatedAt
          );
          break;
        }
      } catch (err) {
        if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) break;
        const errorMsg = err instanceof Error ? err.message : String(err);
        await updatePendingProgressFailure(db, profileKey, row.episodeId, errorMsg, row.updatedAt);
        break;
      } finally {
        clearTimeout(timeout);
      }
    }

    if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) {
      return { flushed, remaining: -1 };
    }
    const remaining = (await getPendingProgress(db, profileKey)).length;
    return { flushed, remaining };
  } catch {
    return { flushed: 0, remaining: -1 };
  } finally {
    db?.close();
    if (mutated) broadcastChange();
  }
}

export function registerProgressSyncListeners(): () => void {
  let disposed = false;
  let inFlight = false;
  let requested = false;
  let retryMs = 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const doFlush = async () => {
    if (disposed) return;
    if (inFlight) {
      requested = true;
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    if (!navigator.onLine) return;
    inFlight = true;
    requested = false;
    const snapshot = captureOfflineProfileSnapshot();
    try {
      const result = await flushPendingProgress();
      if (disposed) return;
      if (requested || (snapshot && !isOfflineProfileSnapshotCurrent(snapshot))) {
        retryMs = 30_000;
        timer = setTimeout(() => void doFlush(), 0);
      } else if (result.remaining !== 0) {
        timer = setTimeout(() => void doFlush(), retryMs);
        retryMs = Math.min(retryMs * 2, 5 * 60_000);
      } else {
        retryMs = 30_000;
      }
    } finally {
      inFlight = false;
    }
  };

  const onReady = () => {
    retryMs = 30_000;
    void doFlush();
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') onReady();
  };
  const onQueued = () => {
    if (!timer && !inFlight) {
      timer = setTimeout(() => void doFlush(), 30_000);
    }
  };

  window.addEventListener('online', onReady);
  window.addEventListener(OFFLINE_PROFILE_READY_EVENT, onReady);
  window.addEventListener('offline-downloads-changed', onQueued);
  document.addEventListener('visibilitychange', onVisibility);
  void doFlush();

  return () => {
    disposed = true;
    clearTimeout(timer);
    window.removeEventListener('online', onReady);
    window.removeEventListener(OFFLINE_PROFILE_READY_EVENT, onReady);
    window.removeEventListener('offline-downloads-changed', onQueued);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
