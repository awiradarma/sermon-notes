/**
 * Auth error normalization, server-side church invite code verification,
 * and fixed production rollout cutoff for grandfathering pre-gate accounts.
 */

/**
 * Fixed UTC timestamp when the church invite-code registration gate was deployed
 * to production (v1.9.0 push/deploy: Dec 19, 2026 18:17:00 UTC).
 *
 * IMPORTANT: Keep this a static config constant — never derive from build time or
 * Date.now(). Any Firebase Auth account with `metadata.creationTime` strictly before
 * this timestamp is permanently grandfathered. Any account created at or after this
 * timestamp must have `userProfiles/{uid}.inviteVerified === true` (backed by a
 * rules-verified active `inviteCodeHash`) before accessing the app.
 */
export const INVITE_GATE_CUTOFF_ISO = '2026-12-19T18:17:00Z';
export const INVITE_GATE_CUTOFF_MS = Date.parse(INVITE_GATE_CUTOFF_ISO);

/**
 * Returns true if the account was created before the invite gate went live
 * (grandfathered existing user). Returns false for accounts created at/after
 * `INVITE_GATE_CUTOFF_ISO`.
 */
export function isAccountGrandfathered(creationTime?: string | null): boolean {
  if (!creationTime) return true;
  const createdMs = Date.parse(creationTime);
  if (!Number.isFinite(createdMs)) return false;
  return createdMs < INVITE_GATE_CUTOFF_MS;
}

export function formatGenericAuthError(
  err: unknown,
  mode: 'login' | 'signup' | 'reset' | 'google',
): string {
  const code =
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';

  if (code === 'auth/too-many-requests') {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error. Please check your connection and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Sign-in was cancelled.';
  }
  if (code === 'auth/weak-password') {
    return 'Password must be at least 6 characters.';
  }

  if (mode === 'login') {
    return 'Invalid email or password. Please try again.';
  }
  if (mode === 'signup') {
    return 'Unable to create account. Check your details or try signing in instead.';
  }
  if (mode === 'reset') {
    return 'Unable to send reset email right now. Please try again.';
  }
  return 'Sign-in failed. Please try again.';
}

export function formatResendVerificationError(err: unknown): string {
  const code =
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';

  if (code === 'auth/too-many-requests') {
    return 'Too many requests — please wait a few minutes before resending.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error — check your connection and try again.';
  }
  return 'Could not send verification email right now. Please try again later.';
}

export async function verifyInviteCode(
  code: string,
): Promise<{ valid: boolean; codeHash?: string; error?: string }> {
  const trimmed = code.trim();
  if (!trimmed) {
    return { valid: false, error: 'Please enter your church invite code.' };
  }

  try {
    const res = await fetch('/api/auth/verify-invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: trimmed }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      valid?: boolean;
      codeHash?: string;
      error?: string;
    };
    if (res.ok && data.valid === true) {
      return { valid: true, codeHash: data.codeHash };
    }
    return {
      valid: false,
      error: data.error || 'Invalid invite code. Ask your group leader for the current code.',
    };
  } catch {
    return {
      valid: false,
      error: 'Unable to verify invite code right now. Please try again.',
    };
  }
}

export const PENDING_INVITE_STORAGE_KEY = 'sanctuary_pending_invite_uid';
export const GOOGLE_SIGNUP_PROMPT_KEY = 'sanctuary_google_signup_prompt';

// Short-lived in-memory handoff between LoginScreen (which verified the invite code
// pre-signup) and AuthProvider (which persists `inviteVerified` + `inviteCodeHash`
// atomically as soon as Firebase Auth emits the newly created user).
let verifiedInviteHashHandoff: string | null = null;

export function setVerifiedInviteHash(codeHash: string | null): void {
  verifiedInviteHashHandoff = codeHash;
}

export function consumeVerifiedInviteHash(): string | null {
  const val = verifiedInviteHashHandoff;
  verifiedInviteHashHandoff = null;
  return val;
}

export function clearVerifiedInviteHash(): void {
  verifiedInviteHashHandoff = null;
}

// Tracks an in-progress immediate rollback of a new Google user who clicked Google
// from the Sign In tab so AuthProvider does not flash the app during deleteUser().
let rollingBackNewGoogleUser = false;

export function setRollingBackNewGoogleUser(active: boolean): void {
  rollingBackNewGoogleUser = active;
}

export function isRollingBackNewGoogleUser(): boolean {
  return rollingBackNewGoogleUser;
}
