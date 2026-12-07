export function withOfflineDownloadLock<T>(profileKey: string, run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request(`shosetu:offline-metadata:${profileKey}`, run) : run();
}
