import { isValidUuid } from '@/lib/validation';
import { subscribeToNovelEvents } from '@/modules/v2/application/subscribe-novel-events';

export const dynamic = 'force-dynamic';

const HEARTBEAT_INTERVAL_MS = 15_000;
const encoder = new TextEncoder();

export function GET(request: Request) {
  const filter = new URL(request.url).searchParams.get('novelId');
  if (filter !== null && !isValidUuid(filter)) {
    return Response.json({ error: 'Invalid novel ID' }, { status: 400 });
  }
  const novelId = filter?.toLowerCase() ?? null;

  let cleanup: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        if (request.signal.aborted) {
          controller.close();
          return;
        }
        let closed = false;

        const abort = () => {
          cleanup?.();
          controller.close();
        };
        const send = (type: string, data: unknown) => {
          if (closed) return;
          if (controller.desiredSize === 0) {
            abort();
            return;
          }
          controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
        };

        send('ready', { novelId });
        const heartbeat = setInterval(() => {
          send('heartbeat', { at: new Date().toISOString() });
        }, HEARTBEAT_INTERVAL_MS);

        const disconnect = subscribeToNovelEvents(novelId, (message) => {
          let event: { type?: unknown } | null;
          try {
            event = JSON.parse(message);
          } catch {
            return;
          }
          if (typeof event?.type === 'string' && /^[\w.-]+$/.test(event.type)) {
            send(event.type, event);
          }
        });
        cleanup = () => {
          closed = true;
          clearInterval(heartbeat);
          request.signal.removeEventListener('abort', abort);
          disconnect?.();
        };
        request.signal.addEventListener('abort', abort, { once: true });
      },
      cancel() {
        cleanup?.();
      },
    },
    { highWaterMark: 32 }
  );

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
}
