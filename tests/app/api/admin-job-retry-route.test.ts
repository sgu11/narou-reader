import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  retryManualJob: vi.fn(),
  auditLog: vi.fn(),
  getClientIp: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("@/lib/auth/admin-guard", () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock("@/modules/jobs/application/retry-manual-job", () => ({
  retryManualJob: mocks.retryManualJob,
}));

vi.mock("@/lib/audit", () => ({
  auditLog: mocks.auditLog,
}));

vi.mock("@/lib/rate-limit", () => ({
  getClientIp: mocks.getClientIp,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.loggerError },
}));

import { POST } from "@/app/api/admin/jobs/[jobId]/retry/route";

const JOB_ID = "00000000-0000-0000-0000-000000000001";
const CTX = { params: Promise.resolve({ jobId: JOB_ID }) };

function makeRequest() {
  return new NextRequest(`http://localhost/api/admin/jobs/${JOB_ID}/retry`, {
    method: "POST",
    headers: { "user-agent": "vitest" },
  });
}

describe("POST /api/admin/jobs/[jobId]/retry", () => {
  beforeEach(() => {
    mocks.requireAdmin.mockReset();
    mocks.retryManualJob.mockReset();
    mocks.auditLog.mockReset();
    mocks.getClientIp.mockReset();
    mocks.loggerError.mockReset();
    mocks.requireAdmin.mockReturnValue(null);
    mocks.getClientIp.mockReturnValue("127.0.0.1");
  });

  it("requires admin authorization before inspecting a job", async () => {
    mocks.requireAdmin.mockReturnValue(
      NextResponse.json({ error: "Invalid admin API key" }, { status: 403 }),
    );

    const response = await POST(makeRequest(), CTX);

    expect(response.status).toBe(403);
    expect(mocks.retryManualJob).not.toHaveBeenCalled();
  });

  it("rejects malformed job IDs", async () => {
    const response = await POST(makeRequest(), {
      params: Promise.resolve({ jobId: "not-a-uuid" }),
    });

    expect(response.status).toBe(400);
    expect(mocks.retryManualJob).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: "not_found" }, 404],
    [{ kind: "conflict", reason: "not_manual_retry" }, 409],
  ])("fails closed for non-retryable sources", async (outcome, expectedStatus) => {
    mocks.retryManualJob.mockResolvedValue(outcome);

    const response = await POST(makeRequest(), CTX);

    expect(response.status).toBe(expectedStatus);
    expect(mocks.auditLog).not.toHaveBeenCalled();
  });

  it("accepts a new job and audits IDs/type without logging payload", async () => {
    mocks.retryManualJob.mockResolvedValue({
      kind: "queued",
      sourceJobId: JOB_ID,
      retryJobId: "00000000-0000-0000-0000-000000000099",
      jobType: "glossary.extract",
    });

    const response = await POST(makeRequest(), CTX);

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      jobId: "00000000-0000-0000-0000-000000000099",
      sourceJobId: JOB_ID,
      jobType: "glossary.extract",
      status: "queued",
    });
    expect(mocks.auditLog).toHaveBeenCalledWith(
      "admin.jobs.retry",
      { ip: "127.0.0.1", userAgent: "vitest" },
      {
        sourceJobId: JOB_ID,
        retryJobId: "00000000-0000-0000-0000-000000000099",
        jobType: "glossary.extract",
      },
    );
  });
});
