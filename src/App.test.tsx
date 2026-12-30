import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

const authState = vi.hoisted(() => ({
  user: null as { uid: string; email: string } | null,
  advancedViews: false,
  displayName: 'Andre',
  defaultReflectionPublic: false,
  signOut: vi.fn(),
  updateStartDate: vi.fn(),
  updateUserProfile: vi.fn(),
  removeNote: vi.fn(),
  extraNotes: [] as Array<Record<string, unknown>>,
}));

vi.mock('./components/auth/AuthProvider', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ user: authState.user, loading: false }),
}));
vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    disableNetwork: vi.fn().mockResolvedValue(undefined),
    enableNetwork: vi.fn().mockResolvedValue(undefined),
    waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock('./lib/firebase', () => ({
  auth: { signOut: authState.signOut },
  db: {},
  signOutAndClearLocalData: authState.signOut,
  AUTH_SYNC_CHANNEL: 'sanctuary_auth_sync',
}));
vi.mock('./lib/hooks', () => ({
  useNotes: () => ({
    notes: [
      {
        docId: 'note-42',
        userId: 'u1',
        title: 'Sunday Sermon',
        preacher: 'Pastor Bob',
        sermonDate: new Date(2026, 11, 13),
        verses: ['Isaiah 40:1-11'],
        tags: ['isaiah'],
        seriesTitle: 'Advent',
        content: '<p>Comfort my people</p>',
        isPublic: false,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(2026, 11, 13),
      },
      ...authState.extraNotes,
    ],
    loading: false,
    removeNote: authState.removeNote,
    updateNote: vi.fn().mockResolvedValue(undefined),
  }),
  usePublicNotes: () => ({
    publicNotes: [],
    loading: false,
    likeNote: vi.fn().mockResolvedValue(undefined),
  }),
  usePlanProgress: () => ({
    progress: null,
    startDate: '2027-01-01',
    completedDays: [],
    loading: false,
    toggleDayComplete: vi.fn(),
    updateStartDate: authState.updateStartDate,
  }),
  useUserProfile: () => ({
    profile: null,
    loading: false,
    displayName: authState.displayName,
    advancedViews: authState.advancedViews,
    defaultReflectionPublic: authState.defaultReflectionPublic,
    updateUserProfile: authState.updateUserProfile,
  }),
}));
vi.mock('./components/auth/LoginScreen', () => ({
  LoginScreen: () => <div data-testid="login-screen">Login Screen</div>,
}));
vi.mock('./components/plan/PlanView', () => ({
  PlanView: ({
    initialDateIso,
    initialDay,
    onWriteReflection,
  }: {
    initialDateIso?: string | null;
    initialDay?: number | null;
    onWriteReflection: (p: Record<string, unknown>) => void;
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
}));
vi.mock('./components/library/LibraryView', () => ({
  LibraryView: ({
    onOpenNote,
    advancedViews,
  }: {
    onOpenNote?: (id: string) => void;
    advancedViews?: boolean;
  }) => (
    <div data-testid="library-view" data-advanced={String(!!advancedViews)}>
      <button onClick={() => onOpenNote?.('note-42')}>Open Note 42</button>
    </div>
  ),
}));
vi.mock('./components/library/InsightsView', () => ({
  InsightsView: ({ onExploreCanon }: { onExploreCanon?: () => void }) => (
    <div data-testid="insights-view">
      <button onClick={onExploreCanon}>Go Canon</button>
    </div>
  ),
}));
vi.mock('./components/graph/GraphView', () => ({
  GraphView: ({
    publicMode,
    advancedViews,
    onNodeClick,
  }: {
    publicMode?: boolean;
    advancedViews?: boolean;
    onNodeClick?: (id: string) => void;
  }) => (
    <div
      data-testid="graph-view"
      data-public={String(!!publicMode)}
      data-advanced={String(!!advancedViews)}
    >
      {onNodeClick && <button onClick={() => onNodeClick('note-42')}>Open Graph Note</button>}
    </div>
  ),
}));
vi.mock('./components/editor/EditorView', () => ({
  EditorView: ({
    existingNoteId,
    planPrefill,
    onFocusModeChange,
    onDirtyChange,
    onSaved,
    onCancel,
    onNoteCreated,
  }: {
    existingNoteId?: string;
    planPrefill?: { planDay: number };
    onFocusModeChange?: (active: boolean) => void;
    onDirtyChange?: (dirty: boolean) => void;
    onSaved?: () => void;
    onCancel?: () => void;
    onNoteCreated?: (id: string) => void;
  }) => (
    <div
      data-testid="editor-view"
      data-note-id={existingNoteId ?? 'new'}
      data-plan-day={planPrefill ? String(planPrefill.planDay) : ''}
    >
      <button onClick={() => onFocusModeChange?.(true)}>Enter Focus</button>
      <button onClick={() => onFocusModeChange?.(false)}>Exit Focus</button>
      <button onClick={() => onDirtyChange?.(true)}>Mark Dirty</button>
      <button onClick={() => onNoteCreated?.('created-7')}>Trigger Created</button>
      <button onClick={() => onSaved?.()}>Finish Save</button>
      <button onClick={() => onCancel?.()}>Cancel Edit</button>
    </div>
  ),
}));

import App from './App';
import { ThemeProvider } from './components/theme-provider';
import {
  initPwaUpdates,
  resetPwaUpdatesForTests,
  type RegisterSWCallbackOptions,
} from './lib/pwaUpdates';

const renderApp = () =>
  render(
    <ThemeProvider defaultTheme="light">
      <App />
    </ThemeProvider>,
  );

describe('App', () => {
  beforeEach(() => {
    authState.user = null;
    authState.advancedViews = false;
    authState.displayName = 'Andre';
    authState.defaultReflectionPublic = false;
    authState.signOut.mockReset();
    authState.updateStartDate.mockReset();
    authState.updateUserProfile.mockReset().mockResolvedValue(undefined);
    authState.removeNote.mockReset().mockResolvedValue(undefined);
    authState.extraNotes = [];
    resetPwaUpdatesForTests();
    window.history.replaceState(null, '', '/');
  });

  it('defaults signed-out visitors on / to Today (PlanView), gates protected tabs and Community, and allows public Explore via More', async () => {
    const user = userEvent.setup();
    renderApp();

    expect(screen.getByTestId('plan-view')).toBeInTheDocument();
    expect(screen.queryByTestId('community-signin-gate')).not.toBeInTheDocument();

    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    await user.click(within(desktopNav).getByRole('button', { name: 'Notes' }));
    expect(screen.getByTestId('login-screen')).toBeInTheDocument();

    await user.click(within(desktopNav).getByRole('button', { name: 'New note' }));
    expect(screen.getByTestId('login-screen')).toBeInTheDocument();

    // Tapping Community signed out shows the Community gate with invite-code mention
    await user.click(within(desktopNav).getByRole('button', { name: 'Community' }));
    expect(screen.getByTestId('community-signin-gate')).toBeInTheDocument();
    expect(
      screen.getByText(/New here\? You'll need the church invite code to register — ask Andre or your group leader\./i),
    ).toBeInTheDocument();

    // Today works publicly
    await user.click(within(desktopNav).getByRole('button', { name: 'Today' }));
    expect(screen.getByTestId('plan-view')).toBeInTheDocument();

    // More -> Explore works publicly in datasets-only simple mode
    await user.click(within(desktopNav).getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('button', { name: /Explore/i }));
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-public', 'true');
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-advanced', 'false');
  });

  it('opens /community deep link to the Community gate with invite copy when signed out, and popstate to / returns to Today', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/community');
    renderApp();

    expect(screen.getByTestId('community-signin-gate')).toBeInTheDocument();
    expect(screen.getByText(/Community is for Group Members/i)).toBeInTheDocument();
    expect(
      screen.getByText(/New here\? You'll need the church invite code to register — ask Andre or your group leader\./i),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('plan-view')).not.toBeInTheDocument();

    // Browser Back / popstate to / signed out lands on Today (PlanView), not Community gate
    act(() => {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('plan-view')).toBeInTheDocument();
    expect(screen.queryByTestId('community-signin-gate')).not.toBeInTheDocument();

    // Deep link to /community -> Sign In button opens LoginScreen
    act(() => {
      window.history.replaceState(null, '', '/community');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await user.click(screen.getByRole('button', { name: /Sign In/i }));
    expect(screen.getByTestId('login-screen')).toBeInTheDocument();
  });

  it('opens /plan/2027-01-01 deep link directly for signed-out visitors', () => {
    window.history.replaceState(null, '', '/plan/2027-01-01');
    renderApp();

    const planView = screen.getByTestId('plan-view');
    expect(planView).toBeInTheDocument();
    expect(planView).toHaveAttribute('data-date', '2027-01-01');
  });

  it('supports real URLs (/notes, /notes/:id, /community, /insights) and browser Back returning from a note read view', async () => {
    const user = userEvent.setup();
    authState.user = { uid: 'u1', email: 'member@church.org' };
    authState.advancedViews = false;
    renderApp();

    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    await user.click(within(desktopNav).getByRole('button', { name: 'Notes' }));
    expect(window.location.pathname).toBe('/notes');
    expect(screen.getByTestId('library-view')).toHaveAttribute('data-advanced', 'false');

    // Open note -> Read view at /notes/note-42
    await user.click(screen.getByRole('button', { name: 'Open Note 42' }));
    expect(window.location.pathname).toBe('/notes/note-42');
    expect(screen.getByTestId('note-read-view')).toBeInTheDocument();
    expect(screen.getByText('Sunday Sermon')).toBeInTheDocument();

    // Browser Back returns cleanly to Notes list
    act(() => {
      window.history.replaceState(null, '', '/notes');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('library-view')).toBeInTheDocument();
    expect(screen.queryByTestId('note-read-view')).not.toBeInTheDocument();

    // Open note again -> tap Edit -> enters EditorView
    await user.click(screen.getByRole('button', { name: 'Open Note 42' }));
    await user.click(screen.getByRole('button', { name: /^Edit$/i }));
    expect(window.location.pathname).toBe('/notes/note-42/edit');
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'note-42');
  });

  it('supports Andre advanced mode (Explore, Insights, Settings additions, 1-tap New from every tab)', async () => {
    const user = userEvent.setup();
    authState.user = { uid: 'u1', email: 'andre@church.org' };
    authState.advancedViews = true;
    renderApp();

    // Defaults to Today for signed-in users
    expect(screen.getByTestId('plan-view')).toBeInTheDocument();

    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });

    // Plan reflection opens EditorView with prefill and returns to Today on save
    await user.click(screen.getByRole('button', { name: 'Start Plan Reflection' }));
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-plan-day', '1');
    await user.click(screen.getByRole('button', { name: 'Finish Save' }));
    expect(screen.getByTestId('plan-view')).toBeInTheDocument();

    // 1-tap New button starts a fresh note
    await user.click(within(desktopNav).getByRole('button', { name: 'New note' }));
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'new');
    await user.click(screen.getByRole('button', { name: 'Trigger Created' }));
    expect(screen.getByTestId('editor-view')).toHaveAttribute('data-note-id', 'created-7');

    // Explore & Insights tabs surfaced in advanced mode
    await user.click(within(desktopNav).getByRole('button', { name: 'Explore' }));
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-public', 'false');
    expect(screen.getByTestId('graph-view')).toHaveAttribute('data-advanced', 'true');

    await user.click(within(desktopNav).getByRole('button', { name: 'Insights' }));
    expect(window.location.pathname).toBe('/insights');
    expect(screen.getByTestId('insights-view')).toBeInTheDocument();

    // More -> Settings shows Display Name, Reflection Privacy, Theme, Advanced views toggle, Bible prefs, Export, Help/About, Sign Out
    await user.click(within(desktopNav).getByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: /Export Data \(JSON\)/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Settings/i }));

    expect(screen.getByText('andre@church.org')).toBeInTheDocument();
    expect(screen.getByLabelText(/Display Name/i)).toHaveValue('Andre');
    expect(screen.getByRole('switch', { name: /Advanced views/i })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByText(/About SanctuaryNotes/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Plan Start Date/i)).toHaveValue('2027-01-01');
    expect(screen.getByRole('button', { name: /Export Data/i })).toBeInTheDocument();

    const select = screen.getByRole('combobox');
    expect(select).toHaveValue('ESV');
    await user.selectOptions(select, 'WEB');
    expect(localStorage.getItem('preferredBibleId')).toBe('WEB');
    await user.selectOptions(select, 'ESV');
    expect(localStorage.getItem('preferredBibleId')).toBe('ESV');
    await user.selectOptions(select, 'KJV');
    expect(localStorage.getItem('preferredBibleId')).toBe('KJV');

    await user.click(screen.getByRole('button', { name: /Sign Out from Sanctuary/i }));
    expect(authState.signOut).toHaveBeenCalledTimes(1);
  });

  it('safely cleans up blank duplicate Day 1 reflections while keeping the edited reflection', () => {
    authState.user = { uid: 'u1', email: 'andre@church.org' };
    authState.extraNotes = [
      {
        docId: 'day1-blank-1',
        userId: 'u1',
        title: 'Day 1 — Genesis 1 · Matthew 1',
        preacher: '',
        sermonDate: new Date(2027, 0, 1),
        verses: ['Genesis 1', 'Matthew 1'],
        tags: ['reading-plan', 'day-001'],
        content: '',
        isPublic: false,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(2027, 0, 1, 12, 0, 0),
        planId: 'two-year-volume-1',
        planDay: 1,
      },
      {
        docId: 'day1-edited',
        userId: 'u1',
        title: 'Day 1 — Genesis 1 · Matthew 1',
        preacher: '',
        sermonDate: new Date(2027, 0, 1),
        verses: ['Genesis 1', 'Matthew 1'],
        tags: ['reading-plan', 'day-001'],
        content: '<p>In the beginning, God.</p>',
        isPublic: true,
        heartCount: 1,
        imageUrls: [],
        updatedAt: new Date(2027, 0, 1, 9, 0, 0),
        planId: 'two-year-volume-1',
        planDay: 1,
      },
      {
        docId: 'day1-blank-2',
        userId: 'u1',
        title: 'Day 1 — Genesis 1 · Matthew 1',
        preacher: '',
        sermonDate: new Date(2027, 0, 1),
        verses: ['Genesis 1', 'Matthew 1'],
        tags: ['reading-plan', 'day-001'],
        content: '<p></p>',
        isPublic: false,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(2027, 0, 1, 11, 0, 0),
        planId: 'two-year-volume-1',
        planDay: 1,
      },
    ];

    renderApp();

    expect(authState.removeNote).toHaveBeenCalledTimes(2);
    expect(authState.removeNote).toHaveBeenCalledWith('day1-blank-1');
    expect(authState.removeNote).toHaveBeenCalledWith('day1-blank-2');
    expect(authState.removeNote).not.toHaveBeenCalledWith('day1-edited');
  });

  it('hides AppShell header and email verification banner while EditorView is in phone focus mode, and restores them on exit', async () => {
    const user = userEvent.setup();
    authState.user = {
      uid: 'u1',
      email: 'member@church.org',
      emailVerified: false,
      providerData: [{ providerId: 'password' }],
    } as unknown as { uid: string; email: string };
    renderApp();

    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    await user.click(within(desktopNav).getByRole('button', { name: 'New note' }));

    expect(screen.getByTestId('app-shell-header')).toBeInTheDocument();
    expect(screen.getByTestId('soft-email-verification-banner')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Enter Focus' }));
    expect(screen.queryByTestId('app-shell-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('soft-email-verification-banner')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Exit Focus' }));
    expect(screen.getByTestId('app-shell-header')).toBeInTheDocument();
    expect(screen.getByTestId('soft-email-verification-banner')).toBeInTheDocument();
  });

  it('defers PWA update banner and never auto-reloads while note editor is open/dirty, then shows banner after save/close', async () => {
    const user = userEvent.setup();
    authState.user = { uid: 'u1', email: 'member@church.org' };
    const reload = vi.fn();
    const updateSW = vi.fn().mockResolvedValue(undefined);
    let capturedOpts: RegisterSWCallbackOptions | undefined;

    initPwaUpdates(
      (opts) => {
        capturedOpts = opts;
        return updateSW;
      },
      {
        reload,
        nav: {
          onLine: true,
          serviceWorker: {
            controller: {} as ServiceWorker,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          },
        } as unknown as Navigator,
      },
    );

    renderApp();

    // Open New Note editor and mark unsaved edits
    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    await user.click(within(desktopNav).getByRole('button', { name: 'New note' }));
    await user.click(screen.getByRole('button', { name: 'Mark Dirty' }));

    // Waiting SW arrives while editor is open & dirty -> NO banner, NO auto-reload
    act(() => {
      capturedOpts?.onNeedRefresh?.();
    });
    expect(screen.queryByTestId('pwa-update-banner')).not.toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();

    // Saving closes the editor -> deferred banner appears immediately
    await user.click(screen.getByRole('button', { name: 'Finish Save' }));
    expect(screen.getByTestId('pwa-update-banner')).toHaveTextContent(
      'A new version of SanctuaryNotes is ready.',
    );

    // Update now triggers skipWaiting + reload once
    await user.click(screen.getByTestId('pwa-update-now-btn'));
    expect(updateSW).toHaveBeenCalledWith(true);
    act(() => {
      capturedOpts?.onNeedReload?.();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
