import { NextRequest, NextResponse } from 'next/server';
import { getTranslationStatus } from '@/modules/translation/application/get-translation-status';
import {
  getTranslationAttempt,
  getTranslationResult,
} from '@/modules/translation/application/get-translation-attempt';
import { logger } from '@/lib/logger';
import { isValidUuid } from '@/lib/validation';

interface Ctx {
  params: Promise<{ episodeId: string }>;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { episodeId } = await ctx.params;
    if (!isValidUuid(episodeId)) {
      return NextResponse.json({ error: 'Invalid episode ID' }, { status: 400 });
    }
    const translationId = req.nextUrl.searchParams.get('translationId');
    if (translationId !== null) {
      if (!isValidUuid(translationId)) {
        return NextResponse.json({ error: 'Invalid translation ID' }, { status: 400 });
      }
      const record =
        req.nextUrl.searchParams.get('includeText') === '1'
          ? await getTranslationResult(episodeId, translationId)
          : await getTranslationAttempt(episodeId, translationId);
      const headers = { 'Cache-Control': 'private, no-store' };
      return record
        ? NextResponse.json(record, { headers })
        : NextResponse.json({ error: 'Translation not found' }, { status: 404, headers });
    }
    const status = await getTranslationStatus(episodeId);
    return NextResponse.json(status);
  } catch (err) {
    logger.error('Failed to get translation status', {
      err: err instanceof Error ? err.message : String(err),
      route: 'GET /api/translations/episodes/:episodeId/status',
    });
    return NextResponse.json({ error: 'Failed to get translation status' }, { status: 500 });
  }
}
