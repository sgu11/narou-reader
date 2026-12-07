import { NextRequest, NextResponse } from "next/server";
import { auditLog } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { logger } from "@/lib/logger";
import { getClientIp } from "@/lib/rate-limit";
import { isValidUuid } from "@/lib/validation";
import { retryManualJob } from "@/modules/jobs/application/retry-manual-job";

interface Ctx {
  params: Promise<{ jobId: string }>;
}

/** Starts a new auditable run for an unsafe job that the reaper marked as failed. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  const { jobId } = await ctx.params;
  if (!isValidUuid(jobId)) {
    return NextResponse.json({ error: "Invalid job ID" }, { status: 400 });
  }

  try {
    const outcome = await retryManualJob(jobId);
    if (outcome.kind === "not_found") {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    if (outcome.kind === "conflict") {
      return NextResponse.json(
        { error: "Job is not eligible for manual retry" },
        { status: 409 },
      );
    }

    const clientIp = getClientIp(req);
    auditLog(
      "admin.jobs.retry",
      {
        ip: clientIp === "unknown" ? undefined : clientIp,
        userAgent: req.headers.get("user-agent") ?? undefined,
      },
      {
        sourceJobId: outcome.sourceJobId,
        retryJobId: outcome.retryJobId,
        jobType: outcome.jobType,
      },
    );

    return NextResponse.json(
      {
        jobId: outcome.retryJobId,
        sourceJobId: outcome.sourceJobId,
        jobType: outcome.jobType,
        status: "queued",
      },
      { status: 202 },
    );
  } catch (error) {
    logger.error("Failed to retry manual job", {
      route: "POST /api/admin/jobs/[jobId]/retry",
      jobId,
      error: error instanceof Error ? error.message : "Unknown error",
    });
    return NextResponse.json({ error: "Failed to retry job" }, { status: 500 });
  }
}
