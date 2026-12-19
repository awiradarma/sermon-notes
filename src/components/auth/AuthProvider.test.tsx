import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { User } from 'firebase/auth';

const authMocks = vi.hoisted(() => ({
  onAuthStateChanged: vi.fn(),
  deleteUser: vi.fn(),
}));

const firestoreMocks = vi.hoisted(() => ({
  doc: vi.fn((_db: unknown, col: string, id: string) => ({ col, id })),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
}));

vi.mock('firebase/auth', () => authMocks);
vi.mock('firebase/firestore', () => firestoreMocks);
vi.mock('../../lib/firebase', () => ({
  auth: { __auth: true },
  db: { __db: true },
  AUTH_SYNC_CHANNEL: 'sanctuary_auth_sync',
  signOutAndClearLocalData: vi.fn(),
}));

import { AuthProvider, useAuth } from './AuthProvider';
import { clearVerifiedInviteHash } from '../../lib/authErrors';

function Consumer() {
  const { user, loading } = useAuth();
  return (
    <div>
      <span data-testid="email">{user?.email ?? 'none'}</span>
      <span data-testid="loading">{String(loading)}</span>
    </div>
  );
}

describe('AuthProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.sessionStorage.clear();
    clearVerifiedInviteHash();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    authMocks.onAuthStateChanged.mockReset();
    authMocks.deleteUser.mockReset().mockResolvedValue(undefined);
    firestoreMocks.getDoc.mockReset().mockResolvedValue({ exists: () => false, data: () => undefined });
    firestoreMocks.setDoc.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hides children until initial auth state resolves, then exposes user', () => {
    let cb!: (user: User | null) => void;
    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      cb = fn;
      return vi.fn();
    });

    render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );
    expect(screen.queryByTestId('email')).not.toBeInTheDocument();

    act(() => cb({ uid: 'u1', email: 'pastor@church.org' } as User));
    expect(screen.getByTestId('email')).toHaveTextContent('pastor@church.org');
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
  });

  it('renders children with null user when signed out and unsubscribes on unmount', () => {
    const unsubscribe = vi.fn();
    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      fn(null);
      return unsubscribe;
    });

    const { unmount } = render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );
    expect(screen.getByTestId('email')).toHaveTextContent('none');

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('grandfathers pre-cutoff accounts unconditionally without hitting Firestore invite check', () => {
    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      fn({
        uid: 'existing-andre',
        email: 'andre@church.org',
        metadata: { creationTime: '2026-05-01T10:00:00Z' },
      } as unknown as User);
      return vi.fn();
    });

    render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );

    expect(screen.getByTestId('email')).toHaveTextContent('andre@church.org');
    expect(screen.queryByTestId('invite-gate-screen')).not.toBeInTheDocument();
    expect(firestoreMocks.getDoc).not.toHaveBeenCalled();
  });

  it('keeps post-cutoff orphan retry gated when sessionStorage is cleared and inviteVerified is absent, and unlocks once valid code is verified', async () => {
    const user = userEvent.setup();
    const postCutoffUser = {
      uid: 'orphan-google-user',
      email: 'orphan@gmail.com',
      displayName: 'Orphan User',
      metadata: { creationTime: '2026-12-20T12:00:00Z' },
    } as unknown as User;

    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      fn(postCutoffUser);
      return vi.fn();
    });

    // No profile doc in Firestore (abandoned/orphan account retrying in a fresh tab)
    firestoreMocks.getDoc.mockResolvedValueOnce({
      exists: () => false,
      data: () => undefined,
    });

    render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );

    // Must stay locked behind invite gate; app children must NOT render
    expect(await screen.findByTestId('invite-gate-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('email')).not.toBeInTheDocument();

    // Entering valid invite code verifies server-side, writes inviteVerified + inviteCodeHash, and unlocks
    const validHash = 'c'.repeat(64);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ valid: true, codeHash: validHash }), { status: 200 }),
    );
    await user.type(screen.getByLabelText(/Church Invite Code/i), 'GRACE-2027');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => {
      expect(firestoreMocks.setDoc).toHaveBeenCalledWith(
        { col: 'userProfiles', id: 'orphan-google-user' },
        expect.objectContaining({
          userId: 'orphan-google-user',
          inviteVerified: true,
          inviteCodeHash: validHash,
        }),
        { merge: true },
      );
      expect(screen.getByTestId('email')).toHaveTextContent('orphan@gmail.com');
    });
  });

  it('rolls back post-cutoff orphan account via deleteUser when Cancel is clicked on invite gate', async () => {
    const user = userEvent.setup();
    const orphanUser = {
      uid: 'orphan-2',
      email: 'orphan2@gmail.com',
      metadata: { creationTime: '2026-12-20T12:00:00Z' },
    } as unknown as User;

    authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, fn: (u: User | null) => void) => {
      fn(orphanUser);
      return vi.fn();
    });

    render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );

    expect(await screen.findByTestId('invite-gate-screen')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(authMocks.deleteUser).toHaveBeenCalledWith(orphanUser);
  });
});
