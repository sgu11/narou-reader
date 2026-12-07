import { NextRequest, NextResponse } from 'next/server';
import { getReaderPayload } from '@/modules/reader/application/get-reader-payload';
import { GUEST_OFFLINE_PROFILE_KEY, OFFLINE_PROFILE_HEADER } from '@/lib/offline/profile';
import { resolveUserContext } from '@/modules/identity/application/resolve-user-context';
import { isValidUuid } from '@/lib/validation';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ episodeId: string }> }
) {
  const { episodeId } = await params;
  if (!isValidUuid(episodeId)) {
    return NextResponse.json({ error: 'Invalid episode ID' }, { status: 400 });
  }

  const { userId, authStrategy } = await resolveUserContext();
  const payload = await getReaderPayload(
    episodeId,
    undefined,
    request.nextUrl.searchParams.get('primary') ?? undefined,
    userId,
    request.nextUrl.searchParams.get('snapshot') === 'original'
  );
  if (!payload) {
    return NextResponse.json({ error: 'Episode not found' }, { status: 404 });
  }

  const profileKey = authStrategy === 'profile' ? userId : GUEST_OFFLINE_PROFILE_KEY;
  return NextResponse.json(payload, { headers: { [OFFLINE_PROFILE_HEADER]: profileKey } });
}
