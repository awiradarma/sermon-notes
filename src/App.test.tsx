import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'

const authState = vi.hoisted(() => ({
  user: null as { uid: string; email: string } | null,
  signOut: vi.fn(),
}))

vi.mock('./components/auth/AuthProvider', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ user: authState.user, loading: false }),
}))
vi.mock('./lib/firebase', () => ({
  auth: { signOut: authState.signOut },
  db: {},
}))
vi.mock('./components/auth/LoginScreen', () => ({
  LoginScreen: () => <div data-testid="login-screen">Login Screen</div>,
}))
vi.mock('./components/library/LibraryView', () => ({
  LibraryView: ({ onEditNote }: { onEditNote: (id: string) => void }) => (
    <div data-testid="library-view">
      <button onClick={() => onEditNote('note-42')}>Edit Note 42</button>
    </div>
  ),
}))
vi.mock('./components/library/InsightsView', () => ({
  InsightsView: () => <div data-testid="insights-view">Insights</div>,
}))
vi.mock('./components/community/CommunityFeed', () => ({
  CommunityFeed: () => <div data-testid="community-view">Community</div>,
}))
vi.mock('./components/graph/GraphView', () => ({
  GraphView: ({ publicMode, onNodeClick }: { publicMode?: boolean; onNodeClick?: (id: string) => void }) => (
    <div data-testid="graph-view" data-public={String(!!publicMode)}>
      {onNodeClick && <button onClick={() => onNodeClick('note-99')}>Open Graph Note</button>}
    </div>
  ),
}))
vi.mock('./components/editor/EditorView', () => ({
  EditorView: ({
    existingNoteId,
    onSaved,
    onNoteCreated,
  }: {
    existingNoteId?: string
    onSaved?: () => void
    onNoteCreated?: (id: string) => void
  }) => (
    <div data-testid="editor-view" data-note-id={existingNoteId ?? 'new'}>
      <button onClick={() => onNoteCreated?.('created-7')}>Trigger Created</button>
      <button onClick={() => onSaved?.()}>Finish Save</button>
    </div>
  ),
}))

import App from './App'
import { ThemeProvider } from './components/theme-provider'

const renderApp = () =>
  render(
    <ThemeProvider defaultTheme="light">
      <App />
    </ThemeProvider>,
  )

describe('App', () => {
  beforeEach(() => {
    authState.user = null
    authState.signOut.mockReset()
  })

  it('defaults signed-out visitors to Community, gates protected tabs, and allows public Graph', async () => {
    const user = userEvent.setup()
    renderApp()

    expect(screen.getByTestId('community-view')).toBeInTheDocument()

    // Protected tabs render LoginScreen
    await user.click(screen.getAllByRole('button', { name: /Library/i })[0])
    expect(screen.getByTestId('login-screen')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /Insights/i })[0])
    expect(screen.getByTestId('login-screen')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Write/i }))
    expect(screen.getByTestId('login-screen')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /Settings/i })[0])
    expect(screen.getByTestId('login-screen')).toBeInTheDocument()

    // Graph works in public mode
    await user.click(screen.getAllByRole('button', { name: /Graph/i })[0])
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-public', 'true')
  })

  it('supports signed-in navigation, editing notes, creating new notes, and settings', async () => {
    const user = userEvent.setup()
    authState.user = { uid: 'u1', email: 'andre@church.org' }
    renderApp()

    // Defaults to Library
    expect(screen.getByTestId('library-view')).toBeInTheDocument()

    // Edit existing note -> EditorView receives noteId -> Finish Save returns to Library
    await user.click(screen.getByRole('button', { name: 'Edit Note 42' }))
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'note-42')
    await user.click(screen.getByRole('button', { name: 'Finish Save' }))
    expect(screen.getByTestId('library-view')).toBeInTheDocument()

    // Write button starts a fresh note
    await user.click(screen.getByRole('button', { name: /Write/i }))
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'new')
    await user.click(screen.getByRole('button', { name: 'Trigger Created' }))
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'created-7')

    // Graph opens in private mode and can navigate to editor
    await user.click(screen.getAllByRole('button', { name: /Graph/i })[0])
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-public', 'false')
    await user.click(screen.getByRole('button', { name: 'Open Graph Note' }))
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'note-99')

    // Insights tab
    await user.click(screen.getAllByRole('button', { name: /Insights/i })[0])
    expect(screen.getByTestId('insights-view')).toBeInTheDocument()

    // Settings tab: email, Bible preference persisted to localStorage, and Sign Out
    await user.click(screen.getAllByRole('button', { name: /Settings/i })[0])
    expect(screen.getByText('andre@church.org')).toBeInTheDocument()

    const select = screen.getByRole('combobox')
    await user.selectOptions(select, 'de4e12af7f28f599-01')
    expect(localStorage.getItem('preferredBibleId')).toBe('de4e12af7f28f599-01')

    await user.click(screen.getByRole('button', { name: /Sign Out from Sanctuary/i }))
    expect(authState.signOut).toHaveBeenCalledTimes(1)
  })
})
