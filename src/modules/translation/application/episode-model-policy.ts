import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { env } from '@/lib/env';
import { lockedEpisodeTranslationModel } from '../domain/provider-routing';

export async function getLockedEpisodeTranslationModel(
  novelId: string
): Promise<string | undefined> {
  const [novel] = await getDb()
    .select({ sourceSite: novels.sourceSite })
    .from(novels)
    .where(eq(novels.id, novelId))
    .limit(1);
  const locked = novel && lockedEpisodeTranslationModel(novel.sourceSite);
  if (locked && env.TRANSLATION_PROVIDER !== 'opencode-go') {
    throw new Error('Nocturne translation requires OpenCode Go on this instance');
  }
  return locked;
}
