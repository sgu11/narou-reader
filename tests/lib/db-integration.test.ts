import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { novels } from "@/lib/db/schema/novels";
import { withTestDb } from "../helpers/db";

const hasDb = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!hasDb)("novels DB integration", () => {
  it("inserts and retrieves a novel", async () => {
    await withTestDb(async (db) => {
      const [inserted] = await db
        .insert(novels)
        .values({
          sourceSite: "syosetu",
          sourceId: "test-novel-1",
          sourceUrl: "https://ncode.syosetu.com/test-novel-1/",
          titleJa: "テスト小説",
        })
        .returning();

      expect(inserted.id).toBeDefined();
      expect(inserted.sourceId).toBe("test-novel-1");

      const found = await db
        .select()
        .from(novels)
        .where(eq(novels.sourceId, "test-novel-1"));

      expect(found).toHaveLength(1);
      expect(found[0].titleJa).toBe("テスト小説");
    });
  });

  it("enforces unique constraint on sourceSite + sourceId", async () => {
    await withTestDb(async (db) => {
      await db.insert(novels).values({
        sourceSite: "syosetu",
        sourceId: "test-novel-2",
        sourceUrl: "https://ncode.syosetu.com/test-novel-2/",
        titleJa: "テスト小説",
      });

      await expect(
        db.insert(novels).values({
          sourceSite: "syosetu",
          sourceId: "test-novel-2",
          sourceUrl: "https://ncode.syosetu.com/test-novel-2/",
          titleJa: "重複テスト",
        }),
      ).rejects.toThrow();
    });
  });

  it("updates novel fields", async () => {
    await withTestDb(async (db) => {
      const [inserted] = await db
        .insert(novels)
        .values({
          sourceSite: "syosetu",
          sourceId: "test-novel-3",
          sourceUrl: "https://ncode.syosetu.com/test-novel-3/",
          titleJa: "テスト小説",
        })
        .returning();

      await db
        .update(novels)
        .set({ titleKo: "테스트 소설" })
        .where(eq(novels.id, inserted.id));

      const [updated] = await db
        .select()
        .from(novels)
        .where(eq(novels.id, inserted.id));

      expect(updated.titleKo).toBe("테스트 소설");
      expect(updated.titleJa).toBe("テスト小説");
    });
  });
});
