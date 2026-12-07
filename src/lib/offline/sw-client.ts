import type { ServiceWorkerMessage, ServiceWorkerReply } from './types';

interface MessageOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

class ServiceWorkerClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceWorkerClientError';
  }
}

export function isServiceWorkerSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof window === 'undefined') return false;
  return 'serviceWorker' in navigator;
}

export async function setServiceWorkerOfflineProfile(profileKey: string): Promise<void> {
  if (!isServiceWorkerSupported()) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: 'SET_OFFLINE_PROFILE', profileKey });
  } catch {}
}

export async function clearServiceWorkerOfflineProfile(): Promise<void> {
  if (!isServiceWorkerSupported()) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: 'CLEAR_OFFLINE_PROFILE' });
  } catch {}
}

/** Rejects if registration has no active worker, or if the reply times out. */
export async function sendServiceWorkerMessage<
  TReply extends ServiceWorkerReply = ServiceWorkerReply,
>(message: ServiceWorkerMessage, options: MessageOptions = {}): Promise<TReply> {
  const { timeoutMs = 15_000, signal } = options;

  if (signal?.aborted) {
    throw new ServiceWorkerClientError('Service worker message aborted');
  }

  if (!isServiceWorkerSupported()) {
    throw new ServiceWorkerClientError('Service workers not supported in this environment');
  }

  // serviceWorker.ready may wait indefinitely when registration is blocked.
  let registration: ServiceWorkerRegistration | undefined;
  try {
    registration = await navigator.serviceWorker.getRegistration();
  } catch {
    throw new ServiceWorkerClientError('Service worker not ready');
  }

  if (signal?.aborted) {
    throw new ServiceWorkerClientError('Service worker message aborted');
  }

  const sw = registration?.active;
  if (!sw) {
    throw new ServiceWorkerClientError('No active service worker');
  }

  return new Promise<TReply>((resolve, reject) => {
    const channel = new MessageChannel();
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      channel.port1.close();
    };
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const resolveOnce = (reply: TReply) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(reply);
    };
    const onAbort = () => {
      rejectOnce(new ServiceWorkerClientError('Service worker message aborted'));
    };
    const timer = setTimeout(() => {
      rejectOnce(new ServiceWorkerClientError(`SW message timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    channel.port1.onmessage = (event: MessageEvent<ServiceWorkerReply>) => {
      resolveOnce(event.data as TReply);
    };

    channel.port1.onmessageerror = () => {
      rejectOnce(new ServiceWorkerClientError('SW message deserialization failed'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    sw.postMessage(message, [channel.port2]);
  });
}
