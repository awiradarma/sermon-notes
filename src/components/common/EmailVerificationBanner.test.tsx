import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const authState = vi.hoisted(() => ({
  user: null as null | {
    uid: string;
    email: string;
    emailVerified: boolean;
    providerData?: Array<{ providerId: string }>;
  },
}));

const sendEmailVerificationMock = vi.hoisted(() => vi.fn());

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    user: authState.user,
    loading: false,
    emailVerified: authState.user ? authState.user.emailVerified : true,
    refreshUser: vi.fn(),
  }),
}));

vi.mock('firebase/auth', () => ({
  sendEmailVerification: sendEmailVerificationMock,
}));

import { EmailVerificationBanner } from './EmailVerificationBanner';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

describe('EmailVerificationBanner (30-day per-account snooze)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    sendEmailVerificationMock.mockReset().mockResolvedValue(undefined);
    authState.user = {
      uid: 'u-unverified',
      email: 'member@yahoo.com',
      emailVerified: false,
      providerData: [{ providerId: 'password' }],
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders soft dismissible banner, stores 30-day snooze per account in localStorage, and isolates other accounts', async () => {
    const now = Date.UTC(2026, 11, 19, 19, 30, 0);
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const user = userEvent.setup();
    const { unmount } = render(<EmailVerificationBanner />);

    expect(screen.getByTestId('soft-email-verification-banner')).toHaveTextContent(
      "Verify your email so you can recover your account if you forget your password. Check your spam/junk folder if you don't see it.",
    );

    await user.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() => {
      expect(sendEmailVerificationMock).toHaveBeenCalledWith(authState.user);
      expect(screen.getByRole('button', { name: 'Resent' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Dismiss email verification reminder/i }));
    expect(screen.queryByTestId('soft-email-verification-banner')).not.toBeInTheDocument();

    const storedUntil = Number(
      window.localStorage.getItem('sanctuary_verify_banner_snooze_until_u-unverified'),
    );
    expect(storedUntil).toBe(now + THIRTY_DAYS_MS);
    unmount();

    // Still snoozed 29 days later on remount
    vi.spyOn(Date, 'now').mockReturnValue(now + THIRTY_DAYS_MS - 86_400_000);
    const { unmount: unmount2 } = render(<EmailVerificationBanner />);
    expect(screen.queryByTestId('soft-email-verification-banner')).not.toBeInTheDocument();
    unmount2();

    // Different account is NOT snoozed by u-unverified's dismissal
    authState.user = {
      uid: 'u-other',
      email: 'other@yahoo.com',
      emailVerified: false,
      providerData: [{ providerId: 'password' }],
    };
    const { unmount: unmount3 } = render(<EmailVerificationBanner />);
    expect(screen.getByTestId('soft-email-verification-banner')).toBeInTheDocument();
    unmount3();

    // Reappears for u-unverified after 30 days elapse
    authState.user = {
      uid: 'u-unverified',
      email: 'member@yahoo.com',
      emailVerified: false,
      providerData: [{ providerId: 'password' }],
    };
    vi.spyOn(Date, 'now').mockReturnValue(now + THIRTY_DAYS_MS + 1000);
    render(<EmailVerificationBanner />);
    expect(screen.getByTestId('soft-email-verification-banner')).toBeInTheDocument();
  });

  it('surfaces resend errors (including auth/too-many-requests) instead of hanging in sending state', async () => {
    sendEmailVerificationMock.mockRejectedValueOnce({
      code: 'auth/too-many-requests',
      message: 'Too many requests',
    });

    const user = userEvent.setup();
    render(<EmailVerificationBanner />);

    await user.click(screen.getByRole('button', { name: 'Resend' }));

    await waitFor(() => {
      expect(screen.getByTestId('resend-verification-error')).toHaveTextContent(
        /Too many requests — please wait a few minutes before resending\./i,
      );
      expect(screen.getByRole('button', { name: 'Resend' })).toBeEnabled();
    });
  });

  it('does not render for verified or Google OAuth accounts', () => {
    authState.user = {
      uid: 'u-google',
      email: 'member@gmail.com',
      emailVerified: true,
      providerData: [{ providerId: 'google.com' }],
    };
    render(<EmailVerificationBanner />);
    expect(screen.queryByTestId('soft-email-verification-banner')).not.toBeInTheDocument();
  });
});
