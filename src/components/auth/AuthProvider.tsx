import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { deleteUser, onAuthStateChanged } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, AUTH_SYNC_CHANNEL, signOutAndClearLocalData } from '../../lib/firebase';
import {
  consumeVerifiedInviteHash,
  isAccountGrandfathered,
  isRollingBackNewGoogleUser,
  PENDING_INVITE_STORAGE_KEY,
  verifyInviteCode,
} from '../../lib/authErrors';

type AuthContextType = {
  user: User | null;
  loading: boolean;
  emailVerified: boolean;
  refreshUser: () => Promise<boolean>;
};

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  emailVerified: true,
  refreshUser: async () => false,
});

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
  const [emailVerifiedState, setEmailVerifiedState] = useState<boolean>(true);
  const [loading, setLoading] = useState(true);
  const [inviteGateRequired, setInviteGateRequired] = useState(false);
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [verifyingInvite, setVerifyingInvite] = useState(false);
  const authCheckSeqRef = useRef(0);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      const seq = ++authCheckSeqRef.current;

      if (!currentUser) {
        setUser(null);
        setEmailVerifiedState(true);
        setInviteGateRequired(false);
        setLoading(false);
        return;
      }

      setEmailVerifiedState(currentUser.emailVerified !== false);

      // Layer 1 rollback in progress (new Google user on Sign In tab being deleted):
      // keep user locked out so the app never flashes during deleteUser().
      if (isRollingBackNewGoogleUser()) {
        setUser(null);
        setInviteGateRequired(false);
        setLoading(false);
        return;
      }

      const pendingUid = readPendingInviteUid();
      const grandfathered =
        pendingUid !== currentUser.uid &&
        isAccountGrandfathered(currentUser.metadata?.creationTime);

      if (grandfathered) {
        setUser(currentUser);
        setInviteGateRequired(false);
        setLoading(false);
        return;
      }

      // Layer 2: Post-cutoff account (created >= INVITE_GATE_CUTOFF_ISO) or pending rollback.
      // Must hold a Firestore-rules-verified `userProfiles/{uid}.inviteVerified === true`.
      setUser(currentUser);
      setLoading(true);

      const handoffHash = consumeVerifiedInviteHash();
      void (async () => {
        try {
          if (handoffHash) {
            await setDoc(
              doc(db, 'userProfiles', currentUser.uid),
              {
                userId: currentUser.uid,
                displayName: currentUser.displayName || 'Church Member',
                knownPreachers: [],
                knownTags: [],
                themePreference: 'auto',
                advancedViews: false,
                inviteVerified: true,
                inviteCodeHash: handoffHash,
              },
              { merge: true },
            );
            if (seq !== authCheckSeqRef.current) return;
            clearPendingInviteUid();
            setInviteGateRequired(false);
            setLoading(false);
            return;
          }

          const snap = await getDoc(doc(db, 'userProfiles', currentUser.uid));
          if (seq !== authCheckSeqRef.current) return;
          const isVerified = snap.exists() && snap.data()?.inviteVerified === true;
          if (isVerified) {
            clearPendingInviteUid();
            setInviteGateRequired(false);
          } else {
            setInviteGateRequired(true);
          }
          setLoading(false);
        } catch {
          if (seq !== authCheckSeqRef.current) return;
          // Fail closed for post-cutoff accounts if verification check fails
          setInviteGateRequired(true);
          setLoading(false);
        }
      })();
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
        setInviteGateRequired(false);
        setUser(null);
        if (typeof window.location?.reload === 'function') {
          window.location.reload();
        }
      }
    };
    return () => {
      channel.close();
    };
  }, []);

  const handleCompleteInviteGate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setInviteError('');
    setVerifyingInvite(true);
    try {
      const check = await verifyInviteCode(inviteCodeInput);
      if (!check.valid || !check.codeHash) {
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
          advancedViews: false,
          inviteVerified: true,
          inviteCodeHash: check.codeHash,
        },
        { merge: true },
      );
      clearPendingInviteUid();
      setInviteGateRequired(false);
      setInviteCodeInput('');
    } catch {
      setInviteError('Unable to complete signup right now. Please try again.');
    } finally {
      setVerifyingInvite(false);
    }
  };

  const handleCancelInviteGate = async () => {
    clearPendingInviteUid();
    setInviteGateRequired(false);
    if (user) {
      try {
        await deleteUser(user);
      } catch {
        await signOutAndClearLocalData();
      }
    }
  };

  const refreshUser = useCallback(async (): Promise<boolean> => {
    const target = auth.currentUser ?? user;
    if (!target) return false;
    if (typeof target.reload === 'function') {
      await target.reload();
    }
    const latest = auth.currentUser ?? target;
    const isVerified = latest.emailVerified === true;
    setEmailVerifiedState(latest.emailVerified !== false);
    setUser(latest);
    return isVerified;
  }, [user]);

  const requiresGate = Boolean(user && inviteGateRequired);

  return (
    <AuthContext.Provider
      value={{
        user: requiresGate ? null : user,
        loading,
        emailVerified: emailVerifiedState,
        refreshUser,
      }}
    >
      {!loading &&
        (requiresGate ? (
          <div
            data-testid="invite-gate-screen"
            className="flex min-h-screen items-center justify-center p-4 bg-background"
          >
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
              <form onSubmit={handleCompleteInviteGate} className="space-y-4">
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
                  onClick={handleCancelInviteGate}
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
