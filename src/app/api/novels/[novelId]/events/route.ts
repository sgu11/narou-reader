import { NextRequest } from "next/server";
import { isValidUuid } from "@/lib/validation";
import { isRedisConfigured } from "@/lib/redis/client";
import {
  novelEventChannel,
  subscribeToChannel,
} from "@/lib/redis/pubsub";

const HEARTBEAT_INTERVAL_MS = 15_000;

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ novelId: string }>;
}

/** SSE change events invalidate novel snapshots. Clients refetch the snapshot on receipt. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { novelId } = await ctx.params;
  if (!isValidUuid(novelId)) {
    return new Response("Invalid novel ID", { status: 400 });
  }

  if (!isRedisConfigured()) {
    return new Response("SSE requires Redis", { status: 503 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let cleanedUp = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => Promise<void>) | null = null;

      const cleanup = async () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (heartbeat !== null) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (unsubscribe !== null) {
          const u = unsubscribe;
          unsubscribe = null;
          await u();
        }
        try {
          controller.close();
        } catch {
        }
      };

      const send = (type: string, data: unknown) => {
        if (closed) return;
        const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
        try {
          controller.enqueue(encoder.encode(payload));
        } catch {
          closed = true;
          void cleanup();
        }
      };

      req.signal.addEventListener("abort", () => {
        void cleanup();
      });
      if (req.signal.aborted) {
        void cleanup();
        return;
      }

      const channel = novelEventChannel(novelId);
      try {
        unsubscribe = await subscribeToChannel(channel, (message) => {
          if (closed) return;
          try {
            const parsed = JSON.parse(message);
            const type = typeof parsed?.type === "string" ? parsed.type : "message";
            send(type, parsed);
          } catch {
          }
        });
      } catch {
        send("error", { message: "subscription-failed" });
        await cleanup();
        return;
      }

      if (cleanedUp) {
        const u = unsubscribe;
        unsubscribe = null;
        await u();
        return;
      }

      heartbeat = setInterval(() => {
        send("heartbeat", { at: new Date().toISOString() });
      }, HEARTBEAT_INTERVAL_MS);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
