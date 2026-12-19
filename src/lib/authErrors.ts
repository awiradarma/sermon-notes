/**
 * Maps Firebase Auth error codes to generic, non-enumerating user messages
 * and verifies church invite codes server-side via `/api/auth/verify-invite`.
 */

export function formatGenericAuthError(err: unknown, mode: 'login' | 'signup' | 'reset' | 'google'): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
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

export async function verifyInviteCode(
  code: string,
): Promise<{ valid: boolean; error?: string }> {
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
    const data = (await res.json().catch(() => ({}))) as { valid?: boolean; error?: string };
    if (res.ok && data.valid === true) {
      return { valid: true };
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
