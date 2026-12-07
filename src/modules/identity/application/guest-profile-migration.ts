import { eq, lt } from 'drizzle-orm';
import { getDefaultUserId } from '@/lib/auth/default-user';
import type { DatabaseTransaction } from '@/lib/db/client';
import { readerPreferences, readingProgress, users } from '@/lib/db/schema';

const DEFAULT_UI_LOCALE = 'ko';
const DEFAULT_READER_LANGUAGE = 'ja';
const DEFAULT_THEME = 'system';

function targetLooksDefault(targetUser: {
  preferredUiLocale: 'en' | 'ko';
  preferredReaderLanguage: 'ja' | 'ko';
  theme: 'light' | 'dark' | 'system';
}) {
  return (
    targetUser.preferredUiLocale === DEFAULT_UI_LOCALE &&
    targetUser.preferredReaderLanguage === DEFAULT_READER_LANGUAGE &&
    targetUser.theme === DEFAULT_THEME
  );
}

export async function migrateGuestStateToProfile(
  tx: DatabaseTransaction,
  targetUserId: string,
  isNewProfile: boolean
): Promise<boolean> {
  const guestUserId = getDefaultUserId();
  if (targetUserId === guestUserId) return false;

  const [guestUser] = await tx
    .select({
      preferredUiLocale: users.preferredUiLocale,
      preferredReaderLanguage: users.preferredReaderLanguage,
      theme: users.theme,
    })
    .from(users)
    .where(eq(users.id, guestUserId))
    .for('no key update');

  const [targetUser] = await tx
    .select({
      preferredUiLocale: users.preferredUiLocale,
      preferredReaderLanguage: users.preferredReaderLanguage,
      theme: users.theme,
    })
    .from(users)
    .where(eq(users.id, targetUserId))
    .for('no key update');

  if (!targetUser) return false;
  if (!guestUser) return true;

  if (isNewProfile || targetLooksDefault(targetUser)) {
    await tx
      .update(users)
      .set({
        preferredUiLocale: guestUser.preferredUiLocale,
        preferredReaderLanguage: guestUser.preferredReaderLanguage,
        theme: guestUser.theme,
        updatedAt: new Date(),
      })
      .where(eq(users.id, targetUserId));
  }

  await tx
    .update(users)
    .set({
      preferredUiLocale: DEFAULT_UI_LOCALE,
      preferredReaderLanguage: DEFAULT_READER_LANGUAGE,
      theme: DEFAULT_THEME,
      updatedAt: new Date(),
    })
    .where(eq(users.id, guestUserId));

  const [guestReaderPrefs] = await tx
    .select()
    .from(readerPreferences)
    .where(eq(readerPreferences.userId, guestUserId))
    .for('update');

  if (guestReaderPrefs) {
    await tx
      .insert(readerPreferences)
      .values({
        userId: targetUserId,
        fontSize: guestReaderPrefs.fontSize,
        lineHeight: guestReaderPrefs.lineHeight,
        contentWidth: guestReaderPrefs.contentWidth,
        fontFamily: guestReaderPrefs.fontFamily,
        fontWeight: guestReaderPrefs.fontWeight,
        themeOverride: guestReaderPrefs.themeOverride,
      })
      .onConflictDoNothing({ target: readerPreferences.userId });

    await tx.delete(readerPreferences).where(eq(readerPreferences.id, guestReaderPrefs.id));
  }

  const guestProgressRows = await tx
    .select()
    .from(readingProgress)
    .where(eq(readingProgress.userId, guestUserId))
    .for('update');

  for (const progress of guestProgressRows) {
    const position = {
      currentEpisodeId: progress.currentEpisodeId,
      currentLanguage: progress.currentLanguage,
      scrollAnchor: progress.scrollAnchor,
      progressPercent: progress.progressPercent,
      lastReadAt: progress.lastReadAt,
    };
    await tx
      .insert(readingProgress)
      .values({
        userId: targetUserId,
        novelId: progress.novelId,
        ...position,
      })
      .onConflictDoUpdate({
        target: [readingProgress.userId, readingProgress.novelId],
        set: { ...position, updatedAt: new Date() },
        setWhere: lt(readingProgress.lastReadAt, progress.lastReadAt),
      });

    await tx.delete(readingProgress).where(eq(readingProgress.id, progress.id));
  }
  return true;
}
