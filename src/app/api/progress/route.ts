import { NextResponse } from 'next/server';
import { updateProgressInputSchema } from '@/modules/library/api/schemas';
import { OFFLINE_PROFILE_HEADER } from '@/lib/offline/profile';
import { logger } from '@/lib/logger';
import {
  EpisodeNotFoundError,
  ProgressProfileMismatchError,
  updateReadingProgress,
} from '@/modules/library/application/update-progress';

/** Offline replay retains progress on profile conflicts and 5xx. Permanent input failures can be discarded. */
export async function PUT(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  try {
    const parsed = updateProgressInputSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid input', details: parsed.error.issues },
        { status: 400 }
      );
    }

    await updateReadingProgress(parsed.data, req.headers.get(OFFLINE_PROFILE_HEADER));
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ProgressProfileMismatchError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof EpisodeNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    logger.error('Failed to update progress', {
      err: err instanceof Error ? err.message : String(err),
      route: 'PUT /api/progress',
    });
    return NextResponse.json({ error: 'Failed to update progress' }, { status: 500 });
  }
}
