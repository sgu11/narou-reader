import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { renameProfileInputSchema } from '@/modules/identity/api/schemas';
import {
  deleteProfile,
  ProfileNotFoundError,
  renameProfile,
} from '@/modules/identity/application/profiles';

interface Ctx {
  params: Promise<{ profileId: string }>;
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const limited = await rateLimit(request, { limit: 20, windowSeconds: 60 }, 'profile-update');
  if (limited) return limited;

  const { profileId } = await params;
  if (!isValidUuid(profileId)) {
    return NextResponse.json({ error: 'Invalid profile ID' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = renameProfileInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const profile = await renameProfile({
      profileId,
      displayName: parsed.data.displayName,
    });
    return NextResponse.json(profile);
  } catch (err) {
    if (err instanceof ProfileNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return apiError(err, 'Profile update failed');
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const limited = await rateLimit(request, { limit: 10, windowSeconds: 60 }, 'profile-delete');
  if (limited) return limited;

  const { profileId } = await params;
  if (!isValidUuid(profileId)) {
    return NextResponse.json({ error: 'Invalid profile ID' }, { status: 400 });
  }

  try {
    const result = await deleteProfile(profileId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof ProfileNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return apiError(err, 'Profile deletion failed');
  }
}
