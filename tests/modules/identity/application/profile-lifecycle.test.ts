import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDefaultUserId } from '@/lib/auth/default-user';
import { users } from '@/lib/db/schema';
import { createProfile } from '@/modules/identity/application/profiles';
import { migrateGuestStateToProfile } from '@/modules/identity/application/guest-profile-migration';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  setActiveProfileId: vi.fn(),
  failImport: false,
}));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/modules/identity/infra/active-profile-cookie', () => ({
  setActiveProfileId: mocks.setActiveProfileId,
}));
vi.mock('@/modules/identity/application/guest-profile-migration', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/modules/identity/application/guest-profile-migration')>();
  return {
    async migrateGuestStateToProfile(
      ...args: Parameters<typeof actual.migrateGuestStateToProfile>
    ) {
      const result = await actual.migrateGuestStateToProfile(...args);
      if (mocks.failImport) throw new Error('injected import failure');
      return result;
    },
  };
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('profile creation with guest import', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    fixture = await createTestDb();
    mocks.getDb.mockReturnValue(fixture.db);
  });

  afterAll(async () => {
    await fixture.cleanup();
  });

  it('rolls back the new profile and keeps the current selection when import fails', async () => {
    mocks.failImport = true;
    const displayName = 'Lifecycle rollback fixture';
    try {
      await expect(createProfile({ displayName })).rejects.toThrow('injected import failure');
      const profiles = await fixture.db
        .select()
        .from(users)
        .where(eq(users.displayName, displayName));
      expect(profiles).toEqual([]);
      expect(mocks.setActiveProfileId).not.toHaveBeenCalled();
    } finally {
      mocks.failImport = false;
      await fixture.db.delete(users).where(eq(users.displayName, displayName));
    }
  });

  it('declines a missing target before consuming guest state', async () => {
    const guestId = getDefaultUserId();
    await fixture.db.transaction(async (tx) => {
      const [guest] = await tx
        .select()
        .from(users)
        .where(eq(users.id, guestId))
        .for('no key update');
      if (!guest) {
        await tx.insert(users).values({ id: guestId, email: 'anonymous@shosetu-reader.local' });
      }
      await tx.update(users).set({ preferredUiLocale: 'en' }).where(eq(users.id, guestId));
      expect(
        await migrateGuestStateToProfile(tx, '9f1f8424-50f9-4456-865e-cde8c6172ca1', false)
      ).toBe(false);
      const [current] = await tx.select().from(users).where(eq(users.id, guestId));
      expect(current.preferredUiLocale).toBe('en');
      if (guest) {
        await tx
          .update(users)
          .set({ preferredUiLocale: guest.preferredUiLocale })
          .where(eq(users.id, guestId));
      } else {
        await tx.delete(users).where(eq(users.id, guestId));
      }
    });
  });
});
