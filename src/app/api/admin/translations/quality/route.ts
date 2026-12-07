import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin-guard';
import { logger } from '@/lib/logger';
import { listTranslationsWithWarnings } from '@/modules/admin/application/services';
import { parseLimitParam } from '@/lib/query-params';

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  try {
    const limit = parseLimitParam(req.nextUrl.searchParams.get('limit'), 50, 100);

    const result = await listTranslationsWithWarnings(limit);
    return NextResponse.json(result);
  } catch (err) {
    logger.error('Failed to fetch quality warnings', {
      err: err instanceof Error ? err.message : String(err),
      route: 'GET /api/admin/translations/quality',
    });
    return NextResponse.json({ error: 'Failed to fetch quality warnings' }, { status: 500 });
  }
}
