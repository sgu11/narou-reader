/** On upgrade, V1 offline data is migrated into the guest partition. */

import type { OfflineEpisode, OfflineNovel, OfflineSummary, PendingProgress } from './types';

const DB_NAME = 'shosetu-offline';
const DB_VERSION = 2;
const EPISODES_STORE = 'offline_episodes_v2';
const NOVELS_STORE = 'offline_novels_v2';
const PROGRESS_STORE = 'pending_progress_v2';
type StoreName = typeof EPISODES_STORE | typeof NOVELS_STORE | typeof PROGRESS_STORE;

interface OfflineEpisodeRecord extends OfflineEpisode {
  profileKey: string;
  storageKey: string;
}

interface OfflineNovelRecord extends OfflineNovel {
  profileKey: string;
  storageKey: string;
}

interface PendingProgressRecord extends PendingProgress {
  profileKey: string;
  storageKey: string;
}

function openRequest(version?: number): IDBOpenDBRequest {
  return indexedDB.open(DB_NAME, version ?? DB_VERSION);
}

export function isOfflineStorageSupported(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

function createStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(EPISODES_STORE)) {
    const episodesStore = db.createObjectStore(EPISODES_STORE, {
      keyPath: 'storageKey',
    });
    episodesStore.createIndex('profileNovel', ['profileKey', 'novelId'], { unique: false });
    episodesStore.createIndex('profileKey', 'profileKey', { unique: false });
    episodesStore.createIndex('downloadedAt', 'downloadedAt', { unique: false });
    episodesStore.createIndex('updatedAt', 'updatedAt', { unique: false });
  }

  if (!db.objectStoreNames.contains(NOVELS_STORE)) {
    const novelsStore = db.createObjectStore(NOVELS_STORE, { keyPath: 'storageKey' });
    novelsStore.createIndex('profileKey', 'profileKey', { unique: false });
  }

  if (!db.objectStoreNames.contains(PROGRESS_STORE)) {
    const progressStore = db.createObjectStore(PROGRESS_STORE, {
      keyPath: 'storageKey',
    });
    progressStore.createIndex('profileUpdatedAt', ['profileKey', 'updatedAt'], { unique: false });
  }
}

function storageKey(profileKey: string, id: string): string {
  return `${profileKey}:${id}`;
}

function migrateLegacyStores(db: IDBDatabase, transaction: IDBTransaction): void {
  if (db.objectStoreNames.contains('offline_episodes')) {
    const legacy = transaction.objectStore('offline_episodes');
    const target = transaction.objectStore(EPISODES_STORE);
    const cursor = legacy.openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      const row = current.value as OfflineEpisode;
      target.put({
        ...row,
        profileKey: 'guest',
        storageKey: storageKey('guest', row.episodeId),
      } satisfies OfflineEpisodeRecord);
      current.continue();
    };
  }

  if (db.objectStoreNames.contains('offline_novels')) {
    const legacy = transaction.objectStore('offline_novels');
    const target = transaction.objectStore(NOVELS_STORE);
    const cursor = legacy.openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      const row = current.value as OfflineNovel;
      target.put({
        ...row,
        profileKey: 'guest',
        storageKey: storageKey('guest', row.novelId),
      } satisfies OfflineNovelRecord);
      current.continue();
    };
  }

  if (db.objectStoreNames.contains('pending_progress')) {
    const legacy = transaction.objectStore('pending_progress');
    const target = transaction.objectStore(PROGRESS_STORE);
    const cursor = legacy.openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      const row = current.value as PendingProgress;
      target.put({
        ...row,
        profileKey: 'guest',
        storageKey: storageKey('guest', row.episodeId),
      } satisfies PendingProgressRecord);
      current.continue();
    };
  }
}

export function openOfflineDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isOfflineStorageSupported()) {
      reject(new Error('IndexedDB not available'));
      return;
    }

    const req = openRequest();

    req.onupgradeneeded = (event) => {
      const db = req.result;
      createStores(db);
      if (event.oldVersion < 2 && req.transaction) {
        migrateLegacyStores(db, req.transaction);
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked — close other tabs'));
  });
}

function txn(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode = 'readonly'
): IDBTransaction {
  return db.transaction(stores, mode);
}

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionCompletion(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });
}

function objectStore(txn: IDBTransaction, name: StoreName): IDBObjectStore {
  return txn.objectStore(name);
}

function withoutStorageFields<T extends { profileKey: string; storageKey: string }>(
  record: T
): Omit<T, 'profileKey' | 'storageKey'> {
  const { profileKey, storageKey: recordStorageKey, ...value } = record;
  void profileKey;
  void recordStorageKey;
  return value;
}

