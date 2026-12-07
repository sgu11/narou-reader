import { NextRequest, NextResponse } from 'next/server';
import {
  requestTranslation,
  requestMissingTranslation,
  requestReviewedTranslation,
  TranslationEpisodeNotFoundError,
  EpisodeAlreadyScheduledError,
  TranslationToReplaceNotFoundError,
} from '@/modules/translation/application/request-translation';
import { rateLimit } from '@/lib/rate-limit';
import { apiError } from '@/lib/api-error';
import { logger } from '@/lib/logger';
import { isValidUuid } from '@/lib/validation';

interface Ctx {
  params: Promise<{ episodeId: string }>;
}

const RATE_LIMIT = { limit: 10, windowSeconds: 60 };

export async function POST(req: NextRequest, ctx: Ctx) {
  const limited = await rateLimit(req, RATE_LIMIT, 'translate');
  if (limited) return limited;

  try {
    const { episodeId } = await ctx.params;
    if (!isValidUuid(episodeId)) {
      return NextResponse.json({ error: 'Invalid episode ID' }, { status: 400 });
    }
    const body: {
      modelName?: unknown;
      replacesTranslationId?: unknown;
      onlyIfMissing?: boolean;
      correction?: boolean;
    } | null = await req.json().catch(() => null);
    const modelOverride =
      typeof body?.modelName === 'string' && body.modelName && body.modelName.length <= 200
        ? body.modelName
        : undefined;
    const replacesTranslationId = body?.replacesTranslationId;
    if (
      replacesTranslationId !== undefined &&
      (typeof replacesTranslationId !== 'string' || !isValidUuid(replacesTranslationId))
    ) {
      return NextResponse.json({ error: 'Invalid replacement translation ID' }, { status: 400 });
    }
    const result =
      body?.onlyIfMissing === true
        ? await requestMissingTranslation(episodeId)
        : body?.correction === true && replacesTranslationId
          ? await requestReviewedTranslation(episodeId, modelOverride, replacesTranslationId)
          : await requestTranslation(episodeId, modelOverride, undefined, replacesTranslationId);
    return NextResponse.json(result, { status: 202 });
  } catch (err) {
    if (err instanceof EpisodeAlreadyScheduledError)
      return NextResponse.json(
        { code: 'already_scheduled', error: 'Episode is already in a translation session' },
        { status: 409 }
      );
    if (
      err instanceof TranslationEpisodeNotFoundError ||
      err instanceof TranslationToReplaceNotFoundError
    ) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    logger.error('Translation request failed', {
      err: err instanceof Error ? err.message : String(err),
      route: 'POST /api/translations/episodes/:episodeId/request',
    });
    return apiError(err, 'Translation request failed');
  }
}
