import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const authMocks = vi.hoisted(() => ({
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  signInWithPopup: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  GoogleAuthProvider: vi.fn(function GoogleAuthProviderStub() {}),
}))

vi.mock('firebase/auth', () => authMocks)
vi.mock('../../lib/firebase', () => ({ auth: { __auth: true } }))

import { LoginScreen } from './LoginScreen'

describe('LoginScreen', () => {
  beforeEach(() => {
    authMocks.signInWithEmailAndPassword.mockResolvedValue({})
    authMocks.createUserWithEmailAndPassword.mockResolvedValue({})
    authMocks.signInWithPopup.mockResolvedValue({})
    authMocks.sendPasswordResetEmail.mockResolvedValue(undefined)
  })

  it('signs in with email and password by default', async () => {
    const user = userEvent.setup()
    render(<LoginScreen />)

    expect(screen.getByText('Welcome back')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Email'), 'alice@example.com')
    await user.type(screen.getByLabelText('Password'), 'secret123')
    await user.click(screen.getByRole('button', { name: 'Sign In' }))

    expect(authMocks.signInWithEmailAndPassword).toHaveBeenCalledWith(
      { __auth: true },
      'alice@example.com',
      'secret123',
    )
  })

  it('toggles to sign-up mode and creates a new account', async () => {
    const user = userEvent.setup()
    render(<LoginScreen />)

    await user.click(screen.getByRole('button', { name: /Don't have an account/i }))
    expect(screen.getByText('Create an account')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Email'), 'new@example.com')
    await user.type(screen.getByLabelText('Password'), 'newpass123')
    await user.click(screen.getByRole('button', { name: 'Sign Up' }))

    expect(authMocks.createUserWithEmailAndPassword).toHaveBeenCalledWith(
      { __auth: true },
      'new@example.com',
      'newpass123',
    )

    await user.click(screen.getByRole('button', { name: /Already have an account/i }))
    expect(screen.getByText('Welcome back')).toBeInTheDocument()
  })

  it('displays error message when email authentication fails', async () => {
    authMocks.signInWithEmailAndPassword.mockRejectedValue(new Error('Invalid credentials'))
    const user = userEvent.setup()
    render(<LoginScreen />)

    await user.type(screen.getByLabelText('Email'), 'bad@example.com')
    await user.type(screen.getByLabelText('Password'), 'wrong')
    await user.click(screen.getByRole('button', { name: 'Sign In' }))

    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument()
  })

  it('signs in with Google popup and displays error on failure', async () => {
    const user = userEvent.setup()
    render(<LoginScreen />)

    await user.click(screen.getByRole('button', { name: /Google/i }))
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1)

    authMocks.signInWithPopup.mockRejectedValueOnce(new Error('Popup closed'))
    await user.click(screen.getByRole('button', { name: /Google/i }))
    expect(await screen.findByText('Popup closed')).toBeInTheDocument()
  })

  it('sends a password reset email via Forgot password flow', async () => {
    const user = userEvent.setup()
    render(<LoginScreen />)

    await user.click(screen.getByRole('button', { name: /Forgot password\?/i }))
    expect(screen.getByText('Reset your password')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Email'), 'member@church.org')
    await user.click(screen.getByRole('button', { name: 'Send Reset Email' }))

    expect(authMocks.sendPasswordResetEmail).toHaveBeenCalledWith(
      { __auth: true },
      'member@church.org',
    )
    expect(await screen.findByText(/Password reset email sent/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Back to Sign In/i }))
    expect(screen.getByText('Welcome back')).toBeInTheDocument()
  })
})