export async function addOrUpdateOfflineEpisode(
  db: IDBDatabase,
  profileKey: string,
  input: OfflineEpisode
): Promise<void> {
  const store = objectStore(txn(db, [EPISODES_STORE], 'readwrite'), EPISODES_STORE);
  const record: OfflineEpisodeRecord = {
    ...input,
    profileKey,
    storageKey: storageKey(profileKey, input.episodeId),
  };
  return promisify(store.put(record)).then(() => undefined);
}

/** Commits the episode and rebuilt novel aggregate atomically. */
export async function storeOfflineEpisode(
  db: IDBDatabase,
  profileKey: string,
  input: OfflineEpisode
): Promise<void> {
  const transaction = txn(db, [EPISODES_STORE, NOVELS_STORE], 'readwrite');
  const completed = transactionCompletion(transaction);
  const episodeStore = objectStore(transaction, EPISODES_STORE);
  const novelStore = objectStore(transaction, NOVELS_STORE);
  const record: OfflineEpisodeRecord = {
    ...input,
    profileKey,
    storageKey: storageKey(profileKey, input.episodeId),
  };

  try {
    await promisify(episodeStore.put(record));
    const episodeRows = await promisify<OfflineEpisodeRecord[]>(
      episodeStore.index('profileNovel').getAll(IDBKeyRange.only([profileKey, input.novelId]))
    );
    const first = episodeRows[0];
    if (!first) {
      throw new Error('Offline episode transaction lost its inserted row');
    }
    await promisify(
      novelStore.put({
        novelId: input.novelId,
        titleJa: input.novelTitleJa ?? first.novelTitleJa ?? '',
        titleKo: input.novelTitleKo ?? first.novelTitleKo ?? null,
        episodeCount: episodeRows.length,
        totalSizeBytes: episodeRows.reduce((sum, episode) => sum + episode.totalSizeBytes, 0),
        lastDownloadedAt: Math.max(...episodeRows.map((episode) => episode.downloadedAt)),
        profileKey,
        storageKey: storageKey(profileKey, input.novelId),
      } satisfies OfflineNovelRecord)
    );
    await completed;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      // The transaction may already have aborted after a failed request.
    }
    await completed.catch(() => undefined);
    throw error;
  }
}

export async function removeOfflineEpisode(
  db: IDBDatabase,
  profileKey: string,
  episodeId: string
): Promise<void> {
  const store = objectStore(txn(db, [EPISODES_STORE], 'readwrite'), EPISODES_STORE);
  return promisify(store.delete(storageKey(profileKey, episodeId))).then(() => undefined);
}

export async function getOfflineEpisode(
  db: IDBDatabase,
  profileKey: string,
  episodeId: string
): Promise<OfflineEpisode | null> {
  const store = objectStore(txn(db, [EPISODES_STORE]), EPISODES_STORE);
  return promisify<OfflineEpisodeRecord | undefined>(
    store.get(storageKey(profileKey, episodeId))
  ).then((v) => (v ? withoutStorageFields(v) : null));
}

export async function getOfflineEpisodesByNovel(
  db: IDBDatabase,
  profileKey: string,
  novelId: string
): Promise<OfflineEpisode[]> {
  const store = objectStore(txn(db, [EPISODES_STORE]), EPISODES_STORE);
  const index = store.index('profileNovel');
  const rows = await promisify<OfflineEpisodeRecord[]>(
    index.getAll(IDBKeyRange.only([profileKey, novelId]))
  );
  return rows.map(withoutStorageFields);
}

export async function getAllOfflineEpisodes(
  db: IDBDatabase,
  profileKey: string
): Promise<OfflineEpisode[]> {
  const store = objectStore(txn(db, [EPISODES_STORE]), EPISODES_STORE);
  const rows = await promisify<OfflineEpisodeRecord[]>(
    store.index('profileKey').getAll(IDBKeyRange.only(profileKey))
  );
  return rows.map(withoutStorageFields);
}

export async function rebuildOfflineNovel(
  db: IDBDatabase,
  profileKey: string,
  novelId: string
): Promise<void> {
  const episodes = await getOfflineEpisodesByNovel(db, profileKey, novelId);
  if (episodes.length === 0) {
    const store = objectStore(txn(db, [NOVELS_STORE], 'readwrite'), NOVELS_STORE);
    await promisify(store.delete(storageKey(profileKey, novelId)));
    return;
  }

  const titled = episodes.find((ep) => ep.novelTitleJa || ep.novelTitleKo);
  const novel: OfflineNovel = {
    novelId,
    titleJa: titled?.novelTitleJa ?? '',
    titleKo: titled?.novelTitleKo ?? null,
    episodeCount: episodes.length,
    totalSizeBytes: episodes.reduce((sum, e) => sum + e.totalSizeBytes, 0),
    lastDownloadedAt: Math.max(...episodes.map((e) => e.downloadedAt)),
  };

  const store = objectStore(txn(db, [NOVELS_STORE], 'readwrite'), NOVELS_STORE);
  await promisify(
    store.put({
      ...novel,
      profileKey,
      storageKey: storageKey(profileKey, novelId),
    } satisfies OfflineNovelRecord)
  );
}

