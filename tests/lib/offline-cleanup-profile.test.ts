import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROFILE_A = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  openOfflineDB: vi.fn(),
  isOfflineStorageSupported: vi.fn(),
  deleteProfileOfflineData: vi.fn(),
  isServiceWorkerSupported: vi.fn(),
  sendServiceWorkerMessage: vi.fn(),
  broadcastOfflineChange: vi.fn(),
  clearProfileReadingSessions: vi.fn(),
}));

vi.mock('@/lib/offline/db', () => ({
  openOfflineDB: mocks.openOfflineDB,
  isOfflineStorageSupported: mocks.isOfflineStorageSupported,
  deleteProfileOfflineData: mocks.deleteProfileOfflineData,
}));

vi.mock('@/lib/offline/sw-client', () => ({
  isServiceWorkerSupported: mocks.isServiceWorkerSupported,
  sendServiceWorkerMessage: mocks.sendServiceWorkerMessage,
}));

vi.mock('@/lib/offline/broadcast', () => ({
  broadcastOfflineChange: mocks.broadcastOfflineChange,
}));

vi.mock('@/lib/offline/reading-session', () => ({
  clearProfileReadingSessions: mocks.clearProfileReadingSessions,
}));

import { purgeProfileOfflineData } from '@/lib/offline/cleanup-profile';

describe('purgeProfileOfflineData', () => {
  const db = { close: vi.fn() } as unknown as IDBDatabase;
  const cacheDelete = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.openOfflineDB.mockResolvedValue(db);
    mocks.isOfflineStorageSupported.mockReturnValue(true);
    mocks.deleteProfileOfflineData.mockResolvedValue(undefined);
    mocks.isServiceWorkerSupported.mockReturnValue(true);
    cacheDelete.mockResolvedValue(true);
    vi.stubGlobal('caches', { delete: cacheDelete });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('falls back to direct Cache Storage deletion when an older SW returns { success: false }', async () => {
    mocks.sendServiceWorkerMessage.mockResolvedValue({
      success: false,
      error: 'Unknown message type',
    });

    await purgeProfileOfflineData(PROFILE_A);

    expect(mocks.clearProfileReadingSessions).toHaveBeenCalledWith(PROFILE_A);
    expect(mocks.deleteProfileOfflineData).toHaveBeenCalledWith(db, PROFILE_A);
    expect(cacheDelete).toHaveBeenCalledWith(`reader-page-download:${PROFILE_A}`);
    expect(cacheDelete).toHaveBeenCalledWith(`reader-api-download:${PROFILE_A}`);
    expect(cacheDelete).toHaveBeenCalledWith(`reader-download-intents:${PROFILE_A}`);
    expect(mocks.broadcastOfflineChange).toHaveBeenCalledOnce();
  });

  it('skips direct Cache Storage deletion when SW reports { success: true }', async () => {
    mocks.sendServiceWorkerMessage.mockResolvedValue({ success: true });

    await purgeProfileOfflineData(PROFILE_A);

    expect(cacheDelete).not.toHaveBeenCalled();
    expect(mocks.broadcastOfflineChange).toHaveBeenCalledOnce();
  });
});
