import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin-guard';
import { apiError } from '@/lib/api-error';
import { getJobQueue } from '@/modules/jobs/application/job-queue';
import { SYSTEM_OWNER_USER_ID } from '@/modules/translation/domain/constants';
import type {
  AutoSyncPayload,
  MaintenancePrunePayload,
  MetadataRefreshPayload,
} from '@/modules/jobs/application/job-handlers';
import type { JobKind } from '@/modules/jobs/domain/job-kind';

const ALLOWED_TASKS: Record<string, { kind: JobKind; payload: () => unknown }> = {
  'metadata-refresh': {
    kind: 'catalog.metadata-refresh',
    payload: (): MetadataRefreshPayload => ({
      triggeredBy: 'schedule',
      ownerUserId: SYSTEM_OWNER_USER_ID,
    }),
  },
  'daily-auto-sync': {
    kind: 'catalog.auto-sync',
    payload: (): AutoSyncPayload => ({
      triggeredBy: 'schedule',
      ownerUserId: SYSTEM_OWNER_USER_ID,
    }),
  },
  'maintenance-prune': {
    kind: 'maintenance.prune',
    payload: (): MaintenancePrunePayload => ({
      triggeredBy: 'schedule',
      ownerUserId: SYSTEM_OWNER_USER_ID,
    }),
  },
};

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  const task = req.nextUrl.searchParams.get('task');
  if (!task || !ALLOWED_TASKS[task]) {
    return NextResponse.json(
      { error: `Unknown task. Available: ${Object.keys(ALLOWED_TASKS).join(', ')}` },
      { status: 400 }
    );
  }

  const { kind, payload } = ALLOWED_TASKS[task];
  const queue = getJobQueue();
  try {
    const job = await queue.enqueue(kind, payload());
    return NextResponse.json({ jobId: job.id, kind, status: 'queued' });
  } catch (err) {
    return apiError(err, 'Failed to enqueue scheduled task');
  }
}

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  return NextResponse.json({
    tasks: Object.entries(ALLOWED_TASKS).map(([name, { kind }]) => ({
      name,
      kind,
    })),
  });
}
