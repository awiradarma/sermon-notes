import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const authMockState = vi.hoisted(() => ({
  user: {
    uid: 'u-yahoo',
    email: 'member@yahoo.com',
    emailVerified: false,
    reload: vi.fn(),
  },
  emailVerified: false,
  refreshUser: vi.fn(),
}));

const sendEmailVerificationMock = vi.hoisted(() => vi.fn());

vi.mock('firebase/auth', () => ({
  sendEmailVerification: sendEmailVerificationMock,
}));

vi.mock('../../lib/firebase', () => ({
  auth: {
    get currentUser() {
      return authMockState.user;
    },
  },
  db: {},
  signOutAndClearLocalData: vi.fn(),
}));

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    user: authMockState.user,
    loading: false,
    emailVerified: authMockState.emailVerified,
    refreshUser: authMockState.refreshUser,
  }),
}));

vi.mock('../../lib/hooks', () => ({
  useNotes: () => ({ notes: [], updateNote: vi.fn() }),
  usePlanProgress: () => ({
    progress: null,
    startDate: '2027-01-01',
    updateStartDate: vi.fn(),
  }),
  useUserProfile: () => ({
    displayName: 'Member',
    advancedViews: false,
    defaultReflectionPublic: false,
    updateUserProfile: vi.fn(),
  }),
}));

vi.mock('../theme-provider', () => ({
  useTheme: () => ({ theme: 'system', setTheme: vi.fn() }),
}));

import { SettingsView } from './SettingsView';
import {
  MANUAL_RECONNECT_STORAGE_KEY,
  resetFirestoreNetworkForTests,
} from '../../lib/firestoreNetwork';

describe('SettingsView email verification check ("I\'ve verified")', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetFirestoreNetworkForTests();
    authMockState.user = {
      uid: 'u-yahoo',
      email: 'member@yahoo.com',
      emailVerified: false,
      reload: vi.fn().mockResolvedValue(undefined),
    };
    authMockState.emailVerified = false;
    authMockState.refreshUser.mockReset();
    sendEmailVerificationMock.mockReset().mockResolvedValue(undefined);
  });

  it('shows loading state and "Still not verified yet" message when reload returns unverified', async () => {
    authMockState.refreshUser.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(false), 20)),
    );

    const user = userEvent.setup();
    render(<SettingsView preferredBibleId="ESV" onSaveBiblePrefs={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /I've verified/i }));
    expect(screen.getByRole('button', { name: /Checking/i })).toBeDisabled();

    await waitFor(() => {
      expect(authMockState.refreshUser).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('verification-check-feedback')).toHaveTextContent(
        'Still not verified yet — check inbox/spam, or resend.',
      );
      expect(screen.getByRole('button', { name: /I've verified/i })).toBeEnabled();
    });
  });

  it('clears the verification banner and shows confirmation when reload confirms emailVerified=true', async () => {
    authMockState.refreshUser.mockResolvedValueOnce(true);

    const user = userEvent.setup();
    render(<SettingsView preferredBibleId="ESV" onSaveBiblePrefs={vi.fn()} />);

    expect(screen.getByTestId('email-verification-banner')).toHaveTextContent(
      "Check your spam/junk folder if you don't see it.",
    );
    await user.click(screen.getByRole('button', { name: /I've verified/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('email-verification-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId('email-verified-confirmation')).toHaveTextContent(
        /Email verified/i,
      );
    });
  });

  it('persists Manual reconnect toggle in localStorage (default ON, preserves stored OFF)', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SettingsView preferredBibleId="ESV" onSaveBiblePrefs={vi.fn()} />);

    const toggle = screen.getByRole('switch', { name: 'Manual reconnect' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(window.localStorage.getItem(MANUAL_RECONNECT_STORAGE_KEY)).toBe('false');

    // Remount with stored 'false' preserved
    unmount();
    resetFirestoreNetworkForTests();
    render(<SettingsView preferredBibleId="ESV" onSaveBiblePrefs={vi.fn()} />);
    const remountedToggle = screen.getByRole('switch', { name: 'Manual reconnect' });
    expect(remountedToggle).toHaveAttribute('aria-checked', 'false');

    await user.click(remountedToggle);
    expect(remountedToggle).toHaveAttribute('aria-checked', 'true');
    expect(window.localStorage.getItem(MANUAL_RECONNECT_STORAGE_KEY)).toBe('true');
  });
});