export async function getOfflineNovel(
  db: IDBDatabase,
  profileKey: string,
  novelId: string
): Promise<OfflineNovel | null> {
  const store = objectStore(txn(db, [NOVELS_STORE]), NOVELS_STORE);
  return promisify<OfflineNovelRecord | undefined>(store.get(storageKey(profileKey, novelId))).then(
    (v) => (v ? withoutStorageFields(v) : null)
  );
}

export async function getAllOfflineNovels(
  db: IDBDatabase,
  profileKey: string
): Promise<OfflineNovel[]> {
  const store = objectStore(txn(db, [NOVELS_STORE]), NOVELS_STORE);
  const rows = await promisify<OfflineNovelRecord[]>(
    store.index('profileKey').getAll(IDBKeyRange.only(profileKey))
  );
  return rows.map(withoutStorageFields);
}

export async function removeOfflineNovel(
  db: IDBDatabase,
  profileKey: string,
  novelId: string
): Promise<void> {
  const store = objectStore(txn(db, [NOVELS_STORE], 'readwrite'), NOVELS_STORE);
  await promisify(store.delete(storageKey(profileKey, novelId)));
}

export async function getOfflineSummary(
  db: IDBDatabase,
  profileKey: string
): Promise<OfflineSummary> {
  const episodes = await getAllOfflineEpisodes(db, profileKey);
  const novels = new Set(episodes.map((e) => e.novelId));
  return {
    episodeCount: episodes.length,
    novelCount: novels.size,
    totalSizeBytes: episodes.reduce((sum, e) => sum + e.totalSizeBytes, 0),
  };
}

export async function upsertPendingProgress(
  db: IDBDatabase,
  profileKey: string,
  input: Omit<PendingProgress, 'createdAt' | 'attemptCount' | 'lastError'>,
  canWrite: () => boolean = () => true
): Promise<boolean> {
  const transaction = txn(db, [PROGRESS_STORE], 'readwrite');
  const completed = transactionCompletion(transaction);
  // Observe an abort even if the request itself rejects first.
  void completed.catch(() => undefined);
  const store = objectStore(transaction, PROGRESS_STORE);
  const key = storageKey(profileKey, input.episodeId);
  const existing = await promisify<PendingProgressRecord | undefined>(store.get(key));
  const shouldReplacePendingProgress =
    canWrite() && (!existing || existing.updatedAt <= input.updatedAt);
  if (shouldReplacePendingProgress) {
    await promisify(
      store.put({
        ...input,
        profileKey,
        storageKey: key,
        createdAt: existing?.createdAt ?? input.updatedAt,
        attemptCount: (existing?.attemptCount ?? 0) + 1,
        lastError: null,
      } satisfies PendingProgressRecord)
    );
  }
  await completed;
  return shouldReplacePendingProgress;
}

export async function getPendingProgress(
  db: IDBDatabase,
  profileKey: string
): Promise<PendingProgress[]> {
  const store = objectStore(txn(db, [PROGRESS_STORE]), PROGRESS_STORE);
  const rows = await promisify<PendingProgressRecord[]>(
    store
      .index('profileUpdatedAt')
      .getAll(IDBKeyRange.bound([profileKey, 0], [profileKey, Number.MAX_SAFE_INTEGER]))
  );
  return rows.map(withoutStorageFields);
}

export async function deletePendingProgress(
  db: IDBDatabase,
  profileKey: string,
  episodeId: string,
  expectedUpdatedAt?: number
): Promise<void> {
  const store = objectStore(txn(db, [PROGRESS_STORE], 'readwrite'), PROGRESS_STORE);
  if (expectedUpdatedAt !== undefined) {
    const existing = await promisify<PendingProgressRecord | undefined>(
      store.get(storageKey(profileKey, episodeId))
    );
    if (!existing || existing.updatedAt !== expectedUpdatedAt) return;
  }
  await promisify(store.delete(storageKey(profileKey, episodeId)));
}

export async function updatePendingProgressFailure(
  db: IDBDatabase,
  profileKey: string,
  episodeId: string,
  error: string,
  expectedUpdatedAt?: number
): Promise<void> {
  const store = objectStore(txn(db, [PROGRESS_STORE], 'readwrite'), PROGRESS_STORE);
  const existing = await promisify<PendingProgressRecord | undefined>(
    store.get(storageKey(profileKey, episodeId))
  );
  if (!existing) return;
  if (expectedUpdatedAt !== undefined && existing.updatedAt !== expectedUpdatedAt) return;

  const updated: PendingProgressRecord = {
    ...existing,
    attemptCount: existing.attemptCount + 1,
    lastError: error,
  };
  await promisify(store.put(updated));
}

