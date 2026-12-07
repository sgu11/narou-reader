import { beforeEach, describe, expect, it, vi } from "vitest";
import { jobRuns } from "@/lib/db/schema";
import {
  deferJob,
  getLatestNovelJobForUser,
  markJobCompleted,
  markJobFailed,
  requeueJob,
} from "@/modules/jobs/application/job-runs";
import { withTestDb } from "../../../helpers/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  getDb: mocks.getDb,
}));

const hasDb = !!process.env.TEST_DATABASE_URL;
const NOVEL_ID = "00000000-0000-0000-0000-000000000123";
const OWNER_ID = "00000000-0000-0000-0000-000000000099";
const OTHER_OWNER_ID = "00000000-0000-0000-0000-000000000088";

describe.skipIf(!hasDb)("getLatestNovelJobForUser", () => {
  beforeEach(() => {
    mocks.getDb.mockReset();
  });

  it("finds an owner's active job even when more than ten other owners are newer", async () => {
    await withTestDb(async (db) => {
      mocks.getDb.mockReturnValue(db);
      const ownerJobId = "00000000-0000-0000-0000-000000000001";
      const oldest = new Date("2026-07-01T00:00:00.000Z");

      await db.insert(jobRuns).values({
        id: ownerJobId,
        jobType: "catalog.ingest-all",
        entityType: "novel",
        entityId: NOVEL_ID,
        status: "running",
        payloadJson: { ownerUserId: OWNER_ID },
        createdAt: oldest,
        updatedAt: oldest,
      });

      await db.insert(jobRuns).values(
        Array.from({ length: 11 }, (_, index) => {
          const at = new Date(oldest.getTime() + (index + 1) * 1_000);
          return {
            id: `00000000-0000-0000-0000-${String(index + 10).padStart(12, "0")}`,
            jobType: "catalog.ingest-all",
            entityType: "novel",
            entityId: NOVEL_ID,
            status: "queued" as const,
            payloadJson: { ownerUserId: `00000000-0000-0000-0000-${String(index + 200).padStart(12, "0")}` },
            createdAt: at,
            updatedAt: at,
          };
        }),
      );

      const row = await getLatestNovelJobForUser({
        novelId: NOVEL_ID,
        userId: OWNER_ID,
      });

      expect(row?.id).toBe(ownerJobId);
    });
  });

  it("keeps profile A and B jobs isolated while allowing an explicit system job", async () => {
    await withTestDb(async (db) => {
      mocks.getDb.mockReturnValue(db);
      const createdAt = new Date("2026-07-02T00:00:00.000Z");

      await db.insert(jobRuns).values([
        {
          id: "00000000-0000-0000-0000-000000000011",
          jobType: "translation.bulk-translate-all",
          entityType: "novel",
          entityId: NOVEL_ID,
          status: "running",
          payloadJson: { ownerUserId: OWNER_ID },
          createdAt,
          updatedAt: createdAt,
        },
        {
          id: "00000000-0000-0000-0000-000000000012",
          jobType: "translation.bulk-translate-all",
          entityType: "novel",
          entityId: NOVEL_ID,
          status: "running",
          payloadJson: { ownerUserId: OTHER_OWNER_ID },
          createdAt: new Date(createdAt.getTime() + 1_000),
          updatedAt: new Date(createdAt.getTime() + 1_000),
        },
        {
          id: "00000000-0000-0000-0000-000000000013",
          jobType: "catalog.ingest-all",
          entityType: "novel",
          entityId: NOVEL_ID,
          status: "queued",
          payloadJson: { ownerUserId: "site" },
          createdAt: new Date(createdAt.getTime() + 2_000),
          updatedAt: new Date(createdAt.getTime() + 2_000),
        },
      ]);

      const profileAOnly = await getLatestNovelJobForUser({
        novelId: NOVEL_ID,
        userId: OWNER_ID,
      });
      const profileBOnly = await getLatestNovelJobForUser({
        novelId: NOVEL_ID,
        userId: OTHER_OWNER_ID,
      });
      const profileAWithSystem = await getLatestNovelJobForUser({
        novelId: NOVEL_ID,
        userId: OWNER_ID,
        includeSystemOwner: true,
      });

      expect(profileAOnly?.id).toBe("00000000-0000-0000-0000-000000000011");
      expect(profileBOnly?.id).toBe("00000000-0000-0000-0000-000000000012");
      expect(profileAWithSystem?.id).toBe("00000000-0000-0000-0000-000000000013");
    });
  });
});

describe.skipIf(!hasDb)("expired job transition fences", () => {
  beforeEach(() => {
    mocks.getDb.mockReset();
  });

  it("rejects terminal and requeue transitions after the worker lease expires", async () => {
    await withTestDb(async (db) => {
      mocks.getDb.mockReturnValue(db);
      const leaseToken = "00000000-0000-0000-0000-000000000777";
      const rows = [
        "00000000-0000-0000-0000-000000000701",
        "00000000-0000-0000-0000-000000000702",
        "00000000-0000-0000-0000-000000000703",
        "00000000-0000-0000-0000-000000000704",
      ];
      await db.insert(jobRuns).values(rows.map((id) => ({
        id,
        jobType: "translation.episode",
        status: "running" as const,
        leaseToken,
        leaseExpiresAt: new Date(Date.now() - 1_000),
      })));

      await expect(markJobCompleted(rows[0], leaseToken, {})).resolves.toBe(false);
      await expect(markJobFailed(rows[1], leaseToken, {})).resolves.toBe(false);
      await expect(requeueJob({ jobId: rows[2], leaseToken })).resolves.toBe(false);
      await expect(
        deferJob({ jobId: rows[3], leaseToken, delayMs: 1_000 }),
      ).resolves.toBe(false);

      const states = await db
        .select({ status: jobRuns.status, leaseToken: jobRuns.leaseToken })
        .from(jobRuns);
      const owned = states.filter((row) => row.leaseToken === leaseToken);
      expect(owned).toHaveLength(4);
      expect(owned.every((row) => row.status === "running")).toBe(true);
    });
  });
});
