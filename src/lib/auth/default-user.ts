import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

const DEFAULT_USER_ID = "00000000-0000-4000-a000-000000000001";
const DEFAULT_EMAIL = "anonymous@shosetu-reader.local";

export function getDefaultUserId(): string {
  return DEFAULT_USER_ID;
}

export async function ensureDefaultUser(): Promise<string> {
  const db = getDb();

  await db
    .insert(users)
    .values({
      id: DEFAULT_USER_ID,
      email: DEFAULT_EMAIL,
      displayName: "Reader",
    })
    .onConflictDoNothing({ target: users.id });

  return DEFAULT_USER_ID;
}
