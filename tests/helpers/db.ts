import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@/lib/db/schema";

export async function createTestDb() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error("TEST_DATABASE_URL not set for tests");
  }

  const sql = postgres(url, { max: 1 });
  const db = drizzle(sql, { schema });

  async function cleanup() {
    await sql.end();
  }

  return { db, sql, cleanup };
}

export async function withTestDb(fn: (db: ReturnType<typeof drizzle>) => Promise<void>) {
  const { db, sql, cleanup } = await createTestDb();
  try {
    await sql`BEGIN`;
    try {
      await fn(db);
    } finally {
      await sql`ROLLBACK`;
    }
  } finally {
    await cleanup();
  }
}
