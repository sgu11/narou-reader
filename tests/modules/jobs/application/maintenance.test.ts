import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { pruneOldRecords } from "@/modules/jobs/application/maintenance";

function sqlText(query: unknown): string {
  const q = query as { queryChunks?: unknown[] };
  return (q.queryChunks ?? [])
    .map((chunk) => {
      if (typeof chunk === "string" || typeof chunk === "number") return String(chunk);
      const value = (chunk as { value?: unknown }).value;
      if (Array.isArray(value)) return String(value[0]);
      return String(value ?? "");
    })
    .join("");
}

describe("pruneOldRecords", () => {
  const execute = vi.fn();

  beforeEach(() => {
    mocks.getDb.mockReset();
    execute.mockReset();
    execute.mockResolvedValue([]);
    mocks.getDb.mockReturnValue({ execute });
  });

  it("prunes superseded, abandoned, and stale job rows", async () => {
    execute
      .mockResolvedValueOnce([{ id: "t1" }, { id: "t2" }])
      .mockResolvedValueOnce([{ id: "t3" }])
      .mockResolvedValueOnce([{ id: "j1" }]);

    const result = await pruneOldRecords();

    expect(result).toEqual({ prunedTranslations: 3, prunedJobRuns: 1 });
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("bounds abandoned failed/queued translation rows past the retry horizon", async () => {
    await pruneOldRecords();

    const abandonedSql = sqlText(execute.mock.calls[1][0]);
    expect(abandonedSql).toMatch(/is_canonical = false/);
    expect(abandonedSql).toMatch(/status IN \('failed', 'queued'\)/);
    expect(abandonedSql).toMatch(/updated_at < now\(\) - make_interval\(days => 90\)/);
  });

  it("never deletes canonical rows", async () => {
    await pruneOldRecords();

    for (const call of [execute.mock.calls[0], execute.mock.calls[1]]) {
      expect(sqlText(call[0])).toMatch(/is_canonical = false/);
    }
  });

  it("asserts the job lease before each delete", async () => {
    const assertLease = vi.fn().mockResolvedValue(undefined);
    await pruneOldRecords({ assertLease });

    expect(assertLease).toHaveBeenCalledTimes(3);
  });
});
