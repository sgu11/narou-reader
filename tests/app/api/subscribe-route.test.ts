import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  subscribeToNovel: vi.fn(),
  unsubscribeFromNovel: vi.fn(),
  rateLimit: vi.fn(),
  NovelNotFoundError: class extends Error {
    constructor() {
      super("Novel not found");
      this.name = "NovelNotFoundError";
    }
  },
}));

vi.mock("@/modules/library/application/subscribe", () => ({
  subscribeToNovel: mocks.subscribeToNovel,
  unsubscribeFromNovel: mocks.unsubscribeFromNovel,
  NovelNotFoundError: mocks.NovelNotFoundError,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: mocks.rateLimit,
}));

import { DELETE, POST } from "@/app/api/library/[novelId]/subscribe/route";
import { NextRequest } from "next/server";

const NOVEL_ID = "11111111-1111-4111-8111-111111111111";
const ctx = { params: Promise.resolve({ novelId: NOVEL_ID }) };

function request() {
  return new NextRequest(`http://localhost/api/library/${NOVEL_ID}/subscribe`, {
    method: "POST",
  });
}

describe("POST /api/library/:novelId/subscribe", () => {
  beforeEach(() => {
    mocks.subscribeToNovel.mockReset();
    mocks.rateLimit.mockReset();
    mocks.rateLimit.mockResolvedValue(null);
  });

  it("returns 201 for a new subscription and 200 for a re-subscribe", async () => {
    mocks.subscribeToNovel.mockResolvedValueOnce({ subscriptionId: "s-1", isNew: true });
    mocks.subscribeToNovel.mockResolvedValueOnce({ subscriptionId: "s-1", isNew: false });

    const created = await POST(request(), ctx);
    expect(created.status).toBe(201);

    const existing = await POST(request(), ctx);
    expect(existing.status).toBe(200);
  });

  it("returns 400 for an invalid novel id", async () => {
    const badCtx = { params: Promise.resolve({ novelId: "nope" }) };
    const response = await POST(request(), badCtx);
    expect(response.status).toBe(400);
    expect(mocks.subscribeToNovel).not.toHaveBeenCalled();
  });

  it("maps an unknown novel to 404", async () => {
    mocks.subscribeToNovel.mockRejectedValue(new mocks.NovelNotFoundError());
    const response = await POST(request(), ctx);
    expect(response.status).toBe(404);
  });

  it("maps unexpected failures to 500, not 400", async () => {
    mocks.subscribeToNovel.mockRejectedValue(new Error("db down"));
    const response = await POST(request(), ctx);
    expect(response.status).toBe(500);
  });

  it("honors the rate limit before mutating", async () => {
    mocks.rateLimit.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }),
    );
    const response = await POST(request(), ctx);
    expect(response.status).toBe(429);
    expect(mocks.subscribeToNovel).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/library/:novelId/subscribe", () => {
  beforeEach(() => {
    mocks.unsubscribeFromNovel.mockReset();
    mocks.rateLimit.mockReset();
    mocks.rateLimit.mockResolvedValue(null);
  });

  it("returns 404 when there is no active subscription", async () => {
    mocks.unsubscribeFromNovel.mockResolvedValue(false);
    const response = await DELETE(request(), ctx);
    expect(response.status).toBe(404);
  });

  it("returns ok when unsubscribed", async () => {
    mocks.unsubscribeFromNovel.mockResolvedValue(true);
    const response = await DELETE(request(), ctx);
    expect(response.status).toBe(200);
  });

  it("maps unexpected failures to 500", async () => {
    mocks.unsubscribeFromNovel.mockRejectedValue(new Error("db down"));
    const response = await DELETE(request(), ctx);
    expect(response.status).toBe(500);
  });
});
