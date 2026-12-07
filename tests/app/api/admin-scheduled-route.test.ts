import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  enqueue: vi.fn(),
  getJobQueue: vi.fn(),
}));

vi.mock("@/lib/auth/admin-guard", () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock("@/modules/jobs/application/job-queue", () => ({
  getJobQueue: mocks.getJobQueue,
}));

import { POST } from "@/app/api/admin/scheduled/route";

describe("POST /api/admin/scheduled", () => {
  beforeEach(() => {
    mocks.requireAdmin.mockReset();
    mocks.enqueue.mockReset();
    mocks.getJobQueue.mockReset();
    mocks.requireAdmin.mockReturnValue(null);
    mocks.getJobQueue.mockReturnValue({ enqueue: mocks.enqueue });
    mocks.enqueue.mockResolvedValue({ id: "550e8400-e29b-41d4-a716-446655440000" });
  });

  it.each([
    ["metadata-refresh", "catalog.metadata-refresh"],
    ["daily-auto-sync", "catalog.auto-sync"],
    ["maintenance-prune", "maintenance.prune"],
  ])("marks %s as a visible system-owned job", async (task, kind) => {
    const response = await POST(new NextRequest(
      `http://localhost/api/admin/scheduled?task=${task}`,
      { method: "POST" },
    ));

    expect(response.status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      kind,
      expect.objectContaining({ triggeredBy: "schedule", ownerUserId: "site" }),
    );
  });
});
