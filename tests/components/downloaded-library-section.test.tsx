// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROFILE_A = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  openOfflineDB: vi.fn(),
  getAllOfflineNovels: vi.fn(),
  captureOfflineProfileSnapshot: vi.fn(),
  isOfflineProfileSnapshotCurrent: vi.fn(),
}));

vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
      <a href={href} {...props}>{children}</a>
    ),
  };
});

vi.mock("@/lib/offline/db", () => ({
  openOfflineDB: mocks.openOfflineDB,
  getAllOfflineNovels: mocks.getAllOfflineNovels,
}));

vi.mock("@/lib/offline/profile", () => ({
  captureOfflineProfileSnapshot: mocks.captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent: mocks.isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_READY_EVENT: "offline-profile-ready",
}));

import { DownloadedLibrarySection } from "@/components/library/downloaded-library-section";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("DownloadedLibrarySection profile fence", () => {
  const db = { close: vi.fn() } as unknown as IDBDatabase;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue(db);
    mocks.captureOfflineProfileSnapshot.mockReturnValue({ profileKey: PROFILE_A, generation: 5 });
    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not render a slow profile A library read after a profile switch", async () => {
    const slowRows = deferred<Array<{
      novelId: string;
      titleJa: string;
      titleKo: string | null;
      episodeCount: number;
      totalSizeBytes: number;
      lastDownloadedAt: number;
    }>>();
    mocks.getAllOfflineNovels.mockReturnValue(slowRows.promise);

    render(<DownloadedLibrarySection />);
    await waitFor(() => expect(mocks.getAllOfflineNovels).toHaveBeenCalledWith(db, PROFILE_A));

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    await act(async () => {
      slowRows.resolve([{
        novelId: "novel-a",
        titleJa: "A",
        titleKo: "A KR",
        episodeCount: 1,
        totalSizeBytes: 1_024,
        lastDownloadedAt: 1,
      }]);
      await slowRows.promise;
    });

    expect(screen.queryByText("A KR")).not.toBeInTheDocument();
    expect(db.close).toHaveBeenCalledTimes(1);
  });
});
