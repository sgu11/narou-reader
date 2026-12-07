import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { getDb } from '@/lib/db/client';
import { listEpisodeQualityFlags } from '@/modules/catalog/infra/episode-list-translations';
import { episodeWorkRequestSchema } from '@/modules/translation/api/episode-work-schema';
import {
  EpisodeCollectionActive,
  previewEpisodeWork,
  startEpisodeWork,
} from '@/modules/translation/application/episode-work';
import { EpisodeWorkChanged } from '@/modules/translation/application/episode-work-selection';
import {
  ActiveTranslationSessionError,
  InvalidEpisodeWorkModel,
  NoUntranslatedEpisodesError,
} from '@/modules/translation/application/translation-sessions';

interface Context {
  params: Promise<{ novelId: string }>;
}

export async function GET(request: NextRequest, { params }: Context) {
  const { novelId } = await params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  const limited = await rateLimit(
    request,
    { limit: 60, windowSeconds: 60 },
    'episode-work-quality'
  );
  if (limited) return limited;
  try {
    return NextResponse.json(await listEpisodeQualityFlags(getDb(), novelId), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return apiError(error, 'Could not load episode quality flags');
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const { novelId } = await params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  const body = episodeWorkRequestSchema.safeParse(await request.json().catch(() => null));
  if (!body.success)
    return NextResponse.json({ error: 'Invalid episode work selection' }, { status: 400 });
  const { selection, expected } = body.data;
  const limited = await rateLimit(
    request,
    { limit: expected ? 12 : 90, windowSeconds: 60 },
    expected ? 'episode-work-submit' : 'episode-work-preview'
  );
  if (limited) return limited;

  try {
    if (expected) {
      const result = await startEpisodeWork(novelId, selection, expected);
      return NextResponse.json(result, { status: result.queued ? 202 : 200 });
    }
    const preview = await previewEpisodeWork(novelId, selection);
    return preview
      ? NextResponse.json(preview)
      : NextResponse.json({ error: 'Novel not found' }, { status: 404 });
  } catch (error) {
    if (error instanceof InvalidEpisodeWorkModel) {
      return NextResponse.json({ code: 'unsupported_model' }, { status: 400 });
    }
    if (error instanceof EpisodeWorkChanged || error instanceof NoUntranslatedEpisodesError) {
      return NextResponse.json({ code: 'plan_changed' }, { status: 409 });
    }
    if (
      error instanceof ActiveTranslationSessionError ||
      error instanceof EpisodeCollectionActive
    ) {
      return NextResponse.json({ code: 'active_work' }, { status: 409 });
    }
    return apiError(error, 'Episode work request failed');
  }
}
