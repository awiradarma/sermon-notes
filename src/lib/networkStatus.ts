import { useSyncExternalStore } from 'react';
import { disableNetwork, enableNetwork, waitForPendingWrites } from 'firebase/firestore';
import { db } from './firebase';
import { recordTrace } from './perfTrace';

export const NETWORK_SYNC_CHANNEL = 'sanctuary_network_sync';
export const WAIT_FOR_PENDING_WRITES_TIMEOUT_MS = 8_000;
export const NETWORK_TRANSITION_TIMEOUT_MS = 5_000;

export interface FirestoreSyncWaitResult {
  status: 'synced' | 'timeout' | 'error' | 'offline';
  error?: unknown;
}

export interface NetworkTransitionRecord {
  target: 'enable' | 'disable';
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  status: 'in-progress' | 'ok' | 'timeout' | 'error';
  errorCode?: string;
  errorMessage?: string;
}

export interface NetworkDiagnostics {
  firestoreNetworkEnabled: boolean | null;
  currentOnline: boolean;
  transitionCount: number;
  lastTransition: NetworkTransitionRecord | null;
}

type NetworkListener = () => void;
type ReconnectHandler = () => Promise<void> | void;

let initialized = false;
let currentOnline: boolean = readNavigatorOnline();
let lastObservedNavigatorOnline: boolean = currentOnline;
let firestoreNetworkEnabled: boolean | null = null;
let transitionChain: Promise<void> = Promise.resolve();
let transitionCount = 0;
let lastTransition: NetworkTransitionRecord | null = null;
let onlineHandler: (() => void) | null = null;
let offlineHandler: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let pageshowHandler: (() => void) | null = null;
let focusHandler: (() => void) | null = null;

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

function runBoundedNetworkCall(
  fn: () => Promise<void>,
  timeoutMs: number,
): Promise<{ status: 'ok' } | { status: 'timeout' } | { status: 'error'; error: unknown }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      res: { status: 'ok' } | { status: 'timeout' } | { status: 'error'; error: unknown },
    ) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(res);
    };

    timer = setTimeout(() => {
      finish({ status: 'timeout' });
    }, Math.max(1, timeoutMs));

    try {
      Promise.resolve(fn()).then(
        () => finish({ status: 'ok' }),
        (err) => finish({ status: 'error', error: err }),
      );
    } catch (err) {
      finish({ status: 'error', error: err });
    }
  });
}

/**
 * Serialized, multi-tab-safe, bounded wrapper around Firestore disableNetwork / enableNetwork.
 * Every transition is bounded by `timeoutMs` (default 5s) so a hung IndexedDB lease or stalled
 * WebChannel can NEVER poison `transitionChain` or block subsequent `force: true` enable calls.
 */
export function setFirestoreNetworkEnabled(
  enabled: boolean,
  options?: { force?: boolean; timeoutMs?: number },
): Promise<void> {
  if (
    !options?.force &&
    firestoreNetworkEnabled === enabled &&
    lastTransition?.status !== 'timeout' &&
    lastTransition?.status !== 'error'
  ) {
    return transitionChain;
  }

  const target: 'enable' | 'disable' = enabled ? 'enable' : 'disable';
  const timeoutMs = options?.timeoutMs ?? NETWORK_TRANSITION_TIMEOUT_MS;
  firestoreNetworkEnabled = enabled;

  const prevChain = transitionChain;
  const nextChain = prevChain
    .catch(() => {})
    .then(async () => {
      if (!db) return;
      const startedMs = Date.now();
      transitionCount += 1;
      const record: NetworkTransitionRecord = {
        target,
        startedAt: new Date(startedMs).toISOString(),
        finishedAt: null,
        durationMs: null,
        status: 'in-progress',
      };
      lastTransition = record;

      const fn = enabled
        ? typeof enableNetwork === 'function'
          ? () => enableNetwork(db)
          : null
        : typeof disableNetwork === 'function'
          ? () => disableNetwork(db)
          : null;

      if (!fn) {
        record.status = 'ok';
        record.finishedAt = new Date().toISOString();
        record.durationMs = Date.now() - startedMs;
        return;
      }

      const outcome = await runBoundedNetworkCall(fn, timeoutMs);
      const finishedMs = Date.now();
      record.finishedAt = new Date(finishedMs).toISOString();
      record.durationMs = finishedMs - startedMs;

      if (outcome.status === 'ok') {
        record.status = 'ok';
        firestoreNetworkEnabled = enabled;
      } else if (outcome.status === 'timeout') {
        record.status = 'timeout';
        record.errorCode = 'timeout';
        record.errorMessage = `Firestore ${target}Network timed out after ${timeoutMs}ms`;
        // Do not claim network is enabled if enableNetwork timed out — allow future resume/Sync now to retry
        if (enabled) {
          firestoreNetworkEnabled = null;
        }
        console.warn(record.errorMessage);
      } else {
        record.status = 'error';
        const err = outcome.error;
        if (err && typeof err === 'object') {
          if ('code' in err && typeof (err as { code?: unknown }).code === 'string') {
            record.errorCode = (err as { code: string }).code;
          }
          if ('message' in err && typeof (err as { message?: unknown }).message === 'string') {
            record.errorMessage = (err as { message: string }).message;
          }
        }
        if (enabled) {
          firestoreNetworkEnabled = null;
        }
        console.error(
          `Firestore ${enabled ? 'enableNetwork' : 'disableNetwork'} failed:`,
          outcome.error,
        );
      }

      recordTrace('sync.network_transition', {
        durationMs: record.durationMs ?? undefined,
        meta: {
          target,
          status: record.status,
          ...(record.errorCode ? { errorCode: record.errorCode } : {}),
        },
      });
    });

  transitionChain = nextChain;
  return nextChain;
}

