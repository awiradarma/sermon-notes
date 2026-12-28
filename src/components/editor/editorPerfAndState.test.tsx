import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React, { Profiler } from 'react';
import type { Note } from '../../lib/types';

const useAuthMock = vi.hoisted(() => vi.fn());
const useNotesMock = vi.hoisted(() => vi.fn());
const useUserProfileMock = vi.hoisted(() => vi.fn());
const tipTapCallbacks = vi.hoisted(() => ({
  onChange: null as null | ((html: string) => void),
  onBodyActivity: null as null | ((hasText: boolean) => void),
  liveHtml: '',
}));

vi.mock('../auth/AuthProvider', () => ({ useAuth: useAuthMock }));
vi.mock('../../lib/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/hooks')>();
  return {
    ...actual,
    useNotes: useNotesMock,
    useUserProfile: useUserProfileMock,
  };
});
vi.mock('./TipTapEditor', async () => {
  const ReactMod = await import('react');
  return {
    TipTapEditor: ReactMod.memo(
      ReactMod.forwardRef(function PerfMockTipTap(
        {
          content,
          onChange,
          onBodyActivity,
          onFocusChange,
        }: {
          content: string;
          onChange: (html: string) => void;
          onBodyActivity?: (hasText: boolean) => void;
          onFocusChange?: (focused: boolean) => void;
        },
        ref: React.Ref<unknown>,
      ) {
        tipTapCallbacks.onChange = onChange;
        tipTapCallbacks.onBodyActivity = onBodyActivity ?? null;
        ReactMod.useEffect(() => {
          tipTapCallbacks.liveHtml = content;
        }, [content]);
        ReactMod.useImperativeHandle(ref, () => ({
          captureState: () => null,
          restoreState: () => {},
          getHTML: () => tipTapCallbacks.liveHtml,
          focus: () => {},
          blur: () => {},
        }));
        return (
          <textarea
            aria-label="Sermon Body"
            defaultValue={content}
            onFocus={() => onFocusChange?.(true)}
            onBlur={() => onFocusChange?.(false)}
          />
        );
      }),
    ),
  };
});

import { EditorView, LOCAL_DRAFT_DEBOUNCE_MS, ONLINE_AUTOSAVE_DEBOUNCE_MS } from './EditorView';
import { LibraryView } from '../library/LibraryView';
import { SyncIndicator } from '../common/SyncIndicator';
import {
  clearEditorDraft,
  loadActiveNewDraft,
  loadEditorDraft,
  saveEditorDraft,
} from '../../lib/draftStorage';
import { resetNetworkControllerForTests } from '../../lib/networkStatus';
import { reconcileSnapshotPendingState, resetWriteQueueForTests } from '../../lib/writeQueue';

const longBody =
  '<p>' + 'Grace and peace to you from God our Father. '.repeat(350) + '</p>';

const dec27Note: Note = {
  docId: 'dec27-note',
  userId: 'u1',
  title: 'Dec 27 Sunday Sermon',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 11, 27, 12, 0, 0),
  seriesTitle: 'Ephesians',
  verses: ['Ephesians 1:3-14'],
  tags: ['ephesians', 'grace'],
  content: longBody,
  scriptureContent: '<p>Blessed be the God and Father...</p>',
  bibleVersion: 'WEB',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  updatedAt: new Date(2026, 11, 27, 12, 30, 0),
};

