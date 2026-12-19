import { createContext, useContext, useEffect, useState } from 'react';
import { deleteUser, onAuthStateChanged } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { auth, db, AUTH_SYNC_CHANNEL, signOutAndClearLocalData } from '../../lib/firebase';
import { PENDING_INVITE_STORAGE_KEY, verifyInviteCode } from '../../lib/authErrors';

type AuthContextType = {
  user: User | null;
  loading: boolean;
};

const AuthContext = createContext<AuthContextType>({ user: null, loading: true });

function readPendingInviteUid(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function clearPendingInviteUid(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingInviteUid, setPendingInviteUid] = useState<string | null>(readPendingInviteUid);
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [verifyingInvite, setVerifyingInvite] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setPendingInviteUid(currentUser ? readPendingInviteUid() : null);
      setLoading(false);
    });

    return unsubscribe;
  }, []);

  // Multi-tab sign-out coordination so IndexedDB locks release cleanly across open tabs
  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'sign-out') {
        clearPendingInviteUid();
        setPendingInviteUid(null);
        setUser(null);
        // Reloading releases Firestore multi-tab IndexedDB locks cleanly
        if (typeof window.location?.reload === 'function') {
          window.location.reload();
        }
      }
    };
    return () => {
      channel.close();
    };
  }, []);

  const requiresInviteGate = Boolean(user && pendingInviteUid && pendingInviteUid === user.uid);

  const handleCompleteGoogleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setInviteError('');
    setVerifyingInvite(true);
    try {
      const check = await verifyInviteCode(inviteCodeInput);
      if (!check.valid) {
        setInviteError(
          check.error || 'Invalid invite code. Ask your group leader for the current code.',
        );
        return;
      }
      await setDoc(
        doc(db, 'userProfiles', user.uid),
        {
          userId: user.uid,
          displayName: user.displayName || 'Church Member',
          knownPreachers: [],
          knownTags: [],
          themePreference: 'auto',
          inviteVerified: true,
        },
        { merge: true },
      );
      clearPendingInviteUid();
      setPendingInviteUid(null);
      setInviteCodeInput('');
    } catch {
      setInviteError('Unable to complete signup right now. Please try again.');
    } finally {
      setVerifyingInvite(false);
    }
  };

  const handleCancelGoogleInvite = async () => {
    clearPendingInviteUid();
    setPendingInviteUid(null);
    if (user) {
      try {
        await deleteUser(user);
      } catch {
        await signOutAndClearLocalData();
      }
    }
  };

  return (
    <AuthContext.Provider value={{ user: requiresInviteGate ? null : user, loading }}>
      {!loading &&
        (requiresInviteGate ? (
          <div className="flex min-h-screen items-center justify-center p-4 bg-background">
            <div className="w-full max-w-sm space-y-5 bg-card p-6 rounded-2xl shadow-lg border border-border">
              <div className="text-center">
                <h2 className="text-xl font-bold text-foreground">Church Invite Code Required</h2>
                <p className="text-sm text-muted-foreground mt-1.5">
                  Enter the invite code from your church group leader to finish creating your account.
                </p>
              </div>
              {inviteError && (
                <div className="bg-destructive/15 text-destructive text-sm p-3 rounded-lg" role="alert">
                  {inviteError}
                </div>
              )}
              <form onSubmit={handleCompleteGoogleInvite} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-foreground" htmlFor="google-invite-code">
                    Church Invite Code
                  </label>
                  <input
                    id="google-invite-code"
                    type="text"
                    autoComplete="off"
                    value={inviteCodeInput}
                    onChange={(e) => setInviteCodeInput(e.target.value)}
                    placeholder="Ask your group leader"
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={verifyingInvite}
                  className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 disabled:opacity-50"
                >
                  {verifyingInvite ? 'Verifying...' : 'Continue'}
                </button>
                <button
                  type="button"
                  onClick={handleCancelGoogleInvite}
                  className="w-full h-9 rounded-md border border-border text-sm font-medium text-muted-foreground hover:bg-muted"
                >
                  Cancel
                </button>
              </form>
            </div>
          </div>
        ) : (
          children
        ))}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
