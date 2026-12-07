import postgres from 'postgres';
import { createClient } from 'redis';
import { env } from '@/lib/env';

async function checkDatabase(): Promise<boolean> {
  const client = postgres(env.DATABASE_URL, {
    max: 1,
    connect_timeout: 2,
    connection: { statement_timeout: 2000 },
  });
  try {
    await client`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await client.end({ timeout: 1 });
  }
}

async function checkRedis(): Promise<boolean | null> {
  if (!env.REDIS_URL) return null;
  const client = createClient({
    url: env.REDIS_URL,
    socket: { connectTimeout: 2000, reconnectStrategy: false },
  });
  client.on('error', () => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await client.connect();
        return (await client.ping()) === 'PONG';
      })(),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 2000);
        timer.unref();
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    if (client.isOpen) client.destroy();
  }
}

export async function checkReadiness() {
  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
  return {
    ok: database && redis !== false,
    database,
    redis: redis === null ? 'not-configured' : redis,
  };
}
