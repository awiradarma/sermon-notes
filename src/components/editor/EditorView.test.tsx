import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from '../../lib/types';

const useAuthMock = vi.hoisted(() => vi.fn());
const useNotesMock = vi.hoisted(() => vi.fn());
const useUserProfileMock = vi.hoisted(() => vi.fn());
const fetchUserProfileMock = vi.hoisted(() => vi.fn());
const fetchBibleTextMock = vi.hoisted(() => vi.fn());
const reportFumsMock = vi.hoisted(() => vi.fn());
const mockEditorState = vi.hoisted(() => ({
  captureState: vi.fn(),
  restoreState: vi.fn(),
  focus: vi.fn(),
  blur: vi.fn(),
}));

vi.mock('../auth/AuthProvider', () => ({ useAuth: useAuthMock }));
vi.mock('../../lib/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/hooks')>();
  return {
    useNotes: useNotesMock,
    useUserProfile: useUserProfileMock,
    fetchUserProfile: fetchUserProfileMock,
    resolveDisplayName: actual.resolveDisplayName,
  };
});
vi.mock('../../lib/bibleApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/bibleApi')>();
  return {
    ...actual,
    fetchBibleText: fetchBibleTextMock,
    reportFums: reportFumsMock,
  };
});
vi.mock('./TipTapEditor', async () => {
  const React = await import('react');
  return {
    TipTapEditor: React.forwardRef(function MockTipTapEditor(
      {
        content,
        onChange,
        onFocusChange,
        phoneFocusMode,
        passageAction,
        onDone,
      }: {
        content: string;
        onChange: (html: string) => void;
        onFocusChange?: (focused: boolean) => void;
        phoneFocusMode?: boolean;
        passageAction?: { label: string; hasPassage: boolean; onClick: () => void };
        onDone?: () => void;
      },
      ref: React.Ref<unknown>,
    ) {
      const focusedRef = React.useRef(false);
      const [localVal, setLocalVal] = React.useState(content);
      const valRef = React.useRef(content);
      React.useEffect(() => {
        setLocalVal(content);
        valRef.current = content;
      }, [content]);
      React.useImperativeHandle(ref, () => ({
        captureState: () => {
          const custom = mockEditorState.captureState();
          return custom ?? { from: 12, to: 18, wasFocused: focusedRef.current, scrollTop: 95 };
        },
        restoreState: mockEditorState.restoreState,
        getHTML: () => valRef.current,
        focus: mockEditorState.focus,
        blur: mockEditorState.blur,
      }));
      return (
        <div data-focus-mode={phoneFocusMode ? 'true' : 'false'}>
          <textarea
            aria-label="Sermon Body"
            value={localVal}
            onFocus={() => {
              focusedRef.current = true;
              onFocusChange?.(true);
            }}
            onBlur={() => {
              focusedRef.current = false;
              onFocusChange?.(false);
            }}
            onChange={(e) => {
              valRef.current = e.target.value;
              setLocalVal(e.target.value);
              onChange(e.target.value);
            }}
          />
          {phoneFocusMode && (
            <div data-testid="formatting-toolbar" data-sticky-mode="keyboard">
              {passageAction && (
                <button
                  type="button"
                  data-testid={
                    passageAction.hasPassage ? 'toolbar-passage-btn' : 'toolbar-add-passage-btn'
                  }
                  onClick={passageAction.onClick}
                >
                  {passageAction.label}
                </button>
              )}
              {onDone && (
                <button
                  type="button"
                  data-testid="keyboard-done-btn"
                  onClick={() => {
                    mockEditorState.blur();
                    onDone();
                  }}
                >
                  Done
                </button>
              )}
            </div>
          )}
        </div>
      );
    }),
  };
});

import {
  EditorView,
  LOCAL_DRAFT_DEBOUNCE_MS,
  ONLINE_AUTOSAVE_DEBOUNCE_MS,
} from './EditorView';
import { clampViewportMetrics } from '../../lib/viewport';
import { clearBiblePassageCache } from '../../lib/bibleApi';
import { loadActiveNewDraft, loadEditorDraft, readPendingWrites } from '../../lib/draftStorage';
import { resetNetworkControllerForTests } from '../../lib/networkStatus';
import { resetWriteQueueForTests } from '../../lib/writeQueue';

const existingNote: Note = {
  docId: 'existing-1',
  userId: 'u1',
  title: 'Grace Alone',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 2, 10, 12, 0, 0),
  seriesTitle: 'Ephesians',
  verses: ['Ephesians 2:8'],
  tags: ['grace', 'ephesians'],
  content: '<p>By grace you have been saved</p>',
  scriptureContent: '<p>For by grace...</p>',
  bibleVersion: '06125adad2d5898a-01', // ASV
  isPublic: true,
  heartCount: 2,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 10, 14, 30, 0),
};

const todayPrefill = {
  planId: 'two-year-volume-1',
  planDay: 1,
  title: 'Day 1 — Genesis 1 · Matthew 1',
  sermonDate: '2027-01-01',
  seriesTitle: 'Two-Year Reading Plan',
  verses: ['Genesis 1', 'Matthew 1'],
  tags: ['reading-plan', 'day-001', 'genesis', 'matthew'],
};

