// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  GUEST_OFFLINE_PROFILE_KEY,
  beginOfflineProfileTransition,
  captureOfflineProfileSnapshot,
  createOfflineProfileAbortScope,
  isOfflineProfileSnapshotCurrent,
  markOfflineProfileReady,
  normalizeOfflineProfileKey,
} from "@/lib/offline/profile";

const PROFILE_A = "11111111-1111-4111-8111-111111111111";
const PROFILE_B = "22222222-2222-4222-8222-222222222222";

describe("normalizeOfflineProfileKey", () => {
  it("keeps valid UUID profile keys in a stable cache-key form", () => {
    expect(
      normalizeOfflineProfileKey("550E8400-E29B-41D4-A716-446655440000"),
    ).toBe("550e8400-e29b-41d4-a716-446655440000");
  });

  it("fails closed to the guest partition for malformed values", () => {
    expect(normalizeOfflineProfileKey("not-a-profile")).toBe(
      GUEST_OFFLINE_PROFILE_KEY,
    );
    expect(normalizeOfflineProfileKey(undefined)).toBe(
      GUEST_OFFLINE_PROFILE_KEY,
    );
  });
});

describe("offline profile generation", () => {
  it("invalidates an in-flight snapshot across the cookie/document refresh gap", () => {
    document.documentElement.dataset.offlineProfile = PROFILE_A;
    const snapshot = captureOfflineProfileSnapshot();
    expect(snapshot).toEqual({ profileKey: PROFILE_A, generation: 0 });

    const abortScope = createOfflineProfileAbortScope(snapshot!);
    window.dispatchEvent(new Event("profile-changed"));
    beginOfflineProfileTransition();

    expect(abortScope.signal.aborted).toBe(true);
    expect(captureOfflineProfileSnapshot()).toBeNull();
    expect(isOfflineProfileSnapshotCurrent(snapshot!)).toBe(false);

    document.documentElement.dataset.offlineProfile = PROFILE_B;
    markOfflineProfileReady();
    expect(isOfflineProfileSnapshotCurrent(snapshot!)).toBe(false);
    expect(captureOfflineProfileSnapshot()).toEqual({
      profileKey: PROFILE_B,
      generation: 2,
    });
    abortScope.dispose();
  });
});
