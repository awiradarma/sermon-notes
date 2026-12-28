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

  it('defaults to manual reconnect ON when localStorage is unset and flushes once on cold start online', async () => {
    expect(window.localStorage.getItem(MANUAL_RECONNECT_STORAGE_KEY)).toBeNull();

    const cleanup = initFirestoreNetworkLifecycle();
    await waitFor(() => {
      expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
      expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);
    });
    expect(fsMocks.disableNetwork).not.toHaveBeenCalled();

    // Re-running init in the same session (e.g. StrictMode) must NOT trigger a second cold-start flush
    const cleanup2 = initFirestoreNetworkLifecycle();
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);

    // Go offline -> disableNetwork once
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));

    // Tapping Sync now while still offline must NOT call enableNetwork
    await manualSyncNow();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);

    // In-session reconnect stays paused across online/resume events in default manual mode
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);

    // Tapping Sync now while online flushes once
    await manualSyncNow();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(2);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(2);

    cleanup2();
    cleanup();
  });

  it('preserves stored OFF ("false") preference and auto-reconnects on offline -> online transition', async () => {
    window.localStorage.setItem(MANUAL_RECONNECT_STORAGE_KEY, 'false');
    resetFirestoreNetworkForTests();

    const cleanup = initFirestoreNetworkLifecycle();
    await waitFor(() => {
      expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
      expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);
    });
    expect(fsMocks.disableNetwork).not.toHaveBeenCalled();

    // Go offline (even with duplicate offline events) -> disableNetwork called ONCE
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('offline'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);

    // Return online -> enableNetwork + waitForPendingWrites called again automatically
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await waitFor(() => {
      expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(2);
      expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(2);
    });

    cleanup();
  });

  it('disables network immediately on cold start offline and bounds resume flush attempts when manual mode is OFF', async () => {
    setManualReconnect(false);
    setOnline(false);
    const cleanup = initFirestoreNetworkLifecycle();
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();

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

  it('cold start offline in default manual mode stays paused when online arrives until Sync now tap', async () => {
    setOnline(false);
    const cleanup = initFirestoreNetworkLifecycle();
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();

    // Coming online later in the session must stay paused
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled();
    expect(fsMocks.waitForPendingWrites).not.toHaveBeenCalled();

    // Sync now flushes once online
    await manualSyncNow();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