export function getNetworkDiagnostics(): NetworkDiagnostics {
  return {
    firestoreNetworkEnabled,
    currentOnline,
    transitionCount,
    lastTransition: lastTransition ? { ...lastTransition } : null,
  };
}

async function runReconnectFlushHandlers(): Promise<void> {
  const handlers = Array.from(reconnectHandlers);
  for (const handler of handlers) {
    try {
      await handler();
    } catch (err) {
      console.error('Reconnect flush handler failed:', err);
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

function handleGoOnline(options?: { forceEnable?: boolean }): void {
  const wasOnline = currentOnline;
  currentOnline = true;
  lastObservedNavigatorOnline = readNavigatorOnline();
  if (!wasOnline) {
    emitStatus();
  }
  broadcastNetworkState(true);
  void setFirestoreNetworkEnabled(true, { force: options?.forceEnable }).then(() => {
    if (isOnline()) {
      return runReconnectFlushHandlers();
    }
  });
}

function reconcileOnlineStateOnResume(): void {
  const navOnline = readNavigatorOnline();
  if (navOnline) {
    if (!currentOnline || firestoreNetworkEnabled === false) {
      // Missed 'online' event while iOS PWA was suspended: force-enable Firestore and flush once
      handleGoOnline({ forceEnable: true });
    } else {
      lastObservedNavigatorOnline = true;
    }
  } else if (currentOnline) {
    handleGoOffline();
  }
}

/**
 * Initializes browser online/offline and PWA resume listeners, and gates Firestore
 * network immediately if starting in airplane mode (cold start offline). Idempotent.
 */
export function initNetworkController(): void {
  currentOnline = readNavigatorOnline();
  lastObservedNavigatorOnline = currentOnline;

  if (!initialized && typeof window !== 'undefined') {
    initialized = true;
    onlineHandler = () => handleGoOnline();
    offlineHandler = () => handleGoOffline();
    pageshowHandler = () => reconcileOnlineStateOnResume();
    focusHandler = () => reconcileOnlineStateOnResume();
    visibilityHandler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        reconcileOnlineStateOnResume();
      }
    };
    window.addEventListener('online', onlineHandler);
    window.addEventListener('offline', offlineHandler);
    window.addEventListener('pageshow', pageshowHandler);
    window.addEventListener('focus', focusHandler);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', visibilityHandler);
    }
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
  // If navigator.onLine changed while suspended (missed iOS online/offline event),
  // schedule the full enable+flush / disable transition rather than silently flipping UI state.
  if (navOnline !== lastObservedNavigatorOnline) {
    lastObservedNavigatorOnline = navOnline;
    if (navOnline) {
      currentOnline = true;
      queueMicrotask(() => {
        if (readNavigatorOnline()) {
          handleGoOnline({ forceEnable: true });
        }
      });
    } else {
      currentOnline = false;
      queueMicrotask(() => {
        if (!readNavigatorOnline()) {
          handleGoOffline();
        }
      });
    }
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
 * Logs and returns specific status/error so callers can surface actionable diagnostics.
 */
export async function waitForFirestoreSyncWithTimeout(
  timeoutMs: number = WAIT_FOR_PENDING_WRITES_TIMEOUT_MS,
): Promise<FirestoreSyncWaitResult> {
  if (!isOnline()) {
    return { status: 'offline' };
  }
  if (!db || typeof waitForPendingWrites !== 'function') {
    return { status: 'error', error: new Error('Firestore waitForPendingWrites unavailable') };
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race<FirestoreSyncWaitResult>([
      waitForPendingWrites(db).then(() => ({ status: 'synced' as const })),
      new Promise<FirestoreSyncWaitResult>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timeout' as const }), timeoutMs);
      }),
    ]);
    if (result.status === 'timeout') {
      console.warn(`Firestore waitForPendingWrites timed out after ${timeoutMs}ms while online.`);
    }
    return result;
  } catch (err) {
    console.error('Firestore waitForPendingWrites failed:', err);
    return { status: 'error', error: err };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Manual "Sync now" / forced reconnect trigger: ALWAYS forces enableNetwork(db)
 * even if the cached flag already says true (can be stale after iOS suspension/update),
 * then runs reconnect flush handlers once.
 */
export async function triggerReconnectSync(): Promise<boolean> {
  currentOnline = readNavigatorOnline();
  lastObservedNavigatorOnline = currentOnline;
  if (!currentOnline) {
    return false;
  }
  await setFirestoreNetworkEnabled(true, { force: true });
  await runReconnectFlushHandlers();
  return true;
}

export function resetNetworkControllerForTests(): void {
  if (typeof window !== 'undefined') {
    if (onlineHandler) window.removeEventListener('online', onlineHandler);
    if (offlineHandler) window.removeEventListener('offline', offlineHandler);
    if (pageshowHandler) window.removeEventListener('pageshow', pageshowHandler);
    if (focusHandler) window.removeEventListener('focus', focusHandler);
  }
  if (typeof document !== 'undefined' && visibilityHandler) {
    document.removeEventListener('visibilitychange', visibilityHandler);
  }
  initialized = false;
  onlineHandler = null;
  offlineHandler = null;
  visibilityHandler = null;
  pageshowHandler = null;
  focusHandler = null;
  currentOnline = readNavigatorOnline();
  lastObservedNavigatorOnline = currentOnline;
  firestoreNetworkEnabled = null;
  transitionChain = Promise.resolve();
  transitionCount = 0;
  lastTransition = null;
  statusListeners.clear();
  reconnectHandlers.clear();
}
