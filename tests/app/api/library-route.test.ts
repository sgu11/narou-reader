import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getLibrary: vi.fn(),
}));

vi.mock("@/modules/library/application/get-library", () => ({
  DEFAULT_LIBRARY_PAGE_SIZE: 48,
  MAX_LIBRARY_PAGE_SIZE: 100,
  getLibrary: mocks.getLibrary,
  isLibraryFilter: (value: string) => ["all", "reading", "new", "completed", "pending"].includes(value),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { GET } from "@/app/api/library/route";

const emptyLibrary = {
  items: [],
  totalCount: 0,
  nextOffset: null,
};

describe("GET /api/library query contract", () => {
  beforeEach(() => {
    mocks.getLibrary.mockReset();
    mocks.getLibrary.mockResolvedValue(emptyLibrary);
  });

  it("forwards the selected filter and requested filter counts", async () => {
    const response = await GET(new Request(
      "http://localhost/api/library?limit=12&offset=24&filter=reading&includeFilterCounts=true",
    ));

    expect(response.status).toBe(200);
    expect(mocks.getLibrary).toHaveBeenCalledWith({
      limit: 12,
      offset: 24,
      filter: "reading",
      includeFilterCounts: true,
    });
  });

  it("uses the all filter without counts by default", async () => {
    const response = await GET(new Request("http://localhost/api/library"));

    expect(response.status).toBe(200);
    expect(mocks.getLibrary).toHaveBeenCalledWith({
      limit: 48,
      offset: 0,
      filter: "all",
      includeFilterCounts: false,
    });
  });

  it("rejects an invalid filter instead of falling back to all", async () => {
    const response = await GET(new Request("http://localhost/api/library?filter=everything"));

    expect(response.status).toBe(400);
    expect(mocks.getLibrary).not.toHaveBeenCalled();
  });

  it("rejects a malformed includeFilterCounts flag", async () => {
    const response = await GET(new Request(
      "http://localhost/api/library?includeFilterCounts=1",
    ));

    expect(response.status).toBe(400);
    expect(mocks.getLibrary).not.toHaveBeenCalled();
  });
});
