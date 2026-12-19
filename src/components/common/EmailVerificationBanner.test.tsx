import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  useAuth: () => ({ user: authState.user, loading: false }),
}));

vi.mock('firebase/auth', () => ({
  sendEmailVerification: sendEmailVerificationMock,
}));

import { EmailVerificationBanner } from './EmailVerificationBanner';

describe('EmailVerificationBanner', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    sendEmailVerificationMock.mockReset().mockResolvedValue(undefined);
    authState.user = {
      uid: 'u-unverified',
      email: 'member@yahoo.com',
      emailVerified: false,
      providerData: [{ providerId: 'password' }],
    };
  });

  it('renders soft dismissible banner for unverified email/password users and allows resend + dismiss', async () => {
    const user = userEvent.setup();
    render(<EmailVerificationBanner />);

    expect(screen.getByTestId('soft-email-verification-banner')).toHaveTextContent(
      'Verify your email so you can recover your account if you forget your password.',
    );

    await user.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() => {
      expect(sendEmailVerificationMock).toHaveBeenCalledWith(authState.user);
      expect(screen.getByRole('button', { name: 'Resent' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Dismiss email verification reminder/i }));
    expect(screen.queryByTestId('soft-email-verification-banner')).not.toBeInTheDocument();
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
