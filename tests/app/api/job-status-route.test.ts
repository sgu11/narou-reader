import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getJobRun: vi.fn(),
  getJobOwnerUserId: vi.fn(),
  resolveUserId: vi.fn(),
}));

vi.mock("@/modules/jobs/application/job-runs", () => ({
  getJobRun: mocks.getJobRun,
  getJobOwnerUserId: mocks.getJobOwnerUserId,
}));

vi.mock("@/modules/identity/application/resolve-user-context", () => ({
  resolveUserId: mocks.resolveUserId,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { GET } from "@/app/api/jobs/[jobId]/route";

const JOB_ID = "550e8400-e29b-41d4-a716-446655440000";
const CTX = { params: Promise.resolve({ jobId: JOB_ID }) };

function job() {
  return {
    id: JOB_ID,
    jobType: "catalog.ingest-all",
    entityType: "novel",
    entityId: "550e8400-e29b-41d4-a716-446655440001",
    status: "completed",
    attemptCount: 1,
    payloadJson: {},
    resultJson: { stage: "done" },
    startedAt: new Date("2026-07-30T00:00:00.000Z"),
    completedAt: new Date("2026-07-30T00:00:01.000Z"),
    createdAt: new Date("2026-07-30T00:00:00.000Z"),
  };
}

describe("GET /api/jobs/[jobId] ownership", () => {
  beforeEach(() => {
    mocks.getJobRun.mockReset();
    mocks.getJobOwnerUserId.mockReset();
    mocks.resolveUserId.mockReset();
    mocks.getJobRun.mockResolvedValue(job());
    mocks.resolveUserId.mockResolvedValue("550e8400-e29b-41d4-a716-446655440099");
  });

  it("fails closed for an ownerless job", async () => {
    mocks.getJobOwnerUserId.mockReturnValue(null);

    const response = await GET(new Request(`http://localhost/api/jobs/${JOB_ID}`), CTX);

    expect(response.status).toBe(404);
  });

  it("returns a job only to its owning profile", async () => {
    mocks.getJobOwnerUserId.mockReturnValue("550e8400-e29b-41d4-a716-446655440099");

    const response = await GET(new Request(`http://localhost/api/jobs/${JOB_ID}`), CTX);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ id: JOB_ID, status: "completed" });
  });

  it("keeps explicitly system-owned maintenance jobs visible", async () => {
    mocks.getJobOwnerUserId.mockReturnValue("site");

    const response = await GET(new Request(`http://localhost/api/jobs/${JOB_ID}`), CTX);

    expect(response.status).toBe(200);
  });
});
