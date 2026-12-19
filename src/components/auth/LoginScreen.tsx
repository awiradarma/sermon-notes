import { useState } from 'react';
import { auth, db } from '../../lib/firebase';
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  sendPasswordResetEmail,
  sendEmailVerification,
  getAdditionalUserInfo,
  deleteUser,
} from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import {
  clearVerifiedInviteHash,
  formatGenericAuthError,
  GOOGLE_SIGNUP_PROMPT_KEY,
  PENDING_INVITE_STORAGE_KEY,
  setRollingBackNewGoogleUser,
  setVerifiedInviteHash,
  verifyInviteCode,
} from '../../lib/authErrors';

const GOOGLE_SIGNUP_REDIRECT_MESSAGE =
  'No existing account found for that Google address. Enter your church invite code below to create an account.';

function consumeGoogleSignupPrompt(): string {
  if (typeof window === 'undefined') return '';
  try {
    const msg = window.sessionStorage.getItem(GOOGLE_SIGNUP_PROMPT_KEY) || '';
    if (msg) window.sessionStorage.removeItem(GOOGLE_SIGNUP_PROMPT_KEY);
    return msg;
  } catch {
    return '';
  }
}

export function LoginScreen() {
  const [initialRedirectPrompt] = useState<string>(consumeGoogleSignupPrompt);
  const [isLogin, setIsLogin] = useState<boolean>(() => !initialRedirectPrompt);
  const [isResetMode, setIsResetMode] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState(initialRedirectPrompt);

  const initializeNewUserProfile = async (
    uid: string,
    displayName: string,
    codeHash?: string,
  ) => {
    if (!codeHash) return;
    try {
      await setDoc(
        doc(db, 'userProfiles', uid),
        {
          userId: uid,
          displayName: displayName || 'Church Member',
          knownPreachers: [],
          knownTags: [],
          themePreference: 'auto',
          advancedViews: false,
          inviteVerified: true,
          inviteCodeHash: codeHash,
        },
        { merge: true },
      );
    } catch {
      // If profile write is interrupted, AuthProvider's cutoff+inviteVerified gate catches on return
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');
    setSubmitting(true);

    try {
      if (isResetMode) {
        if (!email.trim()) {
          setError('Please enter your email address first.');
          return;
        }
        try {
          await sendPasswordResetEmail(auth, email.trim());
        } catch (err: unknown) {
          const code =
            typeof err === 'object' && err !== null && 'code' in err
              ? (err as { code?: string }).code
              : '';
          if (code !== 'auth/user-not-found') {
            throw err;
          }
        }
        setInfoMessage(
          'If an account exists for that email, a password reset link has been sent. Check your inbox (and spam folder).',
        );
        return;
      }

      if (isLogin) {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        const inviteCheck = await verifyInviteCode(inviteCode);
        if (!inviteCheck.valid) {
          setError(
            inviteCheck.error || 'Invalid invite code. Ask your group leader for the current code.',
          );
          return;
        }

        // Hand off verified hash to AuthProvider so onAuthStateChanged never races profile creation
        setVerifiedInviteHash(inviteCheck.codeHash ?? null);
        let cred;
        try {
          cred = await createUserWithEmailAndPassword(auth, email, password);
        } catch (signupErr) {
          clearVerifiedInviteHash();
          throw signupErr;
        }

        if (cred?.user) {
          await initializeNewUserProfile(
            cred.user.uid,
            cred.user.displayName || '',
            inviteCheck.codeHash,
          );
          try {
            await sendEmailVerification(cred.user);
            setInfoMessage(
              "Account created! We sent a verification email. Check your spam/junk folder if you don't see it.",
            );
          } catch {
            // Verification email can also be resent later from Settings/Editor
          }
        }
      }
    } catch (err: unknown) {
      setError(
        formatGenericAuthError(
          err,
          isResetMode ? 'reset' : isLogin ? 'login' : 'signup',
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleAuth = async () => {
    setError('');
    setInfoMessage('');
    setSubmitting(true);

    try {
      let verifiedCodeHash: string | undefined;
      if (!isLogin) {
        // Sign Up tab: verify invite code server-side BEFORE opening Google OAuth
        const inviteCheck = await verifyInviteCode(inviteCode);
        if (!inviteCheck.valid) {
          setError(
            inviteCheck.error || 'Invalid invite code. Ask your group leader for the current code.',
          );
          return;
        }
        verifiedCodeHash = inviteCheck.codeHash;
        setVerifiedInviteHash(verifiedCodeHash ?? null);
      }

      const provider = new GoogleAuthProvider();
      let cred;
      try {
        cred = await signInWithPopup(auth, provider);
      } catch (popupErr) {
        clearVerifiedInviteHash();
        throw popupErr;
      }

      const additionalInfo =
        cred && typeof getAdditionalUserInfo === 'function'
          ? getAdditionalUserInfo(cred)
          : null;
      const isNewUser = additionalInfo?.isNewUser === true;

      if (cred?.user && isNewUser) {
        if (verifiedCodeHash) {
          await initializeNewUserProfile(
            cred.user.uid,
            cred.user.displayName || '',
            verifiedCodeHash,
          );
        } else {
          // Layer 1: Brand-new Google account clicked Google from the Sign In tab without an invite code.
          // Immediately roll back (delete) the just-created Firebase user and redirect to Sign Up.
          setRollingBackNewGoogleUser(true);
          try {
            try {
              window.sessionStorage.setItem(
                GOOGLE_SIGNUP_PROMPT_KEY,
                GOOGLE_SIGNUP_REDIRECT_MESSAGE,
              );
            } catch {
              // Ignore storage errors
            }

            try {
              await deleteUser(cred.user);
            } catch {
              // If network drops before deleteUser completes, mark pending + sign out;
              // Layer 2 (AuthProvider cutoff + inviteVerified gate) catches any retry.
              try {
                window.sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, cred.user.uid);
              } catch {
                // Ignore storage errors
              }
              await auth.signOut().catch(() => {});
            }

            setIsLogin(false);
            setInfoMessage(GOOGLE_SIGNUP_REDIRECT_MESSAGE);
          } finally {
            setRollingBackNewGoogleUser(false);
          }
        }
      } else {
        clearVerifiedInviteHash();
      }
    } catch (err: unknown) {
      setError(formatGenericAuthError(err, 'google'));
    } finally {
      setSubmitting(false);
    }
  };

  const switchMode = (nextLogin: boolean) => {
    setIsResetMode(false);
    setIsLogin(nextLogin);
    setError('');
    setInfoMessage('');
  };

  return (
    <div className="flex min-h-[calc(100vh-8rem)] items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6 bg-card p-6 rounded-2xl shadow-lg border border-border">
        <div className="text-center">
          <h2 className="text-2xl font-bold tracking-tight text-foreground">
            {isResetMode
              ? 'Reset your password'
              : isLogin
                ? 'Welcome back'
                : 'Create an account'}
          </h2>
          <p className="text-sm text-muted-foreground mt-2">
            {isResetMode
              ? 'Enter your email and we will send a password reset link'
              : isLogin
                ? 'SanctuaryNotes stores your notes securely'
                : 'Enter your church invite code to join our reading group'}
          </p>
        </div>

        {error && (
          <div className="bg-destructive/15 text-destructive text-sm p-3 rounded-lg" role="alert">
            {error}
          </div>
        )}

        {infoMessage && (
          <div className="bg-primary/10 text-primary text-sm p-3 rounded-lg" role="status">
            {infoMessage}
          </div>
        )}

        <form onSubmit={handleEmailAuth} className="space-y-4">
          {!isResetMode && !isLogin && (
            <div className="space-y-2">
              <label className="text-sm font-medium leading-none" htmlFor="invite-code">
                Church Invite Code
              </label>
              <input
                id="invite-code"
                type="text"
                autoComplete="off"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                placeholder="Ask your group leader"
                required
              />
            </div>
          )}

          <div className="space-y-2">
            <label className="text-sm font-medium leading-none" htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              placeholder="you@example.com"
              required
            />
          </div>
          {!isResetMode && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium leading-none" htmlFor="password">Password</label>
                {isLogin && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsResetMode(true);
                      setError('');
                      setInfoMessage('');
                    }}
                    className="text-xs text-primary hover:underline underline-offset-4 font-medium"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                required
              />
            </div>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2 w-full shadow-sm hover:scale-[1.02] transition-transform"
          >
            {isResetMode ? 'Send Reset Email' : isLogin ? 'Sign In' : 'Sign Up'}
          </button>
        </form>

        {isResetMode ? (
          <div className="text-center text-sm">
            <button
              type="button"
              onClick={() => switchMode(true)}
              className="text-primary font-medium hover:underline underline-offset-4"
            >
              Back to Sign In
            </button>
          </div>
        ) : (
          <>
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-card px-2 text-muted-foreground">Or continue with</span>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogleAuth}
              className={`inline-flex items-center justify-center rounded-md text-sm font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 min-h-10 px-4 py-2 w-full hover:scale-[1.02] shadow-sm ${
                isLogin
                  ? 'border border-input bg-background hover:bg-accent hover:text-accent-foreground'
                  : 'border border-primary/40 bg-primary/5 text-foreground hover:bg-primary/10'
              }`}
            >
              <svg className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" focusable="false" data-prefix="fab" data-icon="google" role="img" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 488 512"><path fill="currentColor" d="M488 261.8C488 403.3 391.1 504 248 504 110.8 504 0 393.2 0 256S110.8 8 248 8c66.8 0 123 24.5 166.3 64.9l-67.5 64.9C258.5 52.6 94.3 116.6 94.3 256c0 86.5 69.1 156.6 153.7 156.6 98.2 0 135-70.4 140.8-106.9H248v-85.3h236.1c2.3 12.7 3.9 24.9 3.9 41.4z"></path></svg>
              <span>{isLogin ? 'Google' : 'Continue with Google (recommended for Gmail)'}</span>
            </button>

            <div className="text-center text-sm">
              <button type="button" onClick={() => switchMode(!isLogin)} className="text-primary font-medium hover:underline underline-offset-4">
                {isLogin ? "Don't have an account? Sign up" : "Already have an account? Sign in"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
