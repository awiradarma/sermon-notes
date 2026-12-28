import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { waitFor } from '@testing-library/react';

const fsMocks = vi.hoisted(() => ({
  disableNetwork: vi.fn().mockResolvedValue(undefined),
  enableNetwork: vi.fn().mockResolvedValue(undefined),
  waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('firebase/firestore', () => fsMocks);
vi.mock('./firebase', () => ({ db: { __db: true } }));

import {
  MANUAL_RECONNECT_STORAGE_KEY,
  initFirestoreNetworkLifecycle,
  manualSyncNow,
  resetFirestoreNetworkForTests,
  setManualReconnect,
} from './firestoreNetwork';
import { emitNoteSyncStatus, resetNoteSyncStatus } from './noteSyncStatus';

describe('firestoreNetwork offline gating & reconnect flush', () => {
  const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => online,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    setOnline(true);
  });

  afterEach(() => {
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    delete (navigator as { onLine?: boolean }).onLine;
    if (origOnLine) {
      Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
    }
  });

  it('calls disableNetwork once on offline and enableNetwork + waitForPendingWrites on online transition', async () => {
    const cleanup = initFirestoreNetworkLifecycle();
    expect(fsMocks.disableNetwork).not.toHaveBeenCalled();
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();

    // Go offline (even with duplicate offline events) -> disableNetwork called ONCE
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('offline'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();

    // Return online -> enableNetwork + waitForPendingWrites called ONCE
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await waitFor(() => {
      expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
      expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);
    });

    cleanup();
  });

  it('disables network immediately on cold start offline and bounds resume flush attempts', async () => {
    setOnline(false);
    const cleanup = initFirestoreNetworkLifecycle();
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1);

    // Come back online with pending writes
    setOnline(true);
    emitNoteSyncStatus({ hasPendingWrites: true });
    window.dispatchEvent(new Event('online'));
    await waitFor(() => {
      expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
      expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);
    });

    // Rapid visibility resume within cooldown must NOT storm enableNetwork / waitForPendingWrites
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('manual-reconnect mode: stays paused across online/resume events, stays paused if Sync now tapped offline, and enables+flushes once Sync now tapped online', async () => {
    setManualReconnect(true);
    expect(window.localStorage.getItem(MANUAL_RECONNECT_STORAGE_KEY)).toBe('true');

    const cleanup = initFirestoreNetworkLifecycle();

    // Go offline -> disableNetwork once
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));

    // Tapping Sync now while still offline must NOT enableNetwork
    await manualSyncNow();
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();

    // Online + resume events must NOT auto-enable in manual mode
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();
    expect(fsMocks.waitForPendingWrites).not.toHaveBeenCalled();

    // Tapping Sync now while online calls enableNetwork + waitForPendingWrites once
    await manualSyncNow();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