export async function getPendingProgressCount(
  db: IDBDatabase,
  profileKey: string
): Promise<number> {
  const store = objectStore(txn(db, [PROGRESS_STORE]), PROGRESS_STORE);
  return promisify(
    store
      .index('profileUpdatedAt')
      .count(IDBKeyRange.bound([profileKey, 0], [profileKey, Number.MAX_SAFE_INTEGER]))
  );
}

export async function reconcileOfflineMetadata(
  db: IDBDatabase,
  profileKey: string,
  missingIds: ReadonlySet<string>
): Promise<boolean> {
  const transaction = txn(db, [EPISODES_STORE, NOVELS_STORE], 'readwrite');
  const completed = transactionCompletion(transaction);
  void completed.catch(() => undefined);
  const episodeStore = objectStore(transaction, EPISODES_STORE);
  const novelStore = objectStore(transaction, NOVELS_STORE);
  const key = IDBKeyRange.only(profileKey);
  const [episodes, previousNovels] = await Promise.all([
    promisify<OfflineEpisodeRecord[]>(episodeStore.index('profileKey').getAll(key)),
    promisify<OfflineNovelRecord[]>(novelStore.index('profileKey').getAll(key)),
  ]);

  let changed = false;
  const novels = new Map<string, OfflineNovelRecord>();
  for (const episode of episodes) {
    if (missingIds.has(episode.episodeId)) {
      await promisify(episodeStore.delete(episode.storageKey));
      changed = true;
      continue;
    }
    const novel = novels.get(episode.novelId);
    if (novel) {
      if (!novel.titleJa && episode.novelTitleJa) novel.titleJa = episode.novelTitleJa;
      novel.titleKo ??= episode.novelTitleKo ?? null;
      novel.episodeCount++;
      novel.totalSizeBytes += episode.totalSizeBytes;
      novel.lastDownloadedAt = Math.max(novel.lastDownloadedAt, episode.downloadedAt);
    } else {
      novels.set(episode.novelId, {
        profileKey,
        storageKey: storageKey(profileKey, episode.novelId),
        novelId: episode.novelId,
        titleJa: episode.novelTitleJa ?? '',
        titleKo: episode.novelTitleKo ?? null,
        episodeCount: 1,
        totalSizeBytes: episode.totalSizeBytes,
        lastDownloadedAt: episode.downloadedAt,
      });
    }
  }

  for (const previous of previousNovels) {
    const current = novels.get(previous.novelId);
    if (!current) {
      await promisify(novelStore.delete(previous.storageKey));
      changed = true;
    } else if (
      current.episodeCount === previous.episodeCount &&
      current.totalSizeBytes === previous.totalSizeBytes &&
      current.lastDownloadedAt === previous.lastDownloadedAt
    ) {
      novels.delete(previous.novelId);
    }
  }
  for (const novel of novels.values()) {
    await promisify(novelStore.put(novel));
    changed = true;
  }
  await completed;
  return changed;
}

export async function deleteProfileOfflineData(db: IDBDatabase, profileKey: string): Promise<void> {
  const transaction = txn(db, [EPISODES_STORE, NOVELS_STORE, PROGRESS_STORE], 'readwrite');
  const completed = transactionCompletion(transaction);
  void completed.catch(() => undefined);

  const episodesStore = objectStore(transaction, EPISODES_STORE);
  const novelsStore = objectStore(transaction, NOVELS_STORE);
  const progressStore = objectStore(transaction, PROGRESS_STORE);

  const [episodeKeys, novelKeys, progressKeys] = await Promise.all([
    promisify<IDBValidKey[]>(
      episodesStore.index('profileKey').getAllKeys(IDBKeyRange.only(profileKey))
    ),
    promisify<IDBValidKey[]>(
      novelsStore.index('profileKey').getAllKeys(IDBKeyRange.only(profileKey))
    ),
    promisify<IDBValidKey[]>(
      progressStore
        .index('profileUpdatedAt')
        .getAllKeys(IDBKeyRange.bound([profileKey, 0], [profileKey, Number.MAX_SAFE_INTEGER]))
    ),
  ]);

  await Promise.all([
    ...episodeKeys.map((key) => promisify(episodesStore.delete(key))),
    ...novelKeys.map((key) => promisify(novelsStore.delete(key))),
    ...progressKeys.map((key) => promisify(progressStore.delete(key))),
  ]);

  await completed;
}
