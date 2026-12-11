import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({ name: 'app' })),
  getAuth: vi.fn(() => ({ name: 'auth' })),
  initializeFirestore: vi.fn(() => ({ name: 'db' })),
  persistentLocalCache: vi.fn((o: unknown) => ({ cache: o })),
  persistentMultipleTabManager: vi.fn(() => 'multi-tab'),
}))

vi.mock('firebase/app', () => ({ initializeApp: mocks.initializeApp }))
vi.mock('firebase/auth', () => ({ getAuth: mocks.getAuth }))
vi.mock('firebase/firestore', () => ({
  initializeFirestore: mocks.initializeFirestore,
  persistentLocalCache: mocks.persistentLocalCache,
  persistentMultipleTabManager: mocks.persistentMultipleTabManager,
}))

describe('firebase bootstrap', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('falls back to demo config when env vars are missing', async () => {
    for (const k of [
      'API_KEY',
      'AUTH_DOMAIN',
      'PROJECT_ID',
      'STORAGE_BUCKET',
      'MESSAGING_SENDER_ID',
      'APP_ID',
    ]) {
      vi.stubEnv(`VITE_FIREBASE_${k}`, '')
    }
    await import('./firebase')
    expect(mocks.initializeApp).toHaveBeenCalledWith({
      apiKey: 'demo-api-key',
      authDomain: 'demo-auth-domain',
      projectId: 'demo-project-id',
      storageBucket: 'demo-storage',
      messagingSenderId: 'demo-sender',
      appId: 'demo-app-id',
    })
  })

  it('uses env vars when provided', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'k')
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'p')
    await import('./firebase')
    expect(mocks.initializeApp).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'k', projectId: 'p' }),
    )
  })

  it('exports app, auth and a multi-tab persistent Firestore', async () => {
    const mod = await import('./firebase')
    expect(mod.app).toEqual({ name: 'app' })
    expect(mod.auth).toEqual({ name: 'auth' })
    expect(mod.db).toEqual({ name: 'db' })
    expect(mocks.persistentLocalCache).toHaveBeenCalledWith({ tabManager: 'multi-tab' })
    expect(mocks.initializeFirestore).toHaveBeenCalledWith(
      { name: 'app' },
      { localCache: { cache: { tabManager: 'multi-tab' } } },
    )
  })
})