describe('EditorView', () => {
  let addNote: ReturnType<typeof vi.fn>;
  let updateNote: ReturnType<typeof vi.fn>;
  let removeNote: ReturnType<typeof vi.fn>;
  let generateNoteId: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    clearBiblePassageCache();
    resetNetworkControllerForTests();
    resetWriteQueueForTests();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    reportFumsMock.mockReset();
    fetchBibleTextMock.mockReset();
    mockEditorState.captureState.mockReset().mockReturnValue(undefined);
    mockEditorState.restoreState.mockReset();
    mockEditorState.focus.mockReset();
    mockEditorState.blur.mockReset();
    addNote = vi.fn().mockResolvedValue({ id: 'gen-1' });
    updateNote = vi.fn().mockResolvedValue(undefined);
    removeNote = vi.fn().mockResolvedValue(undefined);
    generateNoteId = vi.fn().mockReturnValue('gen-1');

    useAuthMock.mockReturnValue({ user: { uid: 'u1', email: 'u@test.com' }, loading: false });
    useNotesMock.mockReturnValue({
      notes: [existingNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });
    useUserProfileMock.mockReturnValue({
      profile: null,
      loading: false,
      displayName: 'Sarah Jenkins',
      advancedViews: false,
      defaultReflectionPublic: false,
      updateUserProfile: vi.fn(),
    });
    fetchUserProfileMock.mockResolvedValue({
      userId: 'u1',
      displayName: 'Sarah Jenkins',
      knownPreachers: ['Pastor Bob', 'Pastor Alice'],
      knownTags: ['grace', 'hope'],
      themePreference: 'auto',
    });
    fetchBibleTextMock.mockResolvedValue({
      ref: 'John 3:16',
      version: 'ESV',
      html: '<p>For God so loved the world</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });
  });

  it('requires a non-empty title before saving and never shows Delete on new unsaved notes', async () => {
    const user = userEvent.setup();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});

    render(<EditorView />);
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent('Draft');
    expect(screen.queryByRole('button', { name: /Note options/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();

    await user.click(screen.getByTestId('sticky-save-btn'));

    expect(alertSpy).toHaveBeenCalledWith('Title is required');
    expect(addNote).not.toHaveBeenCalled();
  });

  it('presents two choices (Sermon note shows Preacher/Series/Passage; Reflection hides them) and collapses cards to slim row once typing starts', async () => {
    const user = userEvent.setup();
    render(<EditorView todayReflectionPrefill={todayPrefill} />);

    const sermonChoice = screen.getByRole('button', { name: /Sermon note/i });
    const reflectionChoice = screen.getByRole('button', { name: /Reflection/i });
    expect(sermonChoice).toHaveAttribute('aria-pressed', 'true');
    expect(reflectionChoice).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('compact-type-toggle')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Preacher')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Series')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Verses/i)).toBeInTheDocument();

    // Switch to Reflection -> hides Preacher, Series, Passage inputs
    await user.click(reflectionChoice);
    expect(reflectionChoice).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByDisplayValue('Day 1 — Genesis 1 · Matthew 1')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Preacher')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Series')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Verses/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('reflection-readings-summary')).toHaveTextContent(
      'Genesis 1, Matthew 1',
    );
    expect(screen.getByLabelText(/Share with group/i)).not.toBeChecked();

    // Once typing starts in body, toggle cards collapse into the slim segmented row (~36px, h-9)
    await user.type(screen.getByLabelText('Sermon Body'), 'Key insight from Genesis 1');
    const compactToggle = screen.getByTestId('compact-type-toggle');
    expect(compactToggle).toBeInTheDocument();
    expect(compactToggle.className).toContain('h-9');

    // Switch back to Sermon note -> restores Preacher, Series, Passage fields
    await user.click(screen.getByRole('button', { name: /Sermon note/i }));
    expect(screen.getByPlaceholderText('Preacher')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Series')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Verses/i)).toBeInTheDocument();
  });

  it('on phones (SE 375px): uses bottom sheets for Scripture & Details instead of stacking inline, keeps Save reachable, and switches type cleanly', async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    try {
      const user = userEvent.setup();

      // 1. Existing note on phone never stacks inline metadata or inline full Scripture panel
      const first = render(<EditorView existingNoteId="existing-1" />);
      expect(screen.queryByTestId('editor-metadata-panel')).not.toBeInTheDocument();
      expect(screen.queryByTestId('scripture-ref-toggle')).not.toBeInTheDocument();
      expect(screen.getByTestId('passage-affordance')).toHaveTextContent('Ephesians 2:8');
      expect(screen.getByTestId('passage-affordance')).toHaveTextContent('ASV');
      expect(screen.queryByText('For by grace...')).not.toBeInTheDocument();
      expect(screen.getByTestId('sticky-save-btn')).toBeInTheDocument();
      expect(screen.getByLabelText('Sermon Body')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Grace Alone')).toBeInTheDocument();

      // Tapping View opens the Scripture bottom sheet (internally scrollable, ~70% viewport)
      await user.click(screen.getByTestId('passage-view-btn'));
      expect(screen.getByTestId('scripture-sheet')).toBeInTheDocument();
      expect(screen.getByText('For by grace...')).toBeInTheDocument();
      await user.click(screen.getByTestId('scripture-sheet-back-btn'));
      expect(screen.queryByTestId('scripture-sheet')).not.toBeInTheDocument();
      first.unmount();

      // 2. Brand-new Sermon note on phone opens Details as a sheet (never stacked inline)
      render(<EditorView todayReflectionPrefill={todayPrefill} />);
      expect(screen.queryByTestId('editor-metadata-panel')).not.toBeInTheDocument();
      expect(screen.getByTestId('details-toggle-btn')).toHaveTextContent(/Sermon note/i);
      expect(screen.getByTestId('add-passage-btn')).toHaveTextContent('+ Passage');
      expect(screen.getByTestId('sticky-save-btn')).toBeInTheDocument();

      // 1 tap opens Details sheet; closing it returns cleanly
      await user.click(screen.getByTestId('details-toggle-btn'));
      expect(screen.getByTestId('details-sheet')).toBeInTheDocument();
      await user.click(screen.getByTestId('details-sheet-close'));
      expect(screen.queryByTestId('details-sheet')).not.toBeInTheDocument();

      // Pre-typing quick switcher switches to Reflection in 1 tap (or via Details sheet)
      await user.click(screen.getByRole('button', { name: /Reflection/i }));
      expect(screen.getByTestId('details-toggle-btn')).toHaveTextContent(/Reflection/i);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    }
  });

  it('P0: existing ESV note with scriptureContent: null shows passage affordance even if collapsed pref stored, fetches on View without saving, and never persists ESV text', async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    window.localStorage.setItem('sanctuary_editor_scripture_collapsed_u1', 'true');
    window.localStorage.setItem('preferredBibleId', 'ESV');

    const esvNote: Note = {
      ...existingNote,
      docId: 'esv-christmas-eve',
      title: 'Christmas Eve Service',
      verses: ['Luke 2:1-20'],
      scriptureContent: null,
      bibleVersion: 'ESV',
      content: '<p>Unto you is born this day</p>',
    };
    useNotesMock.mockReturnValue({
      notes: [esvNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'Luke 2:1-20',
      version: 'ESV',
      html: '<p>In those days a decree went out from Caesar Augustus...</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    try {
      const user = userEvent.setup();
      render(<EditorView existingNoteId="esv-christmas-eve" preferredBibleId="ESV" />);

      // Passage affordance is ALWAYS visible despite scriptureContent: null and stored collapsed preference
      const affordance = screen.getByTestId('passage-affordance');
      expect(affordance).toHaveTextContent('Luke 2:1-20');
      expect(affordance).toHaveTextContent('ESV');

      // Tapping View fetches and displays verses WITHOUT saving first
      await user.click(screen.getByTestId('passage-view-btn'));
      expect(await screen.findByText(/Caesar Augustus/)).toBeInTheDocument();
      expect(screen.getByTestId('scripture-copyright-footer')).toBeInTheDocument();
      expect(addNote).not.toHaveBeenCalled();
      expect(updateNote).not.toHaveBeenCalled();

      // ESV text is never written to localStorage
      const storageDump = JSON.stringify(window.localStorage);
      expect(storageDump).not.toContain('Caesar Augustus');

      // Closing sheet restores selection/caret/scroll without saving or resetting
      await user.click(screen.getByTestId('scripture-sheet-back-btn'));
      expect(screen.queryByTestId('scripture-sheet')).not.toBeInTheDocument();
      expect(mockEditorState.captureState).toHaveBeenCalledTimes(1);
      expect(mockEditorState.restoreState).toHaveBeenCalledWith({
        from: 12,
        to: 18,
        wasFocused: false,
        scrollTop: 95,
      });
      expect(addNote).not.toHaveBeenCalled();
      expect(updateNote).not.toHaveBeenCalled();
      expect(screen.getByDisplayValue('<p>Unto you is born this day</p>')).toBeInTheDocument();

      // Re-opening View uses in-memory session cache without duplicate network fetch
      await user.click(screen.getByTestId('passage-view-btn'));
      expect(screen.getByText(/Caesar Augustus/)).toBeInTheDocument();
      expect(fetchBibleTextMock).toHaveBeenCalledTimes(1);
      await user.click(screen.getByTestId('scripture-sheet-close'));

      // Saving the ESV note MUST still persist scriptureContent: null
      await user.click(screen.getByTestId('sticky-save-btn'));
      await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1));
      expect(updateNote.mock.calls[0][1].scriptureContent).toBeNull();
      expect(updateNote.mock.calls[0][1].bibleVersion).toBe('ESV');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    }
  });

  it('P0: new sermon note supports + Passage -> Verses focus -> View before save -> refetch on change -> clear back to + Passage', async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    fetchBibleTextMock
      .mockResolvedValueOnce({
        ref: 'Luke 2:1-7',
        version: 'ESV',
        html: '<p>She gave birth to her firstborn son</p>',
        copyright: 'ESV Copyright',
      })
      .mockResolvedValueOnce({
        ref: 'Luke 2:8-14',
        version: 'ESV',
        html: '<p>Glory to God in the highest</p>',
        copyright: 'ESV Copyright',
      });

    try {
      const user = userEvent.setup();
      render(<EditorView preferredBibleId="ESV" />);

      // No reference yet -> + Passage opens Details sheet focused on Verses
      await user.click(screen.getByTestId('add-passage-btn'));
      expect(screen.getByTestId('details-sheet')).toBeInTheDocument();
      const versesInput = screen.getByPlaceholderText(/Verses/i);
      await waitFor(() => expect(document.activeElement).toBe(versesInput));

      // Enter reference and close Details -> affordance shows immediately; View fetches before first save
      await user.type(versesInput, 'Luke 2:1-7');
      await user.click(screen.getByTestId('details-sheet-close'));
      expect(screen.getByTestId('passage-affordance')).toHaveTextContent('Luke 2:1-7');

      await user.click(screen.getByTestId('passage-view-btn'));
      expect(await screen.findByText(/firstborn son/)).toBeInTheDocument();
      expect(addNote).not.toHaveBeenCalled();
      await user.click(screen.getByTestId('scripture-sheet-close'));

      // Change reference -> refetches updated passage
      await user.click(screen.getByTestId('details-toggle-btn'));
      const versesInputAgain = screen.getByPlaceholderText(/Verses/i);
      await user.clear(versesInputAgain);
      await user.type(versesInputAgain, 'Luke 2:8-14');
      await user.click(screen.getByTestId('details-sheet-close'));

      await user.click(screen.getByTestId('passage-view-btn'));
      expect(await screen.findByText(/Glory to God in the highest/)).toBeInTheDocument();
      await user.click(screen.getByTestId('scripture-sheet-close'));

      // Clearing reference returns to + Passage
      await user.click(screen.getByTestId('details-toggle-btn'));
      await user.clear(screen.getByPlaceholderText(/Verses/i));
      await user.click(screen.getByTestId('details-sheet-close'));
      expect(screen.getByTestId('add-passage-btn')).toHaveTextContent('+ Passage');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    }
  });

  it('P0: fetch failure shows Retry without removing passage affordance or losing note text, and reports FUMS for non-ESV sheet display', async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    const webNote: Note = {
      ...existingNote,
      docId: 'web-1',
      title: 'Peace on Earth',
      verses: ['Luke 2:14'],
      scriptureContent: null,
      bibleVersion: 'WEB',
      content: '<p>My sermon notes</p>',
    };
    useNotesMock.mockReturnValue({
      notes: [webNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });
    fetchBibleTextMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ref: 'Luke 2:14',
        version: 'WEB',
        html: '<p>Glory to God in the highest, on earth peace</p>',
        copyright: 'WEB Public Domain',
        fumsToken: 'fums-web-token-123',
      });

    try {
      const user = userEvent.setup();
      render(<EditorView existingNoteId="web-1" preferredBibleId="WEB" />);

      await user.click(screen.getByTestId('passage-view-btn'));
      expect(await screen.findByTestId('scripture-error-state')).toBeInTheDocument();
      expect(screen.getByTestId('scripture-retry-btn')).toBeInTheDocument();
      // Note body & passage affordance preserved
      expect(screen.getByDisplayValue('<p>My sermon notes</p>')).toBeInTheDocument();

      // Retry succeeds and reports FUMS when displayed from the sheet
      await user.click(screen.getByTestId('scripture-retry-btn'));
      expect(await screen.findByText(/on earth peace/)).toBeInTheDocument();
      expect(reportFumsMock).toHaveBeenCalledWith('fums-web-token-123');

      // Closing and reopening from session cache still reports FUMS on display
      await user.click(screen.getByTestId('scripture-sheet-close'));
      expect(screen.getByTestId('passage-affordance')).toHaveTextContent('Luke 2:14');
      reportFumsMock.mockClear();
      await user.click(screen.getByTestId('passage-view-btn'));
      expect(reportFumsMock).toHaveBeenCalledWith('fums-web-token-123');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    }
  });

  it('P1: enters phone keyboard-open focus mode on SE viewport, collapses chrome to slim bars sized to visualViewport, and restores cleanly on Done', async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    const origVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const vvListeners: Record<string, Set<() => void>> = {
      resize: new Set(),
      scroll: new Set(),
    };
    const vv = {
      width: 375,
      height: 370,
      offsetTop: 0,
      addEventListener: vi.fn((ev: string, fn: () => void) => vvListeners[ev]?.add(fn)),
      removeEventListener: vi.fn((ev: string, fn: () => void) => vvListeners[ev]?.delete(fn)),
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });

    const onFocusModeChange = vi.fn();
    const esvNote: Note = {
      ...existingNote,
      docId: 'esv-focus',
      title: 'Christmas Eve Candlelight',
      verses: ['Luke 2:1-20'],
      scriptureContent: null,
      bibleVersion: 'ESV',
      content: '<p>Light shines in the darkness</p>',
    };
    useNotesMock.mockReturnValue({
      notes: [esvNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });

    try {
      const user = userEvent.setup();
      render(
        <EditorView
          existingNoteId="esv-focus"
          preferredBibleId="ESV"
          onFocusModeChange={onFocusModeChange}
        />,
      );

      expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'false');
      expect(screen.getByPlaceholderText('Sermon Title *')).toBeInTheDocument();
      expect(screen.getByTestId('passage-affordance')).toBeInTheDocument();

      // Focusing body enters phone focus mode
      fireEvent.focus(screen.getByLabelText('Sermon Body'));

      const root = screen.getByTestId('editor-root');
      expect(root).toHaveAttribute('data-phone-focus-mode', 'true');
      expect(root.style.height).toBe('370px');
      expect(onFocusModeChange).toHaveBeenCalledWith(true);

      // Large title input collapsed into slim 40px bar; no stacked passage row above body
      expect(screen.queryByPlaceholderText('Sermon Title *')).not.toBeInTheDocument();
      expect(screen.queryByTestId('passage-affordance')).not.toBeInTheDocument();
      expect(screen.getByTestId('focus-bar-title')).toHaveTextContent('Christmas Eve Candlelight');

      // Slim toolbar has 1-tap Passage button and Done button
      expect(screen.getByTestId('toolbar-passage-btn')).toHaveTextContent('Passage');
      expect(screen.getByTestId('keyboard-done-btn')).toBeInTheDocument();

      // 1-tap Passage from focus mode opens Scripture sheet and Back to writing restores focus/caret/scroll
      fetchBibleTextMock.mockResolvedValueOnce({
        ref: 'Luke 2:1-20',
        version: 'ESV',
        html: '<p>Good news of great joy</p>',
        copyright: 'ESV Copyright',
      });
      await user.click(screen.getByTestId('toolbar-passage-btn'));
      expect(await screen.findByText(/Good news of great joy/)).toBeInTheDocument();
      await user.click(screen.getByTestId('scripture-sheet-back-btn'));
      expect(screen.queryByTestId('scripture-sheet')).not.toBeInTheDocument();
      expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true');
      expect(mockEditorState.restoreState).toHaveBeenCalledWith({
        from: 12,
        to: 18,
        wasFocused: true,
        scrollTop: 95,
      });

      // VisualViewport resize updates height dynamically
      act(() => {
        vv.height = 385;
        vvListeners.resize.forEach((fn) => fn());
      });
      expect(root.style.height).toBe('385px');

      // 1-tap Details opens bottom sheet without stacking inline
      await user.click(screen.getByTestId('details-toggle-btn'));
      expect(screen.getByTestId('details-sheet')).toBeInTheDocument();
      await user.click(screen.getByTestId('details-sheet-close'));

      // Re-focus and tap Done to exit focus mode cleanly preserving note content
      fireEvent.focus(screen.getByLabelText('Sermon Body'));
      expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true');
      await user.click(screen.getByTestId('keyboard-done-btn'));
      expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'false');
      expect(onFocusModeChange).toHaveBeenLastCalledWith(false);
      expect(screen.getByDisplayValue('<p>Light shines in the darkness</p>')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
      if (origVV) {
        Object.defineProperty(window, 'visualViewport', origVV);
      } else {
        // @ts-expect-error cleanup
        delete window.visualViewport;
      }
    }
  });

  it('never creates duplicate notes when opening/closing New > Reflection 3x without typing, and reuses existing Day 1 reflection 1:1', async () => {
    vi.useFakeTimers();

    // Open New -> choose Reflection -> wait past autosave -> close/unmount 3 times without typing
    for (let i = 0; i < 3; i++) {
      const { unmount } = render(<EditorView todayReflectionPrefill={todayPrefill} />);
      fireEvent.click(screen.getByRole('button', { name: /Reflection/i }));
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      unmount();
    }
    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).not.toHaveBeenCalled();

    // When a Day 1 reflection already exists, choosing Reflection reuses it (updateNote, never addNote)
    const existingDay1: Note = {
      docId: 'day-1-existing',
      userId: 'u1',
      title: 'Day 1 — Genesis 1 · Matthew 1',
      preacher: '',
      sermonDate: new Date(2027, 0, 1, 12, 0, 0),
      seriesTitle: 'Two-Year Reading Plan',
      verses: ['Genesis 1', 'Matthew 1'],
      tags: ['reading-plan', 'day-001', 'genesis', 'matthew'],
      content: '<p>My real Day 1 takeaway</p>',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: new Date(2027, 0, 1, 12, 0, 0),
      planId: 'two-year-volume-1',
      planDay: 1,
    };
    useNotesMock.mockReturnValue({
      notes: [existingNote, existingDay1],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });

    render(<EditorView todayReflectionPrefill={todayPrefill} />);
    fireEvent.click(screen.getByRole('button', { name: /Reflection/i }));

    // Existing body content is loaded instead of a blank duplicate
    expect(screen.getByDisplayValue('<p>My real Day 1 takeaway</p>')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Sermon Body'), {
      target: { value: '<p>Updated Day 1 takeaway</p>' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });

    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).toHaveBeenCalledWith(
      'day-1-existing',
      expect.objectContaining({ content: '<p>Updated Day 1 takeaway</p>' }),
    );
  });

  it('persists local draft at 500ms without 2.5s Firestore churn, then autosaves online after 15s idle debounce', async () => {
    vi.useFakeTimers();
    const onNoteCreated = vi.fn();

    render(
      <EditorView todayReflectionPrefill={todayPrefill} onNoteCreated={onNoteCreated} />,
    );

    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), {
      target: { value: 'Debounced Draft' },
    });

    expect(addNote).not.toHaveBeenCalled();

    // Local-first draft saves after ~500ms without hitting Firestore
    await act(async () => {
      vi.advanceTimersByTime(LOCAL_DRAFT_DEBOUNCE_MS + 50);
    });
    expect(loadActiveNewDraft('u1')?.title).toBe('Debounced Draft');
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(
      /Saved on this phone — will sync/i,
    );
    expect(addNote).not.toHaveBeenCalled();

    // Still zero Firestore writes at 2.6s (old 2.5s churn removed)
    await act(async () => {
      vi.advanceTimersByTime(2600);
    });
    expect(addNote).not.toHaveBeenCalled();

    // After full online idle debounce (15s), queues one autosave with isAutosave: true
    await act(async () => {
      vi.advanceTimersByTime(ONLINE_AUTOSAVE_DEBOUNCE_MS);
    });

    expect(addNote).toHaveBeenCalledTimes(1);
    expect(addNote).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Debounced Draft' }),
      'gen-1',
      { isAutosave: true },
    );
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1');
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(/Saved/i);
    // After first save, toggle cards collapse to the slim segmented row
    expect(screen.getByTestId('compact-type-toggle')).toBeInTheDocument();
  });

  it('creates a new note with authorName, auto-tags Bible books, adds/removes manual tags, and saves', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onNoteCreated = vi.fn();

    render(<EditorView onSaved={onSaved} onNoteCreated={onNoteCreated} />);

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'God So Loved');
    await user.type(screen.getByPlaceholderText('Preacher'), 'Pastor John');
    await user.type(screen.getByPlaceholderText('Series'), 'Gospel of John');
    await user.type(screen.getByPlaceholderText(/Verses/i), 'John 3:16, 1 Corinthians 13:4');

    expect(await screen.findByText('#john')).toBeInTheDocument();
    expect(screen.getByText('#1corinthians')).toBeInTheDocument();

    const tagInput = screen.getByPlaceholderText('Add tag...');
    await user.type(tagInput, '#love{Enter}');
    expect(screen.getByText('#love')).toBeInTheDocument();
    await user.type(tagInput, 'love{Enter}');
    expect(screen.getAllByText('#love')).toHaveLength(1);

    const loveChip = screen.getByText('#love');
    await user.click(loveChip.querySelector('button')!);
    expect(screen.queryByText('#love')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/Share with group/i));
    await user.type(screen.getByLabelText('Sermon Body'), '<p>Key takeaway</p>');

    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1');
    expect(onSaved).toHaveBeenCalledTimes(1);

    const [payload, id] = addNote.mock.calls[0];
    expect(id).toBe('gen-1');
    expect(payload).toMatchObject({
      title: 'God So Loved',
      authorName: 'Sarah Jenkins',
      preacher: 'Pastor John',
      seriesTitle: 'Gospel of John',
      verses: ['John 3:16', '1 Corinthians 13:4'],
      tags: ['john', '1corinthians'],
      content: '<p>Key takeaway</p>',
      isPublic: true,
    });
  });

  it('never alerts "Failed to save" on cloud sync error; keeps local draft intact with honest status and manual Sync now', async () => {
    addNote.mockRejectedValueOnce(new Error('network error'));
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();

    render(<EditorView />);
    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Failing Note');
    await user.type(screen.getByLabelText('Sermon Body'), '<p>Keep my sermon notes safe</p>');
    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(errSpy).toHaveBeenCalled());
    expect(alertSpy).not.toHaveBeenCalledWith('Failed to save');
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(
      /Saved on this phone — will sync/i,
    );
    expect(screen.getByTestId('editor-sync-now-btn')).toBeInTheDocument();
    // Draft remains safely persisted locally independent of Firestore
    const storedDraft = loadEditorDraft('u1', 'gen-1');
    expect(storedDraft).toMatchObject({
      title: 'Failing Note',
      content: '<p>Keep my sermon notes safe</p>',
    });
  });

  it('loads an existing note with saved scripture and last-saved indicator without redundant auto-fetch', async () => {
    vi.useFakeTimers();
    render(<EditorView existingNoteId="existing-1" />);

    expect(screen.getByDisplayValue('Grace Alone')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Pastor Bob')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-03-10')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Ephesians')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Ephesians 2:8')).toBeInTheDocument();
    expect(screen.getByText('Scripture Reference (ASV)')).toBeInTheDocument();
    expect(screen.getByText('For by grace...')).toBeInTheDocument();
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(/Saved/i);

    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(fetchBibleTextMock).not.toHaveBeenCalled();
  });

  it('uses updateNote when saving an existing note so heartCount is preserved', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} />);
    const titleInput = screen.getByDisplayValue('Grace Alone');
    await user.clear(titleInput);
    await user.type(titleInput, 'Grace Alone Updated');
    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1));
    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).toHaveBeenCalledWith(
      'existing-1',
      expect.objectContaining({ title: 'Grace Alone Updated' }),
    );
    expect(updateNote.mock.calls[0][1]).not.toHaveProperty('heartCount');
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('sanitizes XSS payloads in fetched scripture HTML', async () => {
    vi.useFakeTimers();
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'John 3:16',
      version: 'ESV',
      html: '<p>Safe verse</p><script>window.__xss=1</script><img src=x onerror=alert(1) />',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    const { container } = render(<EditorView />);
    fireEvent.change(screen.getByPlaceholderText(/Verses/i), { target: { value: 'John 3:16' } });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText('Safe verse')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.innerHTML).not.toContain('onerror');
  });

  it('debounces scripture fetching when verses change and supports manual refresh & collapse', async () => {
    vi.useFakeTimers();
    localStorage.setItem('preferredBibleId', 'de4e12af7f28f599-01'); // KJV
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'John 3:16',
      version: 'KJV',
      html: '<p>For God so loved the world</p>',
      copyright: 'KJV Public Domain',
      fumsToken: 'tok-kjv',
    });

    render(<EditorView />);

    const versesInput = screen.getByPlaceholderText(/Verses/i);
    fireEvent.change(versesInput, { target: { value: 'John 3:16' } });

    expect(fetchBibleTextMock).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(fetchBibleTextMock).toHaveBeenCalledWith('John 3:16');
    expect(screen.getByText('For God so loved the world')).toBeInTheDocument();
    expect(screen.getByText('Scripture Reference (KJV)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(KJV\)/i }));
    expect(screen.queryByText('For God so loved the world')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(KJV\)/i }));
    expect(screen.getByText('For God so loved the world')).toBeInTheDocument();

    fetchBibleTextMock.mockResolvedValueOnce(null);
    await act(async () => {
      fireEvent.click(screen.getByTitle('Fetch Scripture'));
    });
    expect(screen.getByText(/Failed to load scripture/i)).toBeInTheDocument();
  });

  it('uses "Hide details" / "Show details" labels and collapses metadata on scroll when unfocused', () => {
    const { container } = render(<EditorView />);
    const toggleBtn = screen.getByTestId('details-toggle-btn');

    expect(toggleBtn).toHaveAttribute('aria-label', 'Hide details');
    expect(toggleBtn).toHaveTextContent('Hide details');

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-label', 'Sermon note — Show details');
    expect(toggleBtn).toHaveTextContent(/Show details/i);

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('Hide details');

    // Scroll collapse
    const scroller = container.firstElementChild as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollTop', { value: 150, configurable: true });
    fireEvent.scroll(scroller);
    expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'true');
  });

  it('places Delete exclusively inside the overflow menu on existing notes and triggers Back cleanly', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} onCancel={onCancel} />);

    expect(screen.queryByRole('menuitem', { name: /Delete note/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Back/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    confirmSpy.mockReturnValueOnce(false);
    await user.click(screen.getByRole('button', { name: /Note options/i }));
    await user.click(screen.getByRole('menuitem', { name: /Delete note/i }));
    expect(removeNote).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: /Note options/i }));
    await user.click(screen.getByRole('menuitem', { name: /Delete note/i }));
    expect(removeNote).toHaveBeenCalledWith('existing-1');
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('auto-saves dirty notes with a title on unmount, and skips when clean or untitled', async () => {
    const onNoteCreated = vi.fn();
    const { unmount } = render(<EditorView onNoteCreated={onNoteCreated} />);

    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), {
      target: { value: 'Auto Saved Draft' },
    });
    unmount();

    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(addNote.mock.calls[0][0]).toMatchObject({ title: 'Auto Saved Draft' });
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1');

    addNote.mockClear();
    const second = render(<EditorView />);
    second.unmount();
    expect(addNote).not.toHaveBeenCalled();
  });

  it('allows an unverified email/password user to check Share with group and publish without a hard block', async () => {
    useAuthMock.mockReturnValue({
      user: { uid: 'u-yahoo', email: 'member@yahoo.com', emailVerified: false },
      loading: false,
    });
    const user = userEvent.setup();
    render(<EditorView />);

    const shareCheckbox = screen.getByLabelText(/Share with group/i);
    expect(shareCheckbox).toBeEnabled();

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Shared By Unverified User');
    await user.click(shareCheckbox);
    expect(shareCheckbox).toBeChecked();

    await user.click(screen.getByTestId('sticky-save-btn'));
    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(addNote.mock.calls[0][0]).toMatchObject({
      title: 'Shared By Unverified User',
      isPublic: true,
    });
  });

  it('P0 (desktop): existing ESV note with scriptureContent: null keeps collapsible Scripture panel visible even when collapsed preference stored, and fetches on expand without saving', async () => {
    window.localStorage.setItem('sanctuary_editor_scripture_collapsed_u1', 'true');
    const esvNote: Note = {
      ...existingNote,
      docId: 'esv-desktop-1',
      title: 'Desktop ESV Note',
      verses: ['Luke 2:1-20'],
      scriptureContent: null,
      bibleVersion: 'ESV',
      content: '<p>Notes body</p>',
    };
    useNotesMock.mockReturnValue({
      notes: [esvNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'Luke 2:1-20',
      version: 'ESV',
      html: '<p>And in the same region there were shepherds...</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    const user = userEvent.setup();
    render(<EditorView existingNoteId="esv-desktop-1" preferredBibleId="ESV" />);

    const toggle = screen.getByTestId('scripture-ref-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('Scripture Reference (ESV)');
    expect(toggle).toHaveTextContent('Luke 2:1-20');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText(/there were shepherds/)).toBeInTheDocument();
    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).not.toHaveBeenCalled();
  });

  it('persists local draft on pagehide/visibilitychange and restores it verbatim after reload/crash (without storing ESV text)', async () => {
    const user = userEvent.setup();
    const first = render(<EditorView />);

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Sunday Morning Sermon');
    await user.type(screen.getByPlaceholderText('Preacher'), 'Pastor Mark');
    await user.type(screen.getByPlaceholderText('Series'), 'Romans');
    await user.type(screen.getByPlaceholderText(/Verses/i), 'Romans 8:1-11');
    await user.type(screen.getByLabelText('Sermon Body'), '<p>No condemnation in Christ Jesus</p>');

    // Simulate pagehide before crash/reload (bypass unmount autosave by clearing title? No: simulate sudden crash)
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    const savedDraft = loadActiveNewDraft('u1');
    expect(savedDraft).toMatchObject({
      noteId: 'gen-1',
      title: 'Sunday Morning Sermon',
      preacher: 'Pastor Mark',
      seriesTitle: 'Romans',
      versesText: 'Romans 8:1-11',
      content: '<p>No condemnation in Christ Jesus</p>',
    });
    // Draft never stores scripture HTML
    expect(savedDraft).not.toHaveProperty('scriptureContent');

    // Simulate reload: mount fresh EditorView with same localStorage (before first.unmount clears pointer)
    const second = render(<EditorView />);
    expect(second.getAllByDisplayValue('Sunday Morning Sermon').length).toBeGreaterThanOrEqual(1);
    expect(second.getAllByDisplayValue('Pastor Mark').length).toBeGreaterThanOrEqual(1);
    expect(second.getAllByDisplayValue('Romans').length).toBeGreaterThanOrEqual(1);
    expect(second.getAllByDisplayValue('Romans 8:1-11').length).toBeGreaterThanOrEqual(1);
    expect(
      second.getAllByDisplayValue('<p>No condemnation in Christ Jesus</p>').length,
    ).toBeGreaterThanOrEqual(1);

    first.unmount();
    second.unmount();
  });

  it('offline airplane mode: saves locally without network, never fetches scripture or profile, and never shows Failed to save', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const onSaved = vi.fn();
    const user = userEvent.setup();

    render(<EditorView onSaved={onSaved} />);

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Church Offline Sermon');
    await user.type(screen.getByPlaceholderText(/Verses/i), 'Psalm 23');
    await user.type(screen.getByLabelText('Sermon Body'), '<p>The Lord is my shepherd</p>');

    // Offline gate: scripture auto-fetch does not fire and profile getDoc does not fire
    expect(fetchBibleTextMock).not.toHaveBeenCalled();
    expect(fetchUserProfileMock).not.toHaveBeenCalled();

    // Manual Save succeeds locally immediately and allows navigating away
    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('gen-1'));
    expect(alertSpy).not.toHaveBeenCalled();
    expect(fetchUserProfileMock).not.toHaveBeenCalled();
    // Draft stays persisted in localStorage until confirmed synced (not cleared on Save tap)
    const draft = loadEditorDraft('u1', 'gen-1');
    expect(draft).toMatchObject({
      title: 'Church Offline Sermon',
      versesText: 'Psalm 23',
      content: '<p>The Lord is my shepherd</p>',
      hasSubmittedSave: true,
    });
  });

  it('offline scripture panel shows calm offline message instead of calling /api/scripture or error spam', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
    const user = userEvent.setup();

    render(<EditorView />);
    await user.type(screen.getByPlaceholderText(/Verses/i), 'John 3:16');
    await user.click(screen.getByTitle('Fetch Scripture'));

    expect(fetchBibleTextMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('scripture-offline-state')).toHaveTextContent(
      /Offline — scripture will load when you’re back online/i,
    );
    expect(screen.queryByTestId('scripture-error-state')).not.toBeInTheDocument();
  });

  it('ESV session cache survives EditorView unmount/remount, serves offline expand with zero fetches, preserves displayed verses on offline miss, and never persists ESV HTML', async () => {
    const esvNote: Note = {
      ...existingNote,
      docId: 'esv-church-1',
      title: 'Dec 27 Sermon',
      verses: ['Luke 2:1-20'],
      scriptureContent: null,
      bibleVersion: 'ESV',
      content: '<p>Notes taken during worship</p>',
    };
    useNotesMock.mockReturnValue({
      notes: [esvNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });
    const esvSentinelHtml = '<p>ESV_SENTINEL_CAESAR_AUGUSTUS_TEXT</p>';
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'Luke 2:1-20',
      version: 'ESV',
      html: esvSentinelHtml,
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    // Keep desktop panel collapsed initially so we exercise explicit expand offline after remount
    window.localStorage.setItem('sanctuary_editor_scripture_collapsed_u1', 'true');
    const user = userEvent.setup();

    // 1. Online mount: expand Scripture panel -> fetches ESV once and caches in module-level LRU
    const first = render(<EditorView existingNoteId="esv-church-1" preferredBibleId="ESV" />);
    await user.click(screen.getByTestId('scripture-ref-toggle'));
    expect(await screen.findByText(/ESV_SENTINEL_CAESAR_AUGUSTUS_TEXT/)).toBeInTheDocument();
    expect(fetchBibleTextMock).toHaveBeenCalledTimes(1);

    // Save note online/locally and unmount EditorView (leaving the editor)
    await user.click(screen.getByTestId('sticky-save-btn'));
    await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1));
    expect(updateNote.mock.calls[0][1].scriptureContent).toBeNull();
    first.unmount();

    // 2. Switch to airplane mode, collapse panel again, and remount EditorView for the same note
    window.localStorage.setItem('sanctuary_editor_scripture_collapsed_u1', 'true');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
    fetchBibleTextMock.mockClear();

    render(<EditorView existingNoteId="esv-church-1" preferredBibleId="ESV" />);
    await user.click(screen.getByTestId('scripture-ref-toggle'));

    // Served immediately from session-wide LRU cache with ZERO network calls
    expect(await screen.findByText(/ESV_SENTINEL_CAESAR_AUGUSTUS_TEXT/)).toBeInTheDocument();
    expect(fetchBibleTextMock).not.toHaveBeenCalled();

    // 3. Offline cache miss for an uncached reference change does NOT wipe currently displayed verses
    const versesInput = screen.getByPlaceholderText(/Verses/i);
    await user.type(versesInput, ', Romans 8:28');
    await user.click(screen.getByTitle('Fetch Scripture'));

    expect(fetchBibleTextMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('scripture-offline-state')).toBeInTheDocument();
    expect(screen.getByText(/ESV_SENTINEL_CAESAR_AUGUSTUS_TEXT/)).toBeInTheDocument();

    // 4. Hard constraint: ESV HTML was NEVER written to localStorage, drafts, or pending write queue
    expect(JSON.stringify(window.localStorage)).not.toContain('ESV_SENTINEL_CAESAR_AUGUSTUS_TEXT');
    expect(loadEditorDraft('u1', 'esv-church-1')).not.toHaveProperty('scriptureContent');
    expect(JSON.stringify(readPendingWrites('u1'))).not.toContain(
      'ESV_SENTINEL_CAESAR_AUGUSTUS_TEXT',
    );
  });

  it('clamps stale iOS visualViewport metrics on PWA resume (pageshow/visibilitychange/focus) and exits focus mode cleanly when keyboard is closed', () => {
    // Direct clamping guardrails: offsetTop within [0, innerHeight - height], height within (0, innerHeight]
    expect(clampViewportMetrics(375, 667, { width: 375, height: 370, offsetTop: 900 })).toEqual({
      width: 375,
      height: 370,
      offsetTop: 297,
      keyboardOpen: true,
    });
    expect(clampViewportMetrics(375, 667, { width: 375, height: 0, offsetTop: 500 })).toEqual({
      width: 375,
      height: 667,
      offsetTop: 0,
      keyboardOpen: false,
    });
    expect(clampViewportMetrics(375, 667, { width: 375, height: 667, offsetTop: 450 })).toEqual({
      width: 375,
      height: 667,
      offsetTop: 0,
      keyboardOpen: false,
    });

    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    const origVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const vv = {
      width: 375,
      height: 370,
      offsetTop: 0,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });

    const onFocusModeChange = vi.fn();
    try {
      render(<EditorView existingNoteId="existing-1" onFocusModeChange={onFocusModeChange} />);

      // Enter phone focus mode while keyboard is open
      fireEvent.focus(screen.getByLabelText('Sermon Body'));
      const root = screen.getByTestId('editor-root');
      expect(root).toHaveAttribute('data-phone-focus-mode', 'true');

      // Case 1: PWA resumes with stale off-screen offsetTop (e.g. 800px) while keyboard is still open
      vv.offsetTop = 800;
      vv.height = 370;
      act(() => {
        window.dispatchEvent(new Event('pageshow'));
      });
      // Clamped so top + height <= innerHeight (297 + 370 === 667), never pushed off-screen
      expect(root).toHaveAttribute('data-phone-focus-mode', 'true');
      expect(root.style.top).toBe('297px');
      expect(root.style.height).toBe('370px');

      // Case 2: PWA resumes from Apple Notes with keyboard actually closed (vv.height === innerHeight)
      vv.offsetTop = 420;
      vv.height = 667;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });

      // Cleanly exits phone focus mode and blurs editor instead of leaving a blank fixed layer
      expect(root).toHaveAttribute('data-phone-focus-mode', 'false');
      expect(mockEditorState.blur).toHaveBeenCalled();
      expect(onFocusModeChange).toHaveBeenLastCalledWith(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
      if (origVV) {
        Object.defineProperty(window, 'visualViewport', origVV);
      } else {
        // @ts-expect-error cleanup
        delete window.visualViewport;
      }
    }
  });
});
