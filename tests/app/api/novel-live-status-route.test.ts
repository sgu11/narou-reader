import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getNovelLiveStatus: vi.fn(),
  rateLimit: vi.fn(),
  resolveUserId: vi.fn(),
}));

vi.mock("@/modules/catalog/application/get-novel-live-status", () => ({
  getNovelLiveStatus: mocks.getNovelLiveStatus,
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: mocks.rateLimit,
}));

vi.mock("@/modules/identity/application/resolve-user-context", () => ({
  resolveUserId: mocks.resolveUserId,
}));

import { GET } from "@/app/api/novels/[novelId]/live-status/route";

const NOVEL_ID = "00000000-0000-0000-0000-000000000123";
const PROFILE_A = "00000000-0000-0000-0000-0000000000a1";
const PROFILE_B = "00000000-0000-0000-0000-0000000000b2";
const CTX = { params: Promise.resolve({ novelId: NOVEL_ID }) };

describe("GET /api/novels/[novelId]/live-status ownership", () => {
  beforeEach(() => {
    mocks.getNovelLiveStatus.mockReset();
    mocks.rateLimit.mockReset();
    mocks.resolveUserId.mockReset();
    mocks.rateLimit.mockResolvedValue(null);
    mocks.getNovelLiveStatus.mockResolvedValue({
      job: null,
      episodes: [],
      totalCount: 0,
      statusOverview: {},
    });
  });

  it("passes each resolved profile to the latest-job lookup boundary", async () => {
    mocks.resolveUserId.mockResolvedValueOnce(PROFILE_A).mockResolvedValueOnce(PROFILE_B);
    const request = new NextRequest(`http://localhost/api/novels/${NOVEL_ID}/live-status`);

    const profileAResponse = await GET(request, CTX);
    const profileBResponse = await GET(request, CTX);

    expect(profileAResponse.status).toBe(200);
    expect(profileBResponse.status).toBe(200);
    expect(mocks.getNovelLiveStatus).toHaveBeenNthCalledWith(1, NOVEL_ID, PROFILE_A);
    expect(mocks.getNovelLiveStatus).toHaveBeenNthCalledWith(2, NOVEL_ID, PROFILE_B);
  });
});
