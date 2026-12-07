import { createRedisConnection, getRedisClient, isRedisConfigured } from "./client";
import { logger } from "@/lib/logger";

type Handler = (msg: string) => void;
type SubClient = Awaited<ReturnType<typeof createRedisConnection>>;

let sharedSub: SubClient | null = null;
let sharedSubPromise: Promise<SubClient> | null = null;
const handlersByChannel = new Map<string, Set<Handler>>();
const subscribedChannels = new Set<string>();
const subscribePromisesByChannel = new Map<string, Promise<void>>();
const unsubscribePromisesByChannel = new Map<string, Promise<void>>();

async function getSharedSub(): Promise<SubClient> {
  if (sharedSub) return sharedSub;
  if (!sharedSubPromise) {
    sharedSubPromise = createRedisConnection().then((client) => {
      sharedSub = client;
      return client;
    }).catch((err) => {
      sharedSubPromise = null;
      throw err;
    });
  }
  return sharedSubPromise;
}

export async function publishToChannel(
  channel: string,
  payload: unknown,
): Promise<void> {
  if (!isRedisConfigured()) return;
  try {
    const client = await getRedisClient();
    await client.publish(channel, JSON.stringify(payload));
  } catch (err) {
    logger.warn("Redis publish failed (non-fatal)", {
      channel,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function subscribeToChannel(
  channel: string,
  onMessage: Handler,
): Promise<() => Promise<void>> {
  const sub = await getSharedSub();

  let handlers = handlersByChannel.get(channel);
  if (!handlers) {
    handlers = new Set();
    handlersByChannel.set(channel, handlers);
  }

  const pendingUnsubscribe = unsubscribePromisesByChannel.get(channel);
  if (pendingUnsubscribe) {
    await pendingUnsubscribe;
  }

  let subscribePromise = subscribePromisesByChannel.get(channel);
  if (!subscribedChannels.has(channel) && !subscribePromise) {
    subscribePromise = sub
      .subscribe(channel, (message: string) => {
        const current = handlersByChannel.get(channel);
        if (!current) return;
        for (const h of current) {
          try {
            h(message);
          } catch (err) {
            logger.warn("Redis subscribe callback error", {
              channel,
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }
      })
      .then(() => {
        subscribedChannels.add(channel);
      })
      .catch((err) => {
        if (handlersByChannel.get(channel) === handlers) {
          handlersByChannel.delete(channel);
        }
        subscribedChannels.delete(channel);
        throw err;
      })
      .finally(() => {
        if (subscribePromisesByChannel.get(channel) === subscribePromise) {
          subscribePromisesByChannel.delete(channel);
        }
      });
    subscribePromisesByChannel.set(channel, subscribePromise);
  }

  if (subscribePromise) {
    await subscribePromise;
  }
  handlers.add(onMessage);

  let released = false;
  return async () => {
    if (released) return;
    released = true;
    const current = handlersByChannel.get(channel);
    if (!current) return;
    current.delete(onMessage);
    if (current.size === 0) {
      handlersByChannel.delete(channel);
      const unsubscribePromise = sub
        .unsubscribe(channel)
        .then(() => {
          subscribedChannels.delete(channel);
        })
        .catch(() => {
          // A lost Redis reply can leave UNSUBSCRIBE applied even when the client reports failure.
          subscribedChannels.delete(channel);
        })
        .finally(() => {
          if (unsubscribePromisesByChannel.get(channel) === unsubscribePromise) {
            unsubscribePromisesByChannel.delete(channel);
          }
        });
      unsubscribePromisesByChannel.set(channel, unsubscribePromise);
      await unsubscribePromise;
      if (handlersByChannel.get(channel) === current && current.size === 0) {
        handlersByChannel.delete(channel);
      }
    }
  };
}

export function episodeEventChannel(episodeId: string): string {
  return `shosetu:events:episode:${episodeId}`;
}

export function novelEventChannel(novelId: string): string {
  return `shosetu:events:novel:${novelId}`;
}
