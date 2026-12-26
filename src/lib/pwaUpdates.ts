import { useSyncExternalStore } from 'react';

export const UPDATE_CHECK_THROTTLE_MS = 15 * 60 * 1000; // 15 minutes
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const RELOAD_FALLBACK_TIMEOUT_MS = 2500;

export interface PwaUpdateState {
  updateAvailable: boolean;
  dismissedForSession: boolean;
  isUpdating: boolean;
}

export interface RegisterSWCallbackOptions {
  immediate?: boolean;
  onNeedRefresh?: () => void;
  onNeedReload?: () => void;
  onOfflineReady?: () => void;
  onRegisteredSW?: (swUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
  onRegisterError?: (error: unknown) => void;
}

export type RegisterSWFn = (
  options?: RegisterSWCallbackOptions,
) => (reloadPage?: boolean) => Promise<void>;

export interface PwaUpdateControllerDeps {
  win?: Window;
  doc?: Document;
  nav?: Navigator;
  now?: () => number;
  reload?: () => void;
  throttleMs?: number;
  intervalMs?: number;
  reloadFallbackMs?: number;
}

export interface PwaUpdateController {
  getState: () => PwaUpdateState;
  subscribe: (listener: () => void) => () => void;
  checkForUpdate: () => Promise<boolean>;
  applyUpdate: () => Promise<void>;
  dismissForSession: () => void;
  dispose: () => void;
}

const DEFAULT_STATE: PwaUpdateState = {
  updateAvailable: false,
  dismissedForSession: false,
  isUpdating: false,
};

/**
 * Coordinates PWA service worker update checks and user-controlled activation:
 * - Periodically checks registration.update() on visibilitychange->visible and window focus
 *   (throttled to at most once per 15 minutes) plus a 1-hour interval while open.
 * - Never auto-reloads when a new SW arrives or takes control externally.
 * - Reloads at most once when the user explicitly triggers applyUpdate().
 * - Silent on offline/network errors.
 */
export function createPwaUpdateController(
  registerSWImpl: RegisterSWFn,
  deps: PwaUpdateControllerDeps = {},
): PwaUpdateController {
  const win = deps.win ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = deps.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const nav = deps.nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const now = deps.now ?? (() => Date.now());
  const reload = deps.reload ?? (() => win?.location.reload());
  const throttleMs = deps.throttleMs ?? UPDATE_CHECK_THROTTLE_MS;
  const intervalMs = deps.intervalMs ?? UPDATE_CHECK_INTERVAL_MS;
  const reloadFallbackMs = deps.reloadFallbackMs ?? RELOAD_FALLBACK_TIMEOUT_MS;

  let state: PwaUpdateState = { ...DEFAULT_STATE };
  const listeners = new Set<() => void>();

  let registration: ServiceWorkerRegistration | undefined;
  let updateServiceWorkerFn: ((reloadPage?: boolean) => Promise<void>) | undefined;
  let lastCheckAt = 0;
  let hasReloaded = false;
  let controllerChangedExternally = false;
  let hasWaitingWorker = false;
  let reloadFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  const serviceWorkerContainer =
    nav && 'serviceWorker' in nav ? nav.serviceWorker : undefined;
  let hadController = Boolean(serviceWorkerContainer?.controller);

  const emit = () => {
    listeners.forEach((listener) => listener());
  };

  const setState = (patch: Partial<PwaUpdateState>) => {
    const next: PwaUpdateState = { ...state, ...patch };
    if (
      next.updateAvailable === state.updateAvailable &&
      next.dismissedForSession === state.dismissedForSession &&
      next.isUpdating === state.isUpdating
    ) {
      return;
    }
    state = next;
    emit();
  };

  const reloadOnce = () => {
    if (hasReloaded || disposed) return;
    hasReloaded = true;
    if (reloadFallbackTimer !== null) {
      clearTimeout(reloadFallbackTimer);
      reloadFallbackTimer = null;
    }
    try {
      reload();
    } catch {
      // Never throw on reload
    }
  };

  const handleControllerChanged = () => {
    if (disposed) return;
    // Ignore the very first SW claim on initial installation
    if (!hadController) {
      hadController = true;
      return;
    }
    if (state.isUpdating) {
      reloadOnce();
      return;
    }
    // External activation (e.g. another tab clicked Update now): never auto-reload;
    // surface the banner when safe so this tab reloads on user action.
    controllerChangedExternally = true;
    hasWaitingWorker = false;
    setState({ updateAvailable: true });
  };

  const checkForUpdate = async (): Promise<boolean> => {
    if (disposed || !registration || typeof registration.update !== 'function') {
      return false;
    }
    if (nav && nav.onLine === false) {
      return false;
    }
    const current = now();
    if (lastCheckAt > 0 && current - lastCheckAt < throttleMs) {
      return false;
    }
    lastCheckAt = current;
    try {
      await registration.update();
      return true;
    } catch {
      // Silent failure when offline or update check fails
      return false;
    }
  };

  const applyUpdate = async (): Promise<void> => {
    if (disposed || state.isUpdating) return;
    setState({ isUpdating: true, dismissedForSession: false });

    const waiting = registration?.waiting;
    if (controllerChangedExternally && !waiting && !hasWaitingWorker) {
      reloadOnce();
      return;
    }

    // Fallback in case controllerchange already happened or doesn't fire after SKIP_WAITING
    reloadFallbackTimer = setTimeout(() => {
      reloadOnce();
    }, reloadFallbackMs);

    try {
      if (updateServiceWorkerFn) {
        await updateServiceWorkerFn(true);
      } else if (waiting && typeof waiting.postMessage === 'function') {
        waiting.postMessage({ type: 'SKIP_WAITING' });
      } else {
        reloadOnce();
      }
    } catch {
      reloadOnce();
    }
  };

  const dismissForSession = () => {
    if (disposed) return;
    setState({ dismissedForSession: true });
  };

  const handleVisibilityChange = () => {
    if (doc?.visibilityState === 'visible') {
      void checkForUpdate();
    }
  };

  const handleWindowFocus = () => {
    void checkForUpdate();
  };

  try {
    updateServiceWorkerFn = registerSWImpl({
      immediate: true,
      onRegisteredSW: (_swUrl, reg) => {
        if (disposed) return;
        registration = reg;
        if (reg?.waiting) {
          hasWaitingWorker = true;
          setState({ updateAvailable: true });
        }
      },
      onNeedRefresh: () => {
        if (disposed) return;
        hasWaitingWorker = true;
        setState({ updateAvailable: true });
      },
      onNeedReload: () => {
        // Explicit handler prevents vite-plugin-pwa from ever calling window.location.reload() unprompted
        handleControllerChanged();
      },
      onRegisterError: () => {
        // Silent when offline or SW registration is unavailable
      },
    });
  } catch {
    // Silent failure if SW registration throws
  }

  doc?.addEventListener('visibilitychange', handleVisibilityChange);
  win?.addEventListener('focus', handleWindowFocus);
  serviceWorkerContainer?.addEventListener?.('controllerchange', handleControllerChanged);

  if (intervalMs > 0) {
    intervalTimer = setInterval(() => {
      if (doc && doc.visibilityState === 'hidden') return;
      void checkForUpdate();
    }, intervalMs);
  }

  const dispose = () => {
    disposed = true;
    doc?.removeEventListener('visibilitychange', handleVisibilityChange);
    win?.removeEventListener('focus', handleWindowFocus);
    serviceWorkerContainer?.removeEventListener?.('controllerchange', handleControllerChanged);
    if (intervalTimer !== null) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
    if (reloadFallbackTimer !== null) {
      clearTimeout(reloadFallbackTimer);
      reloadFallbackTimer = null;
    }
    listeners.clear();
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    checkForUpdate,
    applyUpdate,
    dismissForSession,
    dispose,
  };
}

// Singleton store wired by src/main.tsx at runtime
let activeController: PwaUpdateController | null = null;
const storeListeners = new Set<() => void>();
let unsubscribeActive: (() => void) | null = null;

function notifyStoreListeners() {
  storeListeners.forEach((listener) => listener());
}

export function initPwaUpdates(
  registerSWImpl: RegisterSWFn,
  deps?: PwaUpdateControllerDeps,
): PwaUpdateController {
  unsubscribeActive?.();
  activeController?.dispose();
  activeController = createPwaUpdateController(registerSWImpl, deps);
  unsubscribeActive = activeController.subscribe(notifyStoreListeners);
  notifyStoreListeners();
  return activeController;
}

export function resetPwaUpdatesForTests(): void {
  unsubscribeActive?.();
  unsubscribeActive = null;
  activeController?.dispose();
  activeController = null;
  notifyStoreListeners();
}

export function getPwaUpdateSnapshot(): PwaUpdateState {
  return activeController ? activeController.getState() : DEFAULT_STATE;
}

export function subscribePwaUpdate(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

export function applyPwaUpdate(): Promise<void> {
  return activeController ? activeController.applyUpdate() : Promise.resolve();
}

export function dismissPwaUpdateForSession(): void {
  activeController?.dismissForSession();
}

export function usePwaUpdate() {
  const state = useSyncExternalStore(
    subscribePwaUpdate,
    getPwaUpdateSnapshot,
    () => DEFAULT_STATE,
  );
  return {
    ...state,
    applyUpdate: applyPwaUpdate,
    dismissForSession: dismissPwaUpdateForSession,
  };
}
