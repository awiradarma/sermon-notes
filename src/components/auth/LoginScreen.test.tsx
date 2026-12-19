import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const authMocks = vi.hoisted(() => ({
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  signInWithPopup: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  sendEmailVerification: vi.fn(),
  getAdditionalUserInfo: vi.fn(),
  deleteUser: vi.fn(),
  GoogleAuthProvider: vi.fn(function GoogleAuthProviderStub() {}),
}));

const firestoreMocks = vi.hoisted(() => ({
  doc: vi.fn(() => ({ __doc: true })),
  setDoc: vi.fn(),
}));

vi.mock('firebase/auth', () => authMocks);
vi.mock('firebase/firestore', () => firestoreMocks);
vi.mock('../../lib/firebase', () => ({ auth: { __auth: true, signOut: vi.fn() }, db: { __db: true } }));

import { LoginScreen } from './LoginScreen';

describe('LoginScreen (invite gate + generic errors)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.sessionStorage.clear();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    authMocks.signInWithEmailAndPassword.mockReset().mockResolvedValue({ user: { uid: 'u1' } });
    authMocks.createUserWithEmailAndPassword
      .mockReset()
      .mockResolvedValue({ user: { uid: 'new-u1', displayName: '' } });
    authMocks.signInWithPopup.mockReset().mockResolvedValue({ user: { uid: 'g-u1' } });
    authMocks.sendPasswordResetEmail.mockReset().mockResolvedValue(undefined);
    authMocks.sendEmailVerification.mockReset().mockResolvedValue(undefined);
    authMocks.getAdditionalUserInfo.mockReset().mockReturnValue({ isNewUser: false });
    authMocks.deleteUser.mockReset().mockResolvedValue(undefined);
    firestoreMocks.setDoc.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs in existing accounts with email and password without an invite code', async () => {
    const user = userEvent.setup();
    render(<LoginScreen />);

    expect(screen.getByText('Welcome back')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Church Invite Code/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Email'), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'secret123');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(authMocks.signInWithEmailAndPassword).toHaveBeenCalledWith(
      expect.objectContaining({ __auth: true }),
      'alice@example.com',
      'secret123',
    );
  });

  it('blocks signup with wrong invite code and succeeds with valid invite code + sends email verification', async () => {
    const user = userEvent.setup();
    render(<LoginScreen />);

    await user.click(screen.getByRole('button', { name: /Don't have an account/i }));
    expect(screen.getByText('Create an account')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Continue with Google \(recommended for Gmail\)/i }),
    ).toBeInTheDocument();

    // Wrong invite code rejected server-side -> account never created
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ valid: false, error: 'Invalid invite code' }), { status: 403 }),
    );
    await user.type(screen.getByLabelText(/Church Invite Code/i), 'WRONG-CODE');
    await user.type(screen.getByLabelText('Email'), 'new@example.com');
    await user.type(screen.getByLabelText('Password'), 'newpass123');
    await user.click(screen.getByRole('button', { name: 'Sign Up' }));

    expect(await screen.findByText(/Invalid invite code/i)).toBeInTheDocument();
    expect(authMocks.createUserWithEmailAndPassword).not.toHaveBeenCalled();

    // Valid invite code succeeds and triggers verification email
    const validHash = 'a'.repeat(64);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ valid: true, codeHash: validHash }), { status: 200 }),
    );
    const inviteInput = screen.getByLabelText(/Church Invite Code/i);
    await user.clear(inviteInput);
    await user.type(inviteInput, 'GRACE-2027');
    await user.click(screen.getByRole('button', { name: 'Sign Up' }));

    await waitFor(() => {
      expect(authMocks.createUserWithEmailAndPassword).toHaveBeenCalledWith(
        expect.objectContaining({ __auth: true }),
        'new@example.com',
        'newpass123',
      );
      expect(authMocks.sendEmailVerification).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Check your spam\/junk folder if you don't see it\./i),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Already have an account/i }));
    expect(screen.getByText('Welcome back')).toBeInTheDocument();
  });

  it('rolls back brand-new Google user on Sign In tab via deleteUser and redirects to Sign Up with prompt', async () => {
    const newGoogleUser = { uid: 'brand-new-google-1', displayName: 'New Guest' };
    authMocks.signInWithPopup.mockResolvedValueOnce({ user: newGoogleUser });
    authMocks.getAdditionalUserInfo.mockReturnValueOnce({ isNewUser: true });

    const user = userEvent.setup();
    render(<LoginScreen />);

    expect(screen.getByText('Welcome back')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Google/i }));

    await waitFor(() => {
      expect(authMocks.deleteUser).toHaveBeenCalledWith(newGoogleUser);
      expect(screen.getByText('Create an account')).toBeInTheDocument();
      expect(screen.getByLabelText(/Church Invite Code/i)).toBeInTheDocument();
      expect(
        screen.getByText(/No existing account found for that Google address/i),
      ).toBeInTheDocument();
    });
  });

  it('requires invite code for Google signup on Sign Up tab, while grandfathering existing Google login', async () => {
    const user = userEvent.setup();
    render(<LoginScreen />);

    // Existing Google user on Sign In tab succeeds directly
    await user.click(screen.getByRole('button', { name: /Google/i }));
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1);

    // On Sign Up tab, missing/wrong invite code blocks Google signup
    await user.click(screen.getByRole('button', { name: /Don't have an account/i }));
    await user.click(screen.getByRole('button', { name: /Google/i }));
    expect(await screen.findByText(/Please enter your church invite code/i)).toBeInTheDocument();
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1);
  });

  it('displays generic non-enumerating auth error messages instead of raw Firebase errors', async () => {
    authMocks.signInWithEmailAndPassword.mockRejectedValue({
      code: 'auth/user-not-found',
      message: 'Firebase: Error (auth/user-not-found).',
    });
    const user = userEvent.setup();
    render(<LoginScreen />);

    await user.type(screen.getByLabelText('Email'), 'bad@example.com');
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(await screen.findByText(/Invalid email or password/i)).toBeInTheDocument();
    expect(screen.queryByText(/auth\/user-not-found/i)).not.toBeInTheDocument();
  });

  it('sends a password reset email with non-enumerating confirmation message', async () => {
    const user = userEvent.setup();
    render(<LoginScreen />);

    await user.click(screen.getByRole('button', { name: /Forgot password\?/i }));
    expect(screen.getByText('Reset your password')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Email'), 'member@church.org');
    await user.click(screen.getByRole('button', { name: 'Send Reset Email' }));

    expect(authMocks.sendPasswordResetEmail).toHaveBeenCalledWith(
      expect.objectContaining({ __auth: true }),
      'member@church.org',
    );
    expect(await screen.findByText(/If an account exists for that email/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Back to Sign In/i }));
    expect(screen.getByText('Welcome back')).toBeInTheDocument();
  });
});
