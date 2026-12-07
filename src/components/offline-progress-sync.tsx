"use client";

import { useEffect } from "react";
import { registerProgressSyncListeners } from "@/lib/offline/progress-queue";

export function OfflineProgressSync() {
  useEffect(() => {
    const cleanup = registerProgressSyncListeners();
    return cleanup;
  }, []);

  return null;
}
