import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import type { User } from 'firebase/auth'

const authMocks = vi.hoisted(() => ({
  onAuthStateChanged: vi.fn(),
  deleteUser: vi.fn(),
}))

vi.mock('firebase/auth', () => authMocks)
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  setDoc: vi.fn(),
}))
vi.mock('../../lib/firebase', () => ({
  auth: { __auth: true },
  db: { __db: true },
  AUTH_SYNC_CHANNEL: 'sanctuary_auth_sync',
  signOutAndClearLocalData: vi.fn(),
}))

import { AuthProvider, useAuth } from './AuthProvider'

function Consumer() {
  const { user, loading } = useAuth()
  return (
    <div>
      <span data-testid="email">{user?.email ?? 'none'}</span>
      <span data-testid="loading">{String(loading)}</span>
    </div>
  )
}

describe('AuthProvider', () => {
  beforeEach(() => {
    authMocks.onAuthStateChanged.mockReset()
  })

  it('hides children until initial auth state resolves, then exposes user', () => {
    let cb!: (user: User | null) => void
    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      cb = fn
      return vi.fn()
    })

    render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    )
    expect(screen.queryByTestId('email')).not.toBeInTheDocument()

    act(() => cb({ uid: 'u1', email: 'pastor@church.org' } as User))
    expect(screen.getByTestId('email')).toHaveTextContent('pastor@church.org')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
  })

  it('renders children with null user when signed out and unsubscribes on unmount', () => {
    const unsubscribe = vi.fn()
    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      fn(null)
      return unsubscribe
    })

    const { unmount } = render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    )
    expect(screen.getByTestId('email')).toHaveTextContent('none')

    unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
