import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiJson } from "@/lib/http/api-client";

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("apiJson", () => {
  it("does not send a JSON content-type header for GET requests", async () => {
    const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>) => {
      void args;
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    await apiJson("/api/example");

    const headers = fetchMock.mock.calls[0]?.[1]?.headers;
    expect(headers).toBeInstanceOf(Headers);
    expect((headers as Headers).has("content-type")).toBe(false);
  });

  it("sets a JSON content-type header for mutating requests", async () => {
    const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>) => {
      void args;
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    await apiJson("/api/example", { method: "POST", body: JSON.stringify({ ok: true }) });

    const headers = fetchMock.mock.calls[0]?.[1]?.headers;
    expect(headers).toBeInstanceOf(Headers);
    expect((headers as Headers).get("content-type")).toBe("application/json");
  });

  it("throws a descriptive error for invalid JSON success responses", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("<html>not json</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiJson("/api/example")).rejects.toThrow(
      "Invalid JSON response (status 200)",
    );
  });
});
