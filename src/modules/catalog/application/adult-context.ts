import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { readerPreferences } from "@/lib/db/schema/users";
import type { AdultFilterContext } from "./adult-filter";

/** A null result represents an anonymous reader, who sees only SFW sources. */
export async function resolveAdultContext(
  userId: string | null,
): Promise<AdultFilterContext | null> {
  if (!userId) return null;
  const db = getDb();
  const [row] = await db
    .select({ adultContentEnabled: readerPreferences.adultContentEnabled })
    .from(readerPreferences)
    .where(eq(readerPreferences.userId, userId))
    .limit(1);
  return { adultContentEnabled: row?.adultContentEnabled ?? true };
}
