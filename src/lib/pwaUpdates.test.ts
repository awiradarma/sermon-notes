import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createPwaUpdateController,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_THROTTLE_MS,
  type RegisterSWCallbackOptions,
} from './pwaUpdates';

function createMockSwEnv(options?: { initialController?: object | null; onLine?: boolean }) {
  const docListeners: Record<string, Set<EventListener>> = {};
  const winListeners: Record<string, Set<EventListener>> = {};
  const swListeners: Record<string, Set<EventListener>> = {};

  let visibilityState: DocumentVisibilityState = 'visible';
  const doc = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      docListeners[type] = docListeners[type] || new Set();
      docListeners[type].add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      docListeners[type]?.delete(fn);
    }),
  } as unknown as Document;

  const win = {
    location: { reload: vi.fn() },
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      winListeners[type] = winListeners[type] || new Set();
      winListeners[type].add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      winListeners[type]?.delete(fn);
    }),
  } as unknown as Window;

  let onLine = options?.onLine ?? true;
  const serviceWorker = {
    controller: options && 'initialController' in options ? options.initialController : ({} as ServiceWorker),
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      swListeners[type] = swListeners[type] || new Set();
      swListeners[type].add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      swListeners[type]?.delete(fn);
    }),
  };

  const nav = {
    get onLine() {
      return onLine;
    },
    serviceWorker,
  } as unknown as Navigator;

  return {
    doc,
    win,
    nav,
    setVisibility: (next: DocumentVisibilityState) => {
      visibilityState = next;
      docListeners.visibilitychange?.forEach((fn) => fn(new Event('visibilitychange')));
    },
    triggerFocus: () => {
      winListeners.focus?.forEach((fn) => fn(new Event('focus')));
    },
    triggerControllerChange: () => {
      swListeners.controllerchange?.forEach((fn) => fn(new Event('controllerchange')));
    },
    setOnLine: (next: boolean) => {
      onLine = next;
    },
  };
}

