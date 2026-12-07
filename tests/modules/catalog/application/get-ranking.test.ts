import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { novels } from "@/lib/db/schema";
import { getRanking } from "@/modules/catalog/application/get-ranking";
import { withTestDb } from "../../../helpers/db";

const dbMocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getAdapter: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  getDb: dbMocks.getDb,
}));

vi.mock("@/modules/source/infra/registry", () => ({
  getAdapter: dbMocks.getAdapter,
}));

const hasDb = !!process.env.TEST_DATABASE_URL;
const NCODE = "ncollision1";

describe.skipIf(!hasDb)("getRanking source identity", () => {
  beforeEach(() => {
    dbMocks.getDb.mockReset();
    dbMocks.getAdapter.mockReset();
    dbMocks.getAdapter.mockReturnValue({
      fetchRanking: vi.fn().mockResolvedValue([{
        id: NCODE,
        title: "ランキング小説",
        authorName: "Author",
        totalEpisodes: 1,
        isCompleted: false,
      }]),
    });
  });

  it("never maps a same sourceId from another source site", async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);

      await db.insert(novels).values({
        sourceSite: "kakuyomu",
        sourceId: NCODE,
        sourceUrl: "https://kakuyomu.jp/works/collision",
        titleJa: "別サイト小説",
      });

      const [beforeCanonical] = await getRanking("daily", 1);
      expect(beforeCanonical.novelId).toBeNull();

      const [canonical] = await db
        .insert(novels)
        .values({
          sourceSite: "syosetu",
          sourceId: NCODE,
          sourceUrl: `https://ncode.syosetu.com/${NCODE}/`,
          titleJa: "なろう小説",
        })
        .returning({ id: novels.id });

      const [afterCanonical] = await getRanking("daily", 1);
      expect(afterCanonical.novelId).toBe(canonical.id);

      const rows = await db
        .select({ id: novels.id })
        .from(novels)
        .where(eq(novels.sourceId, NCODE));
      expect(rows).toHaveLength(2);
    });
  });
});
