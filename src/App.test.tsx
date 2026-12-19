import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'

const authState = vi.hoisted(() => ({
  user: null as { uid: string; email: string } | null,
  signOut: vi.fn(),
  updateStartDate: vi.fn(),
}))

vi.mock('./components/auth/AuthProvider', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ user: authState.user, loading: false }),
}))
vi.mock('./lib/firebase', () => ({
  auth: { signOut: authState.signOut },
  db: {},
}))
vi.mock('./lib/hooks', () => ({
  useNotes: () => ({ notes: [], loading: false }),
  usePlanProgress: () => ({
    progress: null,
    startDate: '2027-01-01',
    completedDays: [],
    loading: false,
    toggleDayComplete: vi.fn(),
    updateStartDate: authState.updateStartDate,
  }),
}))
vi.mock('./components/auth/LoginScreen', () => ({
  LoginScreen: () => <div data-testid="login-screen">Login Screen</div>,
}))
vi.mock('./components/plan/PlanView', () => ({
  PlanView: ({
    initialDateIso,
    initialDay,
    onWriteReflection,
  }: {
    initialDateIso?: string | null
    initialDay?: number | null
    onWriteReflection: (p: any) => void
  }) => (
    <div
      data-testid="plan-view"
      data-date={initialDateIso ?? ''}
      data-day={initialDay != null ? String(initialDay) : ''}
    >
      <button
        onClick={() =>
          onWriteReflection({
            planId: 'two-year-volume-1',
            planDay: 1,
            title: 'Day 1 — Genesis 1 · Matthew 1',
            sermonDate: '2027-01-01',
            seriesTitle: 'Two-Year Reading Plan',
            verses: ['Genesis 1', 'Matthew 1'],
            tags: ['reading-plan', 'day-001'],
          })
        }
      >
        Start Plan Reflection
      </button>
    </div>
  ),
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
    planPrefill,
    onSaved,
    onNoteCreated,
  }: {
    existingNoteId?: string
    planPrefill?: { planDay: number }
    onSaved?: () => void
    onNoteCreated?: (id: string) => void
  }) => (
    <div
      data-testid="editor-view"
      data-note-id={existingNoteId ?? 'new'}
      data-plan-day={planPrefill ? String(planPrefill.planDay) : ''}
    >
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
    authState.updateStartDate.mockReset()
    window.history.replaceState(null, '', '/')
  })

  it('defaults signed-out visitors to Community, gates protected tabs, and allows public Plan & Graph', async () => {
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

    // Plan and Graph work publicly
    await user.click(screen.getAllByRole('button', { name: /Plan/i })[0])
    expect(screen.getByTestId('plan-view')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /Graph/i })[0])
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-public', 'true')
  })

  it('opens /plan/2027-01-01 deep link directly for signed-out visitors', () => {
    window.history.replaceState(null, '', '/plan/2027-01-01')
    renderApp()

    const planView = screen.getByTestId('plan-view')
    expect(planView).toBeInTheDocument()
    expect(planView).toHaveAttribute('data-date', '2027-01-01')
  })

  it('supports signed-in navigation (defaulting to Plan), plan reflections, editing notes, and settings', async () => {
    const user = userEvent.setup()
    authState.user = { uid: 'u1', email: 'andre@church.org' }
    renderApp()

    // Defaults to Plan for signed-in users
    expect(screen.getByTestId('plan-view')).toBeInTheDocument()

    // Plan reflection opens EditorView with prefill and returns to Plan on save
    await user.click(screen.getByRole('button', { name: 'Start Plan Reflection' }))
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-plan-day', '1')
    await user.click(screen.getByRole('button', { name: 'Finish Save' }))
    expect(screen.getByTestId('plan-view')).toBeInTheDocument()

    // Library -> Edit Note -> Finish Save returns to Library
    await user.click(screen.getAllByRole('button', { name: /Library/i })[0])
    expect(screen.getByTestId('library-view')).toBeInTheDocument()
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

    // Settings tab: email, start date, Bible preference persisted to localStorage, export, and Sign Out
    await user.click(screen.getAllByRole('button', { name: /Settings/i })[0])
    expect(screen.getByText('andre@church.org')).toBeInTheDocument()
    expect(screen.getByLabelText(/Plan Start Date/i)).toHaveValue('2027-01-01')
    expect(screen.getByRole('button', { name: /Export Data/i })).toBeInTheDocument()

    const select = screen.getByRole('combobox')
    await user.selectOptions(select, 'de4e12af7f28f599-01')
    expect(localStorage.getItem('preferredBibleId')).toBe('de4e12af7f28f599-01')

    await user.click(screen.getByRole('button', { name: /Sign Out from Sanctuary/i }))
    expect(authState.signOut).toHaveBeenCalledTimes(1)
  })
})
