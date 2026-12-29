import { useSyncExternalStore } from 'react';
import { disableNetwork, enableNetwork, waitForPendingWrites } from 'firebase/firestore';
import { db } from './firebase';
import { getNoteSyncStatus } from './noteSyncStatus';

const FLUSH_COOLDOWN_MS = 10_000;
const LONG_HIDE_MS = 5 * 60_000;
export const MANUAL_RECONNECT_STORAGE_KEY = 'sanctuary_manual_reconnect';

export interface FirestoreNetworkUiState {
  manualReconnect: boolean;
  paused: boolean;
  stillOfflineNotice: boolean;
}

export const isBrowserOnline = (): boolean =>
  typeof navigator === 'undefined' ? true : navigator.onLine !== false;

function readManualReconnect(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    return window.localStorage.getItem(MANUAL_RECONNECT_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

let appliedState: 'enabled' | 'disabled' = 'enabled';
let coldStartSynced = false;
let inFlight: Promise<void> | null = null;
let lastFlushAt = 0;
let hiddenAt = 0;
let uiState: FirestoreNetworkUiState = {
  manualReconnect: readManualReconnect(),
  paused: false,
  stillOfflineNotice: false,
};
const uiListeners = new Set<() => void>();
const recoveryListeners = new Set<() => void>();
export const registerFirestoreRecoveryListener = (cb: () => void): (() => void) => { recoveryListeners.add(cb); return () => recoveryListeners.delete(cb); };
const notifyRecoveryListeners = () => recoveryListeners.forEach((cb) => cb());

function emitUiState(next: Partial<FirestoreNetworkUiState>): void {
  const manualReconnect = next.manualReconnect ?? uiState.manualReconnect;
  const paused = next.paused ?? uiState.paused;
  const stillOfflineNotice = next.stillOfflineNotice ?? uiState.stillOfflineNotice;
  if (manualReconnect === uiState.manualReconnect && paused === uiState.paused && stillOfflineNotice === uiState.stillOfflineNotice) return;
  uiState = { manualReconnect, paused, stillOfflineNotice };
  uiListeners.forEach((fn) => fn());
}

export function useFirestoreNetworkState(): FirestoreNetworkUiState {
  return useSyncExternalStore(
    (cb) => { uiListeners.add(cb); return () => uiListeners.delete(cb); },
    () => uiState,
    () => uiState,
  );
}

export const isSyncOnline = (): boolean => isBrowserOnline() && !uiState.paused;

export function setManualReconnect(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(MANUAL_RECONNECT_STORAGE_KEY, String(enabled));
  } catch { /* ignore storage errors */ }
  emitUiState({ manualReconnect: enabled, stillOfflineNotice: false });
  if (!enabled && uiState.paused && isBrowserOnline()) void syncFirestoreNetwork('online');
}

function runTransition(task: () => Promise<void>): Promise<void> {
  const next = (inFlight ? inFlight.catch(() => {}) : Promise.resolve()).then(task);
  inFlight = next.finally(() => { if (inFlight === next) inFlight = null; });
  return next;
}

function disableOnce(): Promise<void> {
  if (appliedState === 'disabled') { emitUiState({ paused: true }); return Promise.resolve(); }
  appliedState = 'disabled';
  emitUiState({ paused: true });
  return runTransition(async () => {
    try { await disableNetwork(db); } catch (err) { console.error('Firestore disableNetwork failed:', err); }
  });
}

function enableAndFlush(notifyRecovery = true): Promise<void> {
  appliedState = 'enabled';
  lastFlushAt = Date.now();
  emitUiState({ paused: false, stillOfflineNotice: false });
  return runTransition(async () => {
    try {
      await enableNetwork(db);
      if (notifyRecovery) notifyRecoveryListeners();
      if (typeof waitForPendingWrites === 'function') void Promise.resolve(waitForPendingWrites(db)).catch(() => {});
    } catch (err) { console.error('Firestore enableNetwork failed:', err); }
  });
}

export function syncFirestoreNetwork(reason: 'init' | 'offline' | 'online' | 'resume'): Promise<void> {
  if (!isBrowserOnline()) {
    if (reason === 'init') coldStartSynced = true;
    return disableOnce();
  }
  if (reason === 'init' && !coldStartSynced) {
    coldStartSynced = true;
    return enableAndFlush(false);
  }
  if (uiState.manualReconnect && appliedState === 'disabled') {
    emitUiState({ paused: true, stillOfflineNotice: false });
    return Promise.resolve();
  }
  const wasDisabled = appliedState === 'disabled';
  const shouldFlush =
    wasDisabled ||
    ((reason === 'online' || reason === 'resume' || reason === 'init') &&
      getNoteSyncStatus().hasPendingWrites &&
      Date.now() - lastFlushAt >= FLUSH_COOLDOWN_MS);
  return wasDisabled || shouldFlush ? enableAndFlush(wasDisabled) : Promise.resolve();
}

export function manualSyncNow(): Promise<void> {
  if (!isBrowserOnline()) {
    emitUiState({ paused: true, stillOfflineNotice: true });
    return disableOnce();
  }
  return enableAndFlush(true);
}

export function initFirestoreNetworkLifecycle(): () => void {
  if (typeof window === 'undefined') return () => {};
  emitUiState({ manualReconnect: readManualReconnect() });
  const onOffline = () => { void syncFirestoreNetwork('offline'); };
  const onOnline = () => { void syncFirestoreNetwork('online'); };
  const onResume = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    const wasLongHide = hiddenAt > 0 && Date.now() - hiddenAt >= LONG_HIDE_MS;
    hiddenAt = 0;
    if (wasLongHide && isBrowserOnline() && appliedState === 'enabled' && !uiState.paused) notifyRecoveryListeners();
    void syncFirestoreNetwork('resume');
  };
  void syncFirestoreNetwork('init');
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  window.addEventListener('pageshow', onResume);
  document.addEventListener('visibilitychange', onResume);
  return () => {
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('pageshow', onResume);
    document.removeEventListener('visibilitychange', onResume);
  };
}

export function resetFirestoreNetworkForTests(): void {
  appliedState = 'enabled';
  coldStartSynced = false;
  inFlight = null;
  lastFlushAt = 0;
  hiddenAt = 0;
  uiState = { manualReconnect: readManualReconnect(), paused: false, stillOfflineNotice: false };
  uiListeners.forEach((fn) => fn());
}
