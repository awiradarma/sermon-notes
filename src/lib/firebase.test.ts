import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({ name: 'app' })),
  signOut: vi.fn().mockResolvedValue(undefined),
  getAuth: vi.fn(),
  initializeFirestore: vi.fn(() => ({ name: 'db' })),
  persistentLocalCache: vi.fn((o: unknown) => ({ cache: o })),
  persistentMultipleTabManager: vi.fn(() => 'multi-tab'),
  persistentSingleTabManager: vi.fn((o?: unknown) => ({ singleTab: o })),
  terminate: vi.fn().mockResolvedValue(undefined),
  clearIndexedDbPersistence: vi.fn().mockResolvedValue(undefined),
  disableNetwork: vi.fn().mockResolvedValue(undefined),
  enableNetwork: vi.fn().mockResolvedValue(undefined),
  waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('firebase/app', () => ({ initializeApp: mocks.initializeApp }));
vi.mock('firebase/auth', () => ({
  getAuth: mocks.getAuth,
}));
vi.mock('firebase/firestore', () => ({
  initializeFirestore: mocks.initializeFirestore,
  persistentLocalCache: mocks.persistentLocalCache,
  persistentMultipleTabManager: mocks.persistentMultipleTabManager,
  persistentSingleTabManager: mocks.persistentSingleTabManager,
  terminate: mocks.terminate,
  clearIndexedDbPersistence: mocks.clearIndexedDbPersistence,
  disableNetwork: mocks.disableNetwork,
  enableNetwork: mocks.enableNetwork,
  waitForPendingWrites: mocks.waitForPendingWrites,
}));

describe('firebase bootstrap & multi-tab sign-out persistence cleanup', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.signOut.mockResolvedValue(undefined);
    mocks.terminate.mockResolvedValue(undefined);
    mocks.clearIndexedDbPersistence.mockResolvedValue(undefined);
    mocks.getAuth.mockReturnValue({ name: 'auth', signOut: mocks.signOut });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('falls back to demo config when env vars are missing', async () => {
    for (const k of [
      'API_KEY',
      'AUTH_DOMAIN',
      'PROJECT_ID',
      'STORAGE_BUCKET',
      'MESSAGING_SENDER_ID',
      'APP_ID',
    ]) {
      vi.stubEnv(`VITE_FIREBASE_${k}`, '');
    }
    await import('./firebase');
    expect(mocks.initializeApp).toHaveBeenCalledWith({
      apiKey: 'demo-api-key',
      authDomain: 'demo-auth-domain',
      projectId: 'demo-project-id',
      storageBucket: 'demo-storage',
      messagingSenderId: 'demo-sender',
      appId: 'demo-app-id',
    });
  });

  it('uses env vars when provided', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'k');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'p');
    await import('./firebase');
    expect(mocks.initializeApp).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'k', projectId: 'p' }),
    );
  });

  it('exports app, auth and a multi-tab persistent Firestore', async () => {
    const mod = await import('./firebase');
    expect(mod.app).toEqual({ name: 'app' });
    expect(mod.auth).toMatchObject({ name: 'auth' });
    expect(mod.db).toEqual({ name: 'db' });
    expect(mocks.persistentLocalCache).toHaveBeenCalledWith({ tabManager: 'multi-tab' });
    expect(mocks.initializeFirestore).toHaveBeenCalledWith(
      { name: 'app' },
      { localCache: { cache: { tabManager: 'multi-tab' } } },
    );
    expect(mod.ACTIVE_TAB_MANAGER).toBe('persistentMultipleTabManager');
  });

  it('uses persistentSingleTabManager({ forceOwnership: true }) in standalone iOS PWA mode to prevent leader lease starvation', async () => {
    const origStandalone = Object.getOwnPropertyDescriptor(window.navigator, 'standalone');
    Object.defineProperty(window.navigator, 'standalone', {
      configurable: true,
      value: true,
    });
    try {
      const mod = await import('./firebase');
      expect(mod.isStandalonePwa()).toBe(true);
      expect(mod.ACTIVE_TAB_MANAGER).toBe('persistentSingleTabManager');
      expect(mocks.persistentSingleTabManager).toHaveBeenCalledWith({ forceOwnership: true });
      expect(mocks.persistentMultipleTabManager).not.toHaveBeenCalled();
    } finally {
      if (origStandalone) {
        Object.defineProperty(window.navigator, 'standalone', origStandalone);
      } else {
        delete (window.navigator as unknown as Record<string, unknown>).standalone;
      }
    }
  });

  it('broadcasts sign-out across tabs, clears user storage, and clears Firestore IndexedDB', async () => {
    const posted: unknown[] = [];
    const closeSpy = vi.fn();
    class FakeBroadcastChannel {
      name: string;
      constructor(name: string) {
        this.name = name;
      }
      postMessage(msg: unknown) {
        posted.push({ channel: this.name, msg });
      }
      close() {
        closeSpy();
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    localStorage.setItem('sanctuary_display_name_u1', 'Andre');
    localStorage.setItem('sanctuary_advanced_views_u1', 'true');

    const mod = await import('./firebase');
    await mod.signOutAndClearLocalData();

    expect(posted).toEqual([{ channel: mod.AUTH_SYNC_CHANNEL, msg: { type: 'sign-out' } }]);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.terminate).toHaveBeenCalledWith(mod.db);
    expect(mocks.clearIndexedDbPersistence).toHaveBeenCalledWith(mod.db);
    expect(localStorage.getItem('sanctuary_display_name_u1')).toBeNull();
    expect(localStorage.getItem('sanctuary_advanced_views_u1')).toBeNull();
  });

  it('clears the in-memory ESV & non-ESV session scripture cache on sign-out', async () => {
    const firebaseMod = await import('./firebase');
    const bibleApi = await import('./bibleApi');

    bibleApi.setCachedScripture(
      'Luke 2:1-20',
      {
        ref: 'Luke 2:1-20',
        version: 'ESV',
        html: '<p>In those days a decree went out...</p>',
        copyright: 'ESV Copyright',
      },
      'ESV',
    );
    expect(bibleApi.getCachedScripture('Luke 2:1-20', 'ESV')).not.toBeNull();
    expect(bibleApi.getEsvSessionCacheSize()).toBe(1);

    await firebaseMod.signOutAndClearLocalData();

    expect(bibleApi.getCachedScripture('Luke 2:1-20', 'ESV')).toBeNull();
    expect(bibleApi.getEsvSessionCacheSize()).toBe(0);
  });
});
