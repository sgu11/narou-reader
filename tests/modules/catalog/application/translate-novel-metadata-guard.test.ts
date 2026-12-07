import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  callChatCompletion: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/modules/translation/infra/chat-completion", () => ({
  callChatCompletion: mocks.callChatCompletion,
}));

import { translateNovelMetadata } from "@/modules/catalog/application/translate-novel-metadata";
import { JobLeaseLostError } from "@/modules/jobs/domain/job-lease-lost-error";

describe("translateNovelMetadata execution guard", () => {
  beforeEach(() => {
    mocks.getDb.mockReset();
    mocks.callChatCompletion.mockReset();
  });

  it("does not start a metadata provider call after the parent job lease is lost", async () => {
    const guard = {
      assertLease: vi.fn().mockRejectedValue(new JobLeaseLostError("job-1")),
    };

    await expect(translateNovelMetadata("novel-1", guard)).rejects.toBeInstanceOf(
      JobLeaseLostError,
    );
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.callChatCompletion).not.toHaveBeenCalled();
  });
});
