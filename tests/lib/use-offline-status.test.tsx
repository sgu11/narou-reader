// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROFILE_A = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  openOfflineDB: vi.fn(),
  getOfflineEpisode: vi.fn(),
  getOfflineNovel: vi.fn(),
  getOfflineSummary: vi.fn(),
  getPendingProgressCount: vi.fn(),
  captureOfflineProfileSnapshot: vi.fn(),
  isOfflineProfileSnapshotCurrent: vi.fn(),
}));

vi.mock("@/lib/offline/db", () => ({
  openOfflineDB: mocks.openOfflineDB,
  getOfflineEpisode: mocks.getOfflineEpisode,
  getOfflineNovel: mocks.getOfflineNovel,
  getOfflineSummary: mocks.getOfflineSummary,
  getPendingProgressCount: mocks.getPendingProgressCount,
}));

vi.mock("@/lib/offline/profile", () => ({
  captureOfflineProfileSnapshot: mocks.captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent: mocks.isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_READY_EVENT: "offline-profile-ready",
}));

import { useOfflineEpisodeStatus } from "@/lib/offline/use-offline-status";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("useOfflineEpisodeStatus profile fence", () => {
  const db = { close: vi.fn() } as unknown as IDBDatabase;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue(db);
    mocks.captureOfflineProfileSnapshot.mockReturnValue({ profileKey: PROFILE_A, generation: 9 });
    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not commit a slow profile A IndexedDB result after the profile becomes B", async () => {
    const slowEpisode = deferred<{
      hasTranslation: boolean;
      downloadedAt: number;
      totalSizeBytes: number;
    } | null>();
    mocks.getOfflineEpisode.mockReturnValue(slowEpisode.promise);

    const { result } = renderHook(() => useOfflineEpisodeStatus("episode-a"));
    await waitFor(() => expect(mocks.getOfflineEpisode).toHaveBeenCalledWith(
      db,
      PROFILE_A,
      "episode-a",
    ));

    mocks.isOfflineProfileSnapshotCurrent.mockReturnValue(false);
    await act(async () => {
      slowEpisode.resolve({
        hasTranslation: true,
        downloadedAt: 10,
        totalSizeBytes: 200,
      });
      await slowEpisode.promise;
    });

    expect(result.current).toEqual({
      isDownloaded: false,
      hasTranslation: false,
      downloadedAt: null,
      totalSizeBytes: null,
    });
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it("clears profile A status immediately during the profile transition gap", async () => {
    mocks.getOfflineEpisode.mockResolvedValue({
      hasTranslation: true,
      downloadedAt: 10,
      totalSizeBytes: 200,
    });

    const { result } = renderHook(() => useOfflineEpisodeStatus("episode-a"));
    await waitFor(() => expect(result.current.isDownloaded).toBe(true));

    mocks.captureOfflineProfileSnapshot.mockReturnValue(null);
    act(() => window.dispatchEvent(new Event("profile-changed")));

    await waitFor(() => expect(result.current).toEqual({
      isDownloaded: false,
      hasTranslation: false,
      downloadedAt: null,
      totalSizeBytes: null,
    }));
  });
});