describe('v1.9.10 Part A (performance) & Part B (note-state clarity & draft lifecycle)', () => {
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;
  const originalVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');

  beforeEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    resetNetworkControllerForTests();
    resetWriteQueueForTests();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });

    useAuthMock.mockReturnValue({ user: { uid: 'u1', email: 'andre@church.org' }, loading: false });
    useNotesMock.mockReturnValue({
      notes: [dec27Note],
      loading: false,
      pendingNoteIds: new Set<string>(),
      addNote: vi.fn().mockResolvedValue({ id: 'gen-1' }),
      updateNote: vi.fn().mockResolvedValue(undefined),
      removeNote: vi.fn().mockResolvedValue(undefined),
      generateNoteId: vi.fn(() => 'gen-1'),
    });
    useUserProfileMock.mockReturnValue({
      profile: null,
      loading: false,
      displayName: 'Andre',
      knownPreachers: ['Pastor Bob'],
      knownTags: ['grace'],
      advancedViews: false,
      defaultReflectionPublic: false,
      updateUserProfile: vi.fn(),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    if (originalVV) {
      Object.defineProperty(window, 'visualViewport', originalVV);
    } else {
      // @ts-expect-error cleanup
      delete window.visualViewport;
    }
    vi.restoreAllMocks();
  });

  it('Part A: 0 EditorView re-renders during 40 body edits, 0 on 30 no-op visualViewport scrolls, 0 on draft saves, no SyncIndicator/EditorView snapshot loop, and no LibraryView card remounts', () => {
    const vvListeners: Record<string, Set<() => void>> = { resize: new Set(), scroll: new Set() };
    const vv = {
      width: 375,
      height: 370,
      offsetTop: 0,
      addEventListener: (ev: string, fn: () => void) => vvListeners[ev]?.add(fn),
      removeEventListener: (ev: string, fn: () => void) => vvListeners[ev]?.delete(fn),
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });

    let editorRenders = 0;
    let syncRenders = 0;

    // Intentionally render SyncIndicator (userId=undefined, activeUserId=null) alongside EditorView (userId='u1'):
    // verifies per-user snapshot cache prevents useSyncExternalStore Maximum update depth loop
    const { unmount } = render(
      <>
        <Profiler id="sync" onRender={() => { syncRenders += 1; }}>
          <SyncIndicator />
        </Profiler>
        <Profiler id="editor" onRender={() => { editorRenders += 1; }}>
          <EditorView existingNoteId="dec27-note" />
        </Profiler>
      </>,
    );

    // 1. 40 separate body keystroke events -> at most 1 render (first hasStartedTyping transition), 0 thereafter
    const e0 = editorRenders;
    for (let i = 0; i < 40; i++) {
      act(() => {
        tipTapCallbacks.liveHtml = longBody + `<p>line ${i}</p>`;
        tipTapCallbacks.onBodyActivity?.(true);
      });
    }
    const keystrokeRenders = editorRenders - e0;
    expect(keystrokeRenders).toBeLessThanOrEqual(1);

    // 2. 30 separate no-op visualViewport.scroll events -> 0 EditorView re-renders
    const e1 = editorRenders;
    for (let i = 0; i < 30; i++) {
      act(() => {
        vvListeners.scroll.forEach((fn) => fn());
      });
    }
    const scrollRenders = editorRenders - e1;
    expect(scrollRenders).toBe(0);

    // 3. 10 separate saveEditorDraft calls -> 0 EditorView re-renders and 0 SyncIndicator re-renders
    const e2 = editorRenders;
    const s2 = syncRenders;
    for (let i = 0; i < 10; i++) {
      act(() => {
        saveEditorDraft({
          noteId: 'dec27-note',
          userId: 'u1',
          isNewNote: false,
          title: 'Dec 27 Sunday Sermon',
          preacher: 'Pastor Bob',
          sermonDate: '2026-12-27',
          seriesTitle: 'Ephesians',
          versesText: 'Ephesians 1:3-14',
          tags: ['ephesians', 'grace'],
          content: longBody + `<p>draft ${i}</p>`,
          isPublic: false,
          savedLocallyAt: Date.now(),
        });
      });
    }
    expect(editorRenders - e2).toBe(0);
    expect(syncRenders - s2).toBe(0);

    // 4. Skip-if-unchanged: saving identical draft twice skips redundant localStorage.setItem
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const draftPayload = {
      noteId: 'skip-test',
      userId: 'u1',
      isNewNote: false,
      title: 'Same',
      preacher: '',
      sermonDate: '2026-12-28',
      seriesTitle: '',
      versesText: '',
      tags: [] as string[],
      content: '<p>Unchanged body</p>',
      isPublic: false,
      savedLocallyAt: Date.now(),
    };
    expect(saveEditorDraft(draftPayload)).toBe(true);
    const writesAfterFirst = setItemSpy.mock.calls.length;
    expect(saveEditorDraft({ ...draftPayload, savedLocallyAt: Date.now() + 5000 })).toBe(false);
    expect(setItemSpy.mock.calls.length).toBe(writesAfterFirst);

    unmount();

    // 5. LibraryView with 50 notes keeps NoteCard DOM nodes mounted across filter typing (no remount thrash)
    const fiftyNotes: Note[] = Array.from({ length: 50 }, (_, idx) => ({
      ...dec27Note,
      docId: `n-${idx}`,
      title: `Sermon ${idx} Grace`,
      content: '<p>body</p>',
    }));
    useNotesMock.mockReturnValue({
      notes: fiftyNotes,
      loading: false,
      pendingNoteIds: new Set<string>(),
      addNote: vi.fn(),
      updateNote: vi.fn(),
      removeNote: vi.fn(),
      generateNoteId: vi.fn(),
    });
    const lib = render(<LibraryView />);
    const cardBefore = lib.container.querySelector('[role="button"]');
    fireEvent.change(lib.getByLabelText('Search notes'), { target: { value: 'Sermon' } });
    const cardAfter = lib.container.querySelector('[role="button"]');
    expect(cardBefore).toBe(cardAfter);
    lib.unmount();
  });

  it('Part B: clearly identifies existing note (title+date), new note, and restored untitled stub draft in both normal and phone focus modes without auto-deleting', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 375,
        height: 370,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    // 1. Existing note shows clear title + Dec 27 date in normal mode AND phone focus mode
    const existing = render(<EditorView existingNoteId="dec27-note" />);
    expect(screen.getByTestId('editor-note-identity')).toHaveTextContent(
      /Editing note · Dec 27 Sunday Sermon · Dec 27/i,
    );
    expect(screen.queryByTestId('editor-draft-banner')).not.toBeInTheDocument();

    fireEvent.focus(screen.getByLabelText('Sermon Body'));
    expect(screen.getByTestId('focus-bar-title')).toHaveTextContent(/Dec 27 Sunday Sermon · Dec 27/i);
    existing.unmount();

    // 2. Restored untitled stub draft (exact Dec 28 field-report scenario) is explicitly labeled
    //    as "Restored draft" in BOTH normal mode AND phone focus mode, and is NOT auto-deleted
    saveEditorDraft({
      noteId: 'stub-dec28',
      userId: 'u1',
      isNewNote: true,
      title: '',
      preacher: '',
      sermonDate: '2026-12-28',
      seriesTitle: '',
      versesText: '',
      tags: [],
      content: '<p>Address your own thoroughly / S</p>',
      isPublic: false,
      savedLocallyAt: new Date(2026, 11, 28, 8, 5, 0).getTime(),
      hasSubmittedSave: false,
    });

    const restored = render(<EditorView />);
    expect(screen.getByTestId('editor-note-identity')).toHaveTextContent(/Restored draft · Dec 28/i);
    expect(screen.getByTestId('editor-draft-banner')).toHaveTextContent(/Restored unsaved draft/i);

    fireEvent.focus(screen.getByLabelText('Sermon Body'));
    expect(screen.getByTestId('focus-bar-title')).toHaveTextContent(/Restored draft · Dec 28/i);
    // Draft is preserved (never auto-deleted)
    expect(loadActiveNewDraft('u1')?.noteId).toBe('stub-dec28');
    restored.unmount();
  });

  it('Part B: surfaces "Unsaved changes on this phone" when a local draft differs from the synced note, and never resurrects a cleared draft after confirmed sync', async () => {
    vi.useFakeTimers();
    const updateNote = vi.fn().mockResolvedValue(undefined);
    useNotesMock.mockReturnValue({
      notes: [dec27Note],
      loading: false,
      pendingNoteIds: new Set<string>(),
      addNote: vi.fn().mockResolvedValue({ id: 'gen-1' }),
      updateNote,
      removeNote: vi.fn().mockResolvedValue(undefined),
      generateNoteId: vi.fn(() => 'gen-1'),
    });

    // 1. Local draft differs from synced note -> clearly flagged with editor-draft-banner
    saveEditorDraft({
      noteId: 'dec27-note',
      userId: 'u1',
      isNewNote: false,
      title: 'Dec 27 Sunday Sermon',
      preacher: 'Pastor Bob',
      sermonDate: '2026-12-27',
      seriesTitle: 'Ephesians',
      versesText: 'Ephesians 1:3-14',
      tags: ['ephesians', 'grace'],
      content: '<p>Local unsaved edit that differs from synced note</p>',
      isPublic: false,
      savedLocallyAt: Date.now(),
      hasSubmittedSave: false,
    });

    const first = render(<EditorView existingNoteId="dec27-note" />);
    expect(screen.getByTestId('editor-draft-banner')).toHaveTextContent(
      /Unsaved changes on this phone/i,
    );
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(
      /Saved on this phone — will sync/i,
    );

    // 2. Online autosave submits the edit, then Firestore confirms sync (clearing draft)
    tipTapCallbacks.liveHtml = '<p>Synced edit</p>';
    act(() => {
      tipTapCallbacks.onBodyActivity?.(true);
    });
    await act(async () => {
      vi.advanceTimersByTime(LOCAL_DRAFT_DEBOUNCE_MS + ONLINE_AUTOSAVE_DEBOUNCE_MS + 100);
    });
    expect(updateNote).toHaveBeenCalledTimes(1);

    // Firestore snapshot confirms hasPendingWrites === false -> clears local draft
    act(() => {
      reconcileSnapshotPendingState('u1', [{ docId: 'dec27-note', hasPendingWrites: false }]);
    });
    expect(loadEditorDraft('u1', 'dec27-note')).toBeNull();

    // 3. Switching apps (visibilitychange hidden + pagehide) and unmounting MUST NOT resurrect the cleared draft
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
    });
    first.unmount();

    expect(loadEditorDraft('u1', 'dec27-note')).toBeNull();
    expect(loadActiveNewDraft('u1')).toBeNull();
    clearEditorDraft('u1', 'dec27-note');
  });

  it('v1.9.11: zero render churn while typing during a simulated stuck sync and full >=30 KB nested-list content survives edit, save, and reopen', async () => {
    const nestedSection = [
      '<h2>Main Point</h2>',
      '<ul><li><p><strong>Key truth:</strong> Hold fast to the word of life.</p>',
      '<ul><li><p><em>Nested bullet:</em> Practical sermon application for the week ahead.</p></li></ul>',
      '</li></ul>',
    ].join('');
    const largeContent = Array.from({ length: 170 }, () => nestedSection).join('');
    expect(largeContent.length).toBeGreaterThanOrEqual(30_000);

    const largeNote: Note = {
      ...dec27Note,
      docId: 'dec27-large',
      title: 'Dec 27 Long Sermon',
      content: largeContent,
    };

    const persistedUpdates: Array<{ id: string; data: Partial<Note> }> = [];
    const updateNote = vi.fn().mockImplementation(async (id: string, data: Partial<Note>) => {
      persistedUpdates.push({ id, data });
      if (typeof data.content === 'string') {
        largeNote.content = data.content;
      }
    });

    useNotesMock.mockReturnValue({
      notes: [largeNote],
      loading: false,
      pendingNoteIds: new Set<string>(['dec27-large']),
      addNote: vi.fn().mockResolvedValue({ id: 'gen-1' }),
      updateNote,
      removeNote: vi.fn().mockResolvedValue(undefined),
      generateNoteId: vi.fn(() => 'gen-1'),
    });

    // Simulate a stuck Firestore pending state on dec27-large
    act(() => {
      reconcileSnapshotPendingState('u1', [{ docId: 'dec27-large', hasPendingWrites: true }]);
    });

    let editorRenders = 0;
    const first = render(
      <Profiler id="editor-stuck" onRender={() => { editorRenders += 1; }}>
        <EditorView existingNoteId="dec27-large" />
      </Profiler>,
    );

    const rendersBeforeTyping = editorRenders;
    const updatedLargeHtml =
      '<ul><li><p>Newly bulleted top line</p></li></ul>' + largeContent;

    // 25 typing events + 10 repeated snapshot reconciles during stuck sync -> 0 extra EditorView re-renders
    for (let i = 0; i < 25; i++) {
      act(() => {
        tipTapCallbacks.liveHtml = updatedLargeHtml;
        tipTapCallbacks.onBodyActivity?.(true);
      });
    }
    for (let i = 0; i < 10; i++) {
      act(() => {
        reconcileSnapshotPendingState('u1', [{ docId: 'dec27-large', hasPendingWrites: true }]);
      });
    }
    expect(editorRenders - rendersBeforeTyping).toBe(0);

    // Explicit Save preserves the entire >=30 KB note + new bullet intact
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    expect(updateNote).toHaveBeenCalledTimes(1);
    expect(persistedUpdates[0].data.content).toBe(updatedLargeHtml);
    expect((persistedUpdates[0].data.content ?? '').length).toBeGreaterThanOrEqual(30_000);
    first.unmount();

    // Clear draft as if synced, reopen -> full >=30 KB edited content is intact
    clearEditorDraft('u1', 'dec27-large');
    const reopened = render(<EditorView existingNoteId="dec27-large" />);
    const textarea = screen.getByLabelText('Sermon Body') as HTMLTextAreaElement;
    expect(textarea.value).toBe(updatedLargeHtml);
    expect(textarea.value.length).toBeGreaterThanOrEqual(30_000);
    reopened.unmount();
  });
});
