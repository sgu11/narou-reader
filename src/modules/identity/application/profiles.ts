import { randomUUID } from 'crypto';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { eq, ne } from 'drizzle-orm';
import { getDefaultUserId } from '@/lib/auth/default-user';
import { getDb } from '@/lib/db/client';
import { users } from '@/lib/db/schema';
import type { Locale } from '@/lib/i18n/dictionaries';
import type { UserContext } from '../domain/user-context';
import {
  clearActiveProfileId,
  getActiveProfileId,
  setActiveProfileId,
} from '../infra/active-profile-cookie';
import { migrateGuestStateToProfile } from './guest-profile-migration';

function createProfileEmail(displayName: string): string {
  const slug =
    displayName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'profile';

  return `${slug}-${randomUUID()}@profiles.local`;
}

export interface ProfileSummary {
  id: string;
  displayName: string;
  createdAt: string;
  isActive: boolean;
}

export async function listProfiles(): Promise<{
  activeProfileId: string | null;
  profiles: ProfileSummary[];
}> {
  const db = getDb();
  const defaultUserId = getDefaultUserId();
  const activeProfileId = await getActiveProfileId();

  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(ne(users.id, defaultUserId));

  const profiles = rows
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((row) => ({
      id: row.id,
      displayName: row.displayName ?? 'Unnamed profile',
      createdAt: row.createdAt.toISOString(),
      isActive: row.id === activeProfileId,
    }));

  return { activeProfileId: profiles.find((profile) => profile.isActive)?.id ?? null, profiles };
}

async function getCurrentLocale(): Promise<Locale> {
  const store = await cookies();
  const value = store.get('locale')?.value;
  return value === 'en' || value === 'ko' ? value : 'ko';
}

export async function createProfile(input: {
  displayName: string;
  importGuestData?: boolean;
}): Promise<ProfileSummary> {
  const db = getDb();
  const displayName = input.displayName.trim();

  const currentLocale = await getCurrentLocale();

  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(users)
      .values({
        email: createProfileEmail(displayName),
        displayName,
        preferredUiLocale: currentLocale,
      })
      .returning({
        id: users.id,
        displayName: users.displayName,
        createdAt: users.createdAt,
      });

    if (input.importGuestData ?? true) {
      await migrateGuestStateToProfile(tx, created.id, true);
    }
    return created;
  });

  await setActiveProfileId(row.id);

  return {
    id: row.id,
    displayName: row.displayName ?? displayName,
    createdAt: row.createdAt.toISOString(),
    isActive: true,
  };
}

export class ProfileNotFoundError extends Error {
  constructor() {
    super('Profile not found');
    this.name = 'ProfileNotFoundError';
  }
}

export async function selectProfile(input: {
  profileId: string;
  importGuestData?: boolean;
}): Promise<ProfileSummary> {
  const db = getDb();

  const [profile] = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, input.profileId))
    .limit(1);

  if (!profile || profile.id === getDefaultUserId()) {
    throw new ProfileNotFoundError();
  }

  if (input.importGuestData ?? false) {
    const imported = await db.transaction((tx) =>
      migrateGuestStateToProfile(tx, profile.id, false)
    );
    if (!imported) throw new ProfileNotFoundError();
  }

  await setActiveProfileId(profile.id);

  return {
    id: profile.id,
    displayName: profile.displayName ?? 'Unnamed profile',
    createdAt: profile.createdAt.toISOString(),
    isActive: true,
  };
}

export async function clearActiveProfileSelection(): Promise<void> {
  await clearActiveProfileId();
}

export async function renameProfile(input: {
  profileId: string;
  displayName: string;
}): Promise<ProfileSummary> {
  if (input.profileId === getDefaultUserId()) {
    throw new ProfileNotFoundError();
  }

  const db = getDb();
  const displayName = input.displayName.trim();
  const [updated] = await db
    .update(users)
    .set({
      displayName,
      updatedAt: new Date(),
    })
    .where(eq(users.id, input.profileId))
    .returning({
      id: users.id,
      displayName: users.displayName,
      createdAt: users.createdAt,
    });

  if (!updated) {
    throw new ProfileNotFoundError();
  }

  const activeProfileId = await getActiveProfileId();
  return {
    id: updated.id,
    displayName: updated.displayName ?? displayName,
    createdAt: updated.createdAt.toISOString(),
    isActive: updated.id === activeProfileId,
  };
}

export async function deleteProfile(
  profileId: string
): Promise<{ deletedId: string; clearedActive: boolean }> {
  if (profileId === getDefaultUserId()) {
    throw new ProfileNotFoundError();
  }

  const db = getDb();
  const [deleted] = await db
    .delete(users)
    .where(eq(users.id, profileId))
    .returning({ id: users.id });

  if (!deleted) {
    throw new ProfileNotFoundError();
  }

  const activeProfileId = await getActiveProfileId();
  const clearedActive = activeProfileId === deleted.id;
  if (clearedActive) {
    await clearActiveProfileId();
  }

  return { deletedId: deleted.id, clearedActive };
}

export const resolveActiveProfileContext = cache(async (): Promise<UserContext | null> => {
  const profileId = await getActiveProfileId();
  if (!profileId) {
    return null;
  }

  const db = getDb();
  const [profile] = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      preferredUiLocale: users.preferredUiLocale,
      preferredReaderLanguage: users.preferredReaderLanguage,
      theme: users.theme,
    })
    .from(users)
    .where(eq(users.id, profileId))
    .limit(1);

  if (!profile || profile.id === getDefaultUserId()) {
    return null;
  }

  return {
    userId: profile.id,
    authStrategy: 'profile',
    isAuthenticated: false,
    email: profile.email,
    displayName: profile.displayName,
    preferredUiLocale: profile.preferredUiLocale,
    preferredReaderLanguage: profile.preferredReaderLanguage,
    theme: profile.theme,
  };
});
