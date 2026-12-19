import { useState } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import { Mail, X } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { formatResendVerificationError } from '../../lib/authErrors';

const SNOOZE_STORAGE_PREFIX = 'sanctuary_verify_banner_snooze_until_';
const SNOOZE_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function isSnoozedForUser(uid: string, now: number = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(`${SNOOZE_STORAGE_PREFIX}${uid}`);
    if (!raw) return false;
    const untilMs = Number(raw);
    if (!Number.isFinite(untilMs)) return false;
    if (now < untilMs) return true;
    window.localStorage.removeItem(`${SNOOZE_STORAGE_PREFIX}${uid}`);
    return false;
  } catch {
    return false;
  }
}

function snoozeForUser(uid: string, now: number = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${SNOOZE_STORAGE_PREFIX}${uid}`,
      String(now + SNOOZE_DURATION_MS),
    );
  } catch {
    // Ignore storage errors
  }
}

/**
 * Soft, 30-day snoozable reminder for unverified email/password accounts.
 * Does not block reading, writing, sharing, or hearts.
 */
export function EmailVerificationBanner() {
  const authCtx = useAuth();
  const user = authCtx.user;
  const emailVerified =
    typeof authCtx.emailVerified === 'boolean'
      ? authCtx.emailVerified
      : user?.emailVerified !== false;

  const [dismissedUid, setDismissedUid] = useState<string | null>(() =>
    user?.uid && isSnoozedForUser(user.uid) ? user.uid : null,
  );
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  if (!user || emailVerified || user.emailVerified !== false) return null;

  // Exclude OAuth-only users if providerData explicitly lacks 'password'
  const providers = user.providerData;
  if (
    Array.isArray(providers) &&
    providers.length > 0 &&
    !providers.some((p) => p?.providerId === 'password')
  ) {
    return null;
  }

  if (dismissedUid === user.uid || isSnoozedForUser(user.uid)) return null;

  const handleResend = async () => {
    setSending(true);
    setResendError(null);
    setSent(false);
    try {
      await sendEmailVerification(user);
      setSent(true);
    } catch (err) {
      setResendError(formatResendVerificationError(err));
    } finally {
      setSending(false);
    }
  };

  const handleDismiss = () => {
    snoozeForUser(user.uid);
    setDismissedUid(user.uid);
  };

  return (
    <div
      role="status"
      data-testid="soft-email-verification-banner"
      className="shrink-0 w-full border-b border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200"
    >
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Mail className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <p className="leading-snug">
            Verify your email so you can recover your account if you forget your password. Check
            your spam/junk folder if you don&apos;t see it.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResend}
            disabled={sending}
            className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-60 transition-colors"
          >
            {sending ? 'Sending...' : sent ? 'Resent' : 'Resend'}
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss email verification reminder for 30 days"
            title="Remind me in 30 days"
            className="p-1 rounded-md text-amber-800/80 dark:text-amber-200/80 hover:bg-amber-500/20 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {resendError && (
        <p
          role="alert"
          data-testid="resend-verification-error"
          className="max-w-[1600px] mx-auto mt-1.5 text-[11px] font-medium text-destructive"
        >
          {resendError}
        </p>
      )}
    </div>
  );
}
