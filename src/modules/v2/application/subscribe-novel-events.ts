import { createClient } from 'redis';
import { env } from '@/lib/env';
import { isRedisConfigured } from '@/lib/redis/client';
import { novelEventChannel } from '@/lib/redis/pubsub';

export function subscribeToNovelEvents(
  novelId: string | null,
  onMessage: (message: string) => void
) {
  if (!isRedisConfigured()) return;

  const client = createClient({
    url: env.REDIS_URL,
    socket: {
      connectTimeout: 3_000,
      reconnectStrategy: (retries) => (retries < 5 ? 100 * 2 ** retries : false),
    },
  });
  // The SSE connection can keep sending heartbeats through a Redis outage.
  client.on('error', () => {});
  const disconnect = () => {
    if (client.isOpen) client.destroy();
  };

  void client
    .connect()
    .then(async () => {
      if (!client.isOpen) return;
      if (novelId) await client.subscribe(novelEventChannel(novelId), onMessage);
      else await client.pSubscribe(novelEventChannel('*'), onMessage);
    })
    .catch(disconnect);

  return disconnect;
}
