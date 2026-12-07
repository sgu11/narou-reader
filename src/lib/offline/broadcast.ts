export const OFFLINE_BROADCAST_CHANNEL = 'shosetu-offline';
export const OFFLINE_DOWNLOADS_CHANGED_EVENT = 'offline-downloads-changed';

export const OFFLINE_TAB_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

let bridgeAttached = false;

export function ensureOfflineBroadcastBridge(): void {
  if (bridgeAttached || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return;
  }
  bridgeAttached = true;
  try {
    const channel = new BroadcastChannel(OFFLINE_BROADCAST_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'downloads-changed' && event.data?.senderId !== OFFLINE_TAB_ID) {
        window.dispatchEvent(new CustomEvent(OFFLINE_DOWNLOADS_CHANGED_EVENT));
      }
    };
  } catch {}
}

export function broadcastOfflineChange(): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(OFFLINE_DOWNLOADS_CHANGED_EVENT));
    }
  } catch {}
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(OFFLINE_BROADCAST_CHANNEL);
      channel.postMessage({ type: 'downloads-changed', senderId: OFFLINE_TAB_ID });
      channel.close();
    }
  } catch {}
}
