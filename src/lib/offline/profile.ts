export const GUEST_OFFLINE_PROFILE_KEY = 'guest';
export const OFFLINE_PROFILE_HEADER = 'X-Shosetu-Offline-Profile';
export const OFFLINE_PROFILE_READY_EVENT = 'offline-profile-ready';

const PROFILE_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let profileGeneration = 0;
let profileTransitionPending = false;

export interface OfflineProfileSnapshot {
  profileKey: string;
  generation: number;
}

export interface OfflineProfileAbortScope {
  signal: AbortSignal;
  dispose: () => void;
}

export function normalizeOfflineProfileKey(value: string | null | undefined): string {
  if (!value || !PROFILE_KEY_PATTERN.test(value)) {
    return GUEST_OFFLINE_PROFILE_KEY;
  }
  return value.toLowerCase();
}

export function getOfflineProfileKey(): string {
  if (typeof document === 'undefined') return GUEST_OFFLINE_PROFILE_KEY;
  return normalizeOfflineProfileKey(document.documentElement.dataset.offlineProfile);
}

export function beginOfflineProfileTransition(): void {
  profileGeneration += 1;
  profileTransitionPending = true;
}

export function markOfflineProfileReady(): void {
  profileGeneration += 1;
  profileTransitionPending = false;
}

/** Returns null until the refreshed document publishes its new profile key. */
export function captureOfflineProfileSnapshot(): OfflineProfileSnapshot | null {
  if (profileTransitionPending) return null;
  return {
    profileKey: getOfflineProfileKey(),
    generation: profileGeneration,
  };
}

export function isOfflineProfileSnapshotCurrent(snapshot: OfflineProfileSnapshot): boolean {
  return (
    !profileTransitionPending &&
    snapshot.generation === profileGeneration &&
    snapshot.profileKey === getOfflineProfileKey()
  );
}

/** Aborts at profile switch. Operations such as IndexedDB writes still need a generation check. */
export function createOfflineProfileAbortScope(
  snapshot: OfflineProfileSnapshot
): OfflineProfileAbortScope {
  const controller = new AbortController();
  if (!isOfflineProfileSnapshotCurrent(snapshot)) {
    controller.abort();
    return { signal: controller.signal, dispose: () => undefined };
  }

  if (typeof window === 'undefined') {
    return { signal: controller.signal, dispose: () => undefined };
  }

  const abort = () => controller.abort();
  const abortIfStale = () => {
    if (!isOfflineProfileSnapshotCurrent(snapshot)) controller.abort();
  };
  window.addEventListener('profile-changed', abort);
  window.addEventListener(OFFLINE_PROFILE_READY_EVENT, abortIfStale);

  return {
    signal: controller.signal,
    dispose: () => {
      window.removeEventListener('profile-changed', abort);
      window.removeEventListener(OFFLINE_PROFILE_READY_EVENT, abortIfStale);
    },
  };
}