describe('createPwaUpdateController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks registration.update() on visibilitychange->visible and focus, throttled to once per 15 minutes, plus 1-hour interval', async () => {
    const env = createMockSwEnv();
    let currentTime = 1_000_000;
    const regUpdate = vi.fn().mockResolvedValue(undefined);
    const registration = { update: regUpdate, waiting: null } as unknown as ServiceWorkerRegistration;
    let capturedOpts: RegisterSWCallbackOptions | undefined;

    const controller = createPwaUpdateController(
      (opts) => {
        capturedOpts = opts;
        return vi.fn().mockResolvedValue(undefined);
      },
      {
        win: env.win,
        doc: env.doc,
        nav: env.nav,
        now: () => currentTime,
      },
    );

    capturedOpts?.onRegisteredSW?.('/sw.js', registration);
    expect(regUpdate).not.toHaveBeenCalled();

    // Resume from recents: hidden -> visible triggers update within one visibility cycle
    env.setVisibility('hidden');
    expect(regUpdate).not.toHaveBeenCalled();
    env.setVisibility('visible');
    expect(regUpdate).toHaveBeenCalledTimes(1);

    // Immediate window focus + another visibility cycle within 15m are throttled
    env.triggerFocus();
    currentTime += UPDATE_CHECK_THROTTLE_MS - 1000;
    env.setVisibility('visible');
    expect(regUpdate).toHaveBeenCalledTimes(1);

    // Once 15 minutes elapse, focus triggers another check
    currentTime += 1000;
    env.triggerFocus();
    expect(regUpdate).toHaveBeenCalledTimes(2);

    // 1-hour interval while app stays open triggers another check
    currentTime += UPDATE_CHECK_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
    expect(regUpdate).toHaveBeenCalledTimes(3);

    // 1-hour interval while hidden skips check
    env.setVisibility('hidden');
    currentTime += UPDATE_CHECK_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
    expect(regUpdate).toHaveBeenCalledTimes(3);

    controller.dispose();
  });

  it('surfaces waiting SW on onNeedRefresh without auto-reloading, and Update now sends SKIP_WAITING + reloads once', async () => {
    const env = createMockSwEnv();
    const reload = vi.fn();
    const updateSW = vi.fn().mockResolvedValue(undefined);
    const waitingWorker = { postMessage: vi.fn() } as unknown as ServiceWorker;
    const registration = {
      update: vi.fn().mockResolvedValue(undefined),
      waiting: waitingWorker,
    } as unknown as ServiceWorkerRegistration;
    let capturedOpts: RegisterSWCallbackOptions | undefined;

    const controller = createPwaUpdateController(
      (opts) => {
        capturedOpts = opts;
        return updateSW;
      },
      { win: env.win, doc: env.doc, nav: env.nav, reload },
    );

    capturedOpts?.onRegisteredSW?.('/sw.js', {
      ...registration,
      waiting: null,
    } as unknown as ServiceWorkerRegistration);

    expect(controller.getState()).toEqual({
      updateAvailable: false,
      dismissedForSession: false,
      isUpdating: false,
    });

    // Waiting worker arrives -> banner state flips, NO auto-reload
    capturedOpts?.onNeedRefresh?.();
    expect(controller.getState().updateAvailable).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    // User clicks Update now -> calls skipWaiting and reloads once when controllerchange + onNeedReload fire
    await controller.applyUpdate();
    expect(updateSW).toHaveBeenCalledWith(true);
    expect(reload).not.toHaveBeenCalled();

    env.triggerControllerChange();
    capturedOpts?.onNeedReload?.();
    expect(reload).toHaveBeenCalledTimes(1);

    controller.dispose();
  });

  it('never auto-reloads on external controllerchange (e.g. another tab) and ignores initial SW install claim', async () => {
    // 1. First-ever SW install (controller was null) must NOT prompt or reload
    const freshEnv = createMockSwEnv({ initialController: null });
    const freshReload = vi.fn();
    const freshController = createPwaUpdateController(() => vi.fn().mockResolvedValue(undefined), {
      win: freshEnv.win,
      doc: freshEnv.doc,
      nav: freshEnv.nav,
      reload: freshReload,
    });
    freshEnv.triggerControllerChange();
    expect(freshController.getState().updateAvailable).toBe(false);
    expect(freshReload).not.toHaveBeenCalled();
    freshController.dispose();

    // 2. Existing SW replaced externally -> sets updateAvailable, does NOT auto-reload, Update now reloads once
    const env = createMockSwEnv({ initialController: {} });
    const reload = vi.fn();
    const controller = createPwaUpdateController(() => vi.fn().mockResolvedValue(undefined), {
      win: env.win,
      doc: env.doc,
      nav: env.nav,
      reload,
    });

    env.triggerControllerChange();
    expect(controller.getState().updateAvailable).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    await controller.applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1);

    controller.dispose();
  });

  it('snoozes for the session only (no localStorage) and stays silent when offline or update() fails', async () => {
    window.localStorage.clear();
    const env = createMockSwEnv({ onLine: false });
    const regUpdate = vi.fn().mockRejectedValue(new Error('Network offline'));
    const registration = { update: regUpdate, waiting: null } as unknown as ServiceWorkerRegistration;
    let capturedOpts: RegisterSWCallbackOptions | undefined;

    const controller = createPwaUpdateController(
      (opts) => {
        capturedOpts = opts;
        return vi.fn().mockResolvedValue(undefined);
      },
      { win: env.win, doc: env.doc, nav: env.nav, now: () => 5000 },
    );

    capturedOpts?.onRegisteredSW?.('/sw.js', registration);
    capturedOpts?.onRegisterError?.(new Error('Offline SW error'));

    // Offline visibility check skips silently
    env.setVisibility('visible');
    expect(regUpdate).not.toHaveBeenCalled();

    // Online check whose update() rejects fails silently without throwing
    env.setOnLine(true);
    await expect(controller.checkForUpdate()).resolves.toBe(false);
    expect(regUpdate).toHaveBeenCalledTimes(1);

    // Waiting worker + Later snoozes in memory only
    capturedOpts?.onNeedRefresh?.();
    controller.dismissForSession();
    expect(controller.getState().dismissedForSession).toBe(true);
    expect(window.localStorage.length).toBe(0);

    controller.dispose();
  });
});
