import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { OFFLINE_PROFILE_HEADER } from '@/lib/offline/profile';
import { isValidUuid } from '@/lib/validation';
import {
  dismissContinueReading,
  ProgressProfileMismatchError,
} from '@/modules/library/application/update-progress';

export async function DELETE(req: Request, { params }: { params: Promise<{ novelId: string }> }) {
  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  try {
    await dismissContinueReading(novelId, req.headers.get(OFFLINE_PROFILE_HEADER));
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof ProgressProfileMismatchError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    logger.error('Failed to remove continue reading item', {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: 'Failed to remove continue reading item' }, { status: 500 });
  }
}
