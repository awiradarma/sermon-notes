import { useSyncExternalStore } from 'react';
import * as firestore from 'firebase/firestore';
import { db } from './firebase';

export const NETWORK_SYNC_CHANNEL = 'sanctuary_network_sync';
export const WAIT_FOR_PENDING_WRITES_TIMEOUT_MS = 8_000;

type NetworkListener = () => void;
type ReconnectHandler = () => Promise<void> | void;

let initialized = false;
let currentOnline: boolean = readNavigatorOnline();
let lastObservedNavigatorOnline: boolean = currentOnline;
let firestoreNetworkEnabled: boolean | null = null;
let transitionChain: Promise<void> = Promise.resolve();
let onlineHandler: (() => void) | null = null;
let offlineHandler: (() => void) | null = null;

const statusListeners = new Set<NetworkListener>();
const reconnectHandlers = new Set<ReconnectHandler>();

function readNavigatorOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

function emitStatus(): void {
  statusListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function broadcastNetworkState(online: boolean): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(NETWORK_SYNC_CHANNEL);
    channel.postMessage({ type: online ? 'online' : 'offline' });
    channel.close();
  } catch {
    // Ignore BroadcastChannel errors
  }
}

function getFirestoreFn<K extends 'enableNetwork' | 'disableNetwork' | 'waitForPendingWrites'>(
  name: K,
): ((...args: unknown[]) => Promise<void>) | null {
  try {
    if (!Object.prototype.hasOwnProperty.call(firestore, name)) return null;
    const fn = firestore[name];
    return typeof fn === 'function' ? (fn as (...args: unknown[]) => Promise<void>) : null;
  } catch {
    return null;
  }
}

/**
 * Serialized, multi-tab-safe wrapper around Firestore disableNetwork / enableNetwork.
 * Deduplicates transitions so Firestore is never spammed on flaky radio flaps.
 */
export function setFirestoreNetworkEnabled(enabled: boolean): Promise<void> {
  if (firestoreNetworkEnabled === enabled) {
    return transitionChain;
  }
  firestoreNetworkEnabled = enabled;

  transitionChain = transitionChain
    .catch(() => {})
    .then(async () => {
      if (!db) return;
      try {
        if (enabled) {
          const enableFn = getFirestoreFn('enableNetwork');
          if (enableFn) {
            await enableFn(db);
          }
        } else {
          const disableFn = getFirestoreFn('disableNetwork');
          if (disableFn) {
            await disableFn(db);
          }
        }
      } catch {
        // Multi-tab lock / terminated / test environment: fail gracefully without breaking UI
      }
    });

  return transitionChain;
}

async function runReconnectFlushHandlers(): Promise<void> {
  const handlers = Array.from(reconnectHandlers);
  for (const handler of handlers) {
    try {
      await handler();
    } catch {
      // Handlers manage their own error state; never throw unhandled
    }
  }
}

function handleGoOffline(): void {
  const wasOnline = currentOnline;
  currentOnline = false;
  lastObservedNavigatorOnline = readNavigatorOnline();
  if (wasOnline) {
    emitStatus();
  }
  broadcastNetworkState(false);
  void setFirestoreNetworkEnabled(false);
}

function handleGoOnline(): void {
  const wasOnline = currentOnline;
  currentOnline = true;
  lastObservedNavigatorOnline = readNavigatorOnline();
  if (!wasOnline) {
    emitStatus();
  }
  broadcastNetworkState(true);
  void setFirestoreNetworkEnabled(true).then(() => {
    if (isOnline()) {
      return runReconnectFlushHandlers();
    }
  });
}

/**
 * Initializes browser online/offline listeners and gates Firestore network immediately
 * if starting in airplane mode (cold start offline). Idempotent.
 */
export function initNetworkController(): void {
  currentOnline = readNavigatorOnline();
  lastObservedNavigatorOnline = currentOnline;

  if (!initialized && typeof window !== 'undefined') {
    initialized = true;
    onlineHandler = () => handleGoOnline();
    offlineHandler = () => handleGoOffline();
    window.addEventListener('online', onlineHandler);
    window.addEventListener('offline', offlineHandler);
  }

  if (!currentOnline) {
    void setFirestoreNetworkEnabled(false);
  } else if (firestoreNetworkEnabled === false) {
    void setFirestoreNetworkEnabled(true);
  }
}

export function isOnline(): boolean {
  const navOnline = readNavigatorOnline();
  if (!initialized) {
    return navOnline;
  }
  // If navigator.onLine changed (e.g. after mobile PWA resume from suspension), sync immediately
  if (navOnline !== lastObservedNavigatorOnline) {
    lastObservedNavigatorOnline = navOnline;
    currentOnline = navOnline;
  }
  return currentOnline;
}

export function subscribeNetworkStatus(listener: NetworkListener): () => void {
  if (!initialized && typeof window !== 'undefined') {
    initNetworkController();
  }
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribeNetworkStatus,
    () => isOnline(),
    () => true,
  );
}

export function registerReconnectFlushHandler(handler: ReconnectHandler): () => void {
  if (!initialized && typeof window !== 'undefined') {
    initNetworkController();
  }
  reconnectHandlers.add(handler);
  return () => {
    reconnectHandlers.delete(handler);
  };
}

/**
 * Status-only bounded wait for Firestore pending writes. Never blocks saving or navigation.
 */
export async function waitForFirestoreSyncWithTimeout(
  timeoutMs: number = WAIT_FOR_PENDING_WRITES_TIMEOUT_MS,
): Promise<boolean> {
  const waitFn = getFirestoreFn('waitForPendingWrites');
  if (!isOnline() || !db || !waitFn) {
    return false;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const completed = await Promise.race<boolean>([
      waitFn(db).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    return completed;
  } catch {
    return false;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Manual "Sync now" trigger: enables network if online and runs reconnect flush handlers once.
 */
export async function triggerReconnectSync(): Promise<boolean> {
  currentOnline = readNavigatorOnline();
  if (!currentOnline) {
    return false;
  }
  await setFirestoreNetworkEnabled(true);
  await runReconnectFlushHandlers();
  return true;
}

export function resetNetworkControllerForTests(): void {
  if (typeof window !== 'undefined') {
    if (onlineHandler) window.removeEventListener('online', onlineHandler);
    if (offlineHandler) window.removeEventListener('offline', offlineHandler);
  }
  initialized = false;
  onlineHandler = null;
  offlineHandler = null;
  currentOnline = readNavigatorOnline();
  lastObservedNavigatorOnline = currentOnline;
  firestoreNetworkEnabled = null;
  transitionChain = Promise.resolve();
  statusListeners.clear();
  reconnectHandlers.clear();
}
