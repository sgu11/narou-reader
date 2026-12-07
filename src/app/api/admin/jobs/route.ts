import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin-guard';
import { logger } from '@/lib/logger';
import { listJobs } from '@/modules/admin/application/services';
import { parseLimitParam } from '@/lib/query-params';

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  try {
    const { searchParams } = req.nextUrl;
    const status = searchParams.get('status');
    const limit = parseLimitParam(searchParams.get('limit'), 50, 100);

    const result = await listJobs(status, limit);
    return NextResponse.json(result);
  } catch (err) {
    logger.error('Failed to fetch jobs', {
      err: err instanceof Error ? err.message : String(err),
      route: 'GET /api/admin/jobs',
    });
    return NextResponse.json({ error: 'Failed to fetch jobs' }, { status: 500 });
  }
}
