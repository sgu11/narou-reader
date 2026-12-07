import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getLatestNovelJobForUser: vi.fn(),
  resolveUserId: vi.fn(),
}));

vi.mock("@/modules/jobs/application/job-runs", () => ({
  getLatestNovelJobForUser: mocks.getLatestNovelJobForUser,
}));

vi.mock("@/modules/identity/application/resolve-user-context", () => ({
  resolveUserId: mocks.resolveUserId,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { GET } from "@/app/api/novels/[novelId]/jobs/current/route";

const NOVEL_ID = "00000000-0000-0000-0000-000000000123";
const PROFILE_A = "00000000-0000-0000-0000-0000000000a1";
const PROFILE_B = "00000000-0000-0000-0000-0000000000b2";
const CTX = { params: Promise.resolve({ novelId: NOVEL_ID }) };

describe("GET /api/novels/[novelId]/jobs/current ownership", () => {
  beforeEach(() => {
    mocks.getLatestNovelJobForUser.mockReset();
    mocks.resolveUserId.mockReset();
  });

  it("returns profile A's active job without leaking it to profile B", async () => {
    mocks.getLatestNovelJobForUser.mockImplementation(async ({ userId }) => (
      userId === PROFILE_A
        ? { id: "job-a", jobType: "translation.bulk-translate-all", status: "running" }
        : null
    ));

    mocks.resolveUserId.mockResolvedValue(PROFILE_A);
    const profileAResponse = await GET(new Request("http://localhost"), CTX);
    await expect(profileAResponse.json()).resolves.toEqual({
      job: { id: "job-a", jobType: "translation.bulk-translate-all", status: "running" },
    });

    mocks.resolveUserId.mockResolvedValue(PROFILE_B);
    const profileBResponse = await GET(new Request("http://localhost"), CTX);
    await expect(profileBResponse.json()).resolves.toEqual({ job: null });

    expect(mocks.getLatestNovelJobForUser).toHaveBeenNthCalledWith(1, {
      novelId: NOVEL_ID,
      userId: PROFILE_A,
      includeSystemOwner: true,
    });
    expect(mocks.getLatestNovelJobForUser).toHaveBeenNthCalledWith(2, {
      novelId: NOVEL_ID,
      userId: PROFILE_B,
      includeSystemOwner: true,
    });
  });

  it("keeps explicitly system-owned jobs visible to the current profile", async () => {
    mocks.resolveUserId.mockResolvedValue(PROFILE_B);
    mocks.getLatestNovelJobForUser.mockResolvedValue({
      id: "system-ingest",
      jobType: "catalog.ingest-all",
      status: "queued",
    });

    const response = await GET(new Request("http://localhost"), CTX);

    await expect(response.json()).resolves.toMatchObject({
      job: { id: "system-ingest", jobType: "catalog.ingest-all" },
    });
  });
});
