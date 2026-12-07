import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { users, readerPreferences } from '@/lib/db/schema';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';

const READ_LIMIT = { limit: 30, windowSeconds: 60 };
const WRITE_LIMIT = { limit: 20, windowSeconds: 60 };

export async function GET(req: NextRequest) {
  const limited = await rateLimit(req, READ_LIMIT, 'settings-r');
  if (limited) return limited;
  try {
    const userId = await resolveUserId();
    const db = getDb();

    const [user] = await db
      .select({
        preferredUiLocale: users.preferredUiLocale,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const [prefs] = await db
      .select({ adultContentEnabled: readerPreferences.adultContentEnabled })
      .from(readerPreferences)
      .where(eq(readerPreferences.userId, userId))
      .limit(1);

    return NextResponse.json({
      locale: user?.preferredUiLocale ?? 'ko',
      adultContentEnabled: prefs?.adultContentEnabled ?? true,
    });
  } catch (err) {
    logger.error('Failed to fetch settings', {
      err: err instanceof Error ? err.message : String(err),
      route: 'GET /api/settings',
    });
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const limited = await rateLimit(req, WRITE_LIMIT, 'settings-w');
  if (limited) return limited;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const body = rawBody as {
    locale?: unknown;
    adultContentEnabled?: unknown;
  };

  try {
    const userId = await resolveUserId();
    const db = getDb();

    const { locale, adultContentEnabled } = body;

    const invalid: string[] = [];
    if (locale !== undefined && locale !== 'en' && locale !== 'ko') {
      invalid.push('locale');
    }
    if (adultContentEnabled !== undefined && typeof adultContentEnabled !== 'boolean') {
      invalid.push('adultContentEnabled');
    }
    if (invalid.length > 0) {
      return NextResponse.json(
        { error: 'Validation failed', invalidFields: invalid },
        { status: 400 }
      );
    }

    if (locale === 'en' || locale === 'ko') {
      await db
        .update(users)
        .set({ preferredUiLocale: locale, updatedAt: new Date() })
        .where(eq(users.id, userId));
    }

    if (typeof adultContentEnabled === 'boolean') {
      await db
        .insert(readerPreferences)
        .values({ userId, adultContentEnabled })
        .onConflictDoUpdate({
          target: readerPreferences.userId,
          set: { adultContentEnabled, updatedAt: new Date() },
        });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    logger.error('Failed to update settings', {
      err: err instanceof Error ? err.message : String(err),
      route: 'PUT /api/settings',
    });
    return NextResponse.json({ error: 'Failed to update settings' }, { status: 500 });
  }
}
