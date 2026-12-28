import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from './EditorView';
import { AppShell } from '../layout/AppShell';
import { ThemeProvider } from '../theme-provider';
import {
  clearEditorDraft,
  saveEditorDraft,
} from '../../lib/draftStorage';
import { resetNetworkControllerForTests } from '../../lib/networkStatus';
import { resetWriteQueueForTests } from '../../lib/writeQueue';
import type { Note } from '../../lib/types';

// NOTE: Intentionally uses the REAL TipTapEditor (NOT mocked) + real AppShell + real EditorView
// to reproduce the exact iPhone PWA new-note capture flow end-to-end.

const useAuthMock = vi.hoisted(() => vi.fn());
const useNotesMock = vi.hoisted(() => vi.fn());
const useUserProfileMock = vi.hoisted(() => vi.fn());

vi.mock('../auth/AuthProvider', () => ({ useAuth: useAuthMock }));
vi.mock('../../lib/hooks', () => ({
  useNotes: useNotesMock,
  useUserProfile: useUserProfileMock,
  resolveDisplayName: () => 'Andre',
}));
vi.mock('../../lib/bibleApi', async () => {
  const actual = await vi.importActual<typeof import('../../lib/bibleApi')>('../../lib/bibleApi');
  return {
    ...actual,
    fetchBibleText: vi.fn().mockResolvedValue(null),
    reportFums: vi.fn(),
  };
});

function mockPhoneViewport(width: number, height: number, vvHeight: number = height, vvOffsetTop = 0) {
  const listeners: Record<string, Set<() => void>> = { resize: new Set(), scroll: new Set() };
  const vv = {
    width,
    height: vvHeight,
    offsetTop: vvOffsetTop,
    addEventListener: (ev: string, fn: () => void) => listeners[ev]?.add(fn),
    removeEventListener: (ev: string, fn: () => void) => listeners[ev]?.delete(fn),
  };
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
  return {
    vv,
    setVisualViewport(nextHeight: number, nextOffsetTop = 0) {
      vv.height = nextHeight;
      vv.offsetTop = nextOffsetTop;
      listeners.resize.forEach((fn) => fn());
    },
  };
}

function pasteTextIntoProseMirror(proseMirror: HTMLElement, text: string) {
  const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
    clipboardData: { getData: (type: string) => string; types: string[] };
  };
  Object.defineProperty(pasteEvent, 'clipboardData', {
    value: {
      types: ['text/plain'],
      getData: (type: string) => (type === 'text/plain' ? text : ''),
    },
  });
  fireEvent(proseMirror, pasteEvent);
}

describe('Phone new-note capture flow (real TipTapEditor + EditorView + AppShell)', () => {
  const origWidth = window.innerWidth;
  const origHeight = window.innerHeight;
  const origVV = window.visualViewport;
  const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    resetNetworkControllerForTests();
    resetWriteQueueForTests();

    useAuthMock.mockReturnValue({
      user: { uid: 'u1', email: 'andre@church.org', displayName: 'Andre' },
      loading: false,
    });
    useUserProfileMock.mockReturnValue({
      displayName: 'Andre',
      profile: { knownPreachers: ['Daniel Mollenkopf'], knownTags: ['matthew'] },
      knownPreachers: ['Daniel Mollenkopf'],
      knownTags: ['matthew'],
      defaultReflectionPublic: false,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: origVV });
    if (origOnLine) {
      Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
    }
    resetNetworkControllerForTests();
    resetWriteQueueForTests();
  });

  it.each([
    { label: 'iPhone SE (375x667)', width: 375, height: 667, kbHeight: 350 },
    { label: 'iPhone 14 (390x844)', width: 390, height: 844, kbHeight: 490 },
  ])(
    '$label: New -> Title -> tap writing canvas -> window.focus before keyboard shrinks -> enter body -> Save persists full body',
    async ({ width, height, kbHeight }) => {
      const user = userEvent.setup();
      const vp = mockPhoneViewport(width, height, height, 0);
      const addNote = vi.fn().mockResolvedValue({ id: 'new-phone-note' });
      const onSaved = vi.fn();

      useNotesMock.mockReturnValue({
        notes: [],
        loading: false,
        pendingNoteIds: new Set<string>(),
        addNote,
        updateNote: vi.fn().mockResolvedValue(undefined),
        removeNote: vi.fn().mockResolvedValue(undefined),
        generateNoteId: vi.fn(() => 'new-phone-note'),
      });

      const { container } = render(
        <ThemeProvider>
          <AppShell activeTab="write" setActiveTab={vi.fn()}>
            <EditorView onSaved={onSaved} />
          </AppShell>
        </ThemeProvider>,
      );

      // 1. Enter title on phone
      const titleInput = screen.getByPlaceholderText('Sermon Title *') as HTMLInputElement;
      await user.click(titleInput);
      await user.type(titleInput, 'Sunday Morning Notes');
      expect(titleInput.value).toBe('Sunday Morning Notes');

      // 2. Verify writing area has full-height EditorContent wrapper, non-blocking placeholder, and no blocking overlays
      const proseMirror = container.querySelector('.ProseMirror') as HTMLElement;
      expect(proseMirror).toBeInTheDocument();
      expect(proseMirror.getAttribute('contenteditable')).toBe('true');
      expect(screen.queryByTestId('sync-detail-sheet')).not.toBeInTheDocument();

      const placeholder = screen.getByTestId('editor-body-placeholder');
      expect(placeholder.className).toContain('pointer-events-none');

      const writingArea = screen.getByTestId('editor-writing-area');
      const editorContentWrapper = proseMirror.parentElement as HTMLElement;
      expect(editorContentWrapper.className).toContain('h-full');
      expect(editorContentWrapper.className).toContain('flex-1');

      // 3. Tapping anywhere on the writing-area container focuses ProseMirror and enters phone focus mode
      fireEvent.click(writingArea);
      fireEvent.focus(proseMirror);
      await waitFor(() =>
        expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true'),
      );

      // 4. Regression: iOS firing window.focus BEFORE visualViewport finishes shrinking (keyboardOpen still false)
      //    MUST NOT blur the editor or exit phone focus mode!
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true');

      // Keyboard finishes animating open
      act(() => {
        vp.setVisualViewport(kbHeight, 0);
      });
      expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true');

      // 5. Enter body text into real ProseMirror instance
      act(() => {
        pasteTextIntoProseMirror(proseMirror, 'Point 1: Grace is greater than our sin');
      });
      await waitFor(() =>
        expect(proseMirror.textContent).toContain('Point 1: Grace is greater than our sin'),
      );
      // Placeholder disappears once body has text
      expect(screen.queryByTestId('editor-body-placeholder')).not.toBeInTheDocument();

      // 6. Tap Save -> persists title + typed body cleanly
      await act(async () => {
        fireEvent.click(screen.getByTestId('sticky-save-btn'));
      });

      await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
      const savedPayload = addNote.mock.calls[0][0] as Partial<Note>;
      expect(savedPayload.title).toBe('Sunday Morning Notes');
      expect(savedPayload.content).toContain('Point 1: Grace is greater than our sin');
      expect(onSaved).toHaveBeenCalledWith('new-phone-note');
    },
  );

  it('restored-draft and existing-note variants on phone (375x667) remain editable and savable', async () => {
    mockPhoneViewport(375, 667, 667, 0);
    const addNote = vi.fn().mockResolvedValue({ id: 'restored-1' });
    const updateNote = vi.fn().mockResolvedValue(undefined);
    const existingNote: Note = {
      docId: 'dec27-judge',
      userId: 'u1',
      title: 'Judge Not?',
      preacher: 'Daniel Mollenkopf',
      sermonDate: new Date('2026-12-27T12:00:00Z'),
      seriesTitle: '',
      verses: ['Matthew 7:1-6'],
      tags: ['matthew'],
      imageUrls: [],
      content: '<p>Existing Dec 27 content</p>',
      isPublic: false,
      heartCount: 0,
      updatedAt: new Date('2026-12-27T13:00:00Z'),
    };

    useNotesMock.mockReturnValue({
      notes: [existingNote],
      loading: false,
      pendingNoteIds: new Set<string>(),
      addNote,
      updateNote,
      removeNote: vi.fn().mockResolvedValue(undefined),
      generateNoteId: vi.fn(() => 'gen-unused'),
    });

    // Variant A: restored untitled active_new_draft
    saveEditorDraft({
      noteId: 'restored-1',
      userId: 'u1',
      isNewNote: true,
      title: '',
      preacher: '',
      sermonDate: '2026-12-28',
      seriesTitle: '',
      versesText: '',
      tags: [],
      content: '<p>Old stub</p>',
      isPublic: false,
      savedLocallyAt: Date.now() - 5000,
      hasSubmittedSave: false,
    });

    const first = render(<EditorView />);
    const titleEl = screen.getByPlaceholderText('Sermon Title *');
    fireEvent.change(titleEl, { target: { value: 'Finished Restored Draft' } });
    // Pressing Enter in Title moves into body
    fireEvent.keyDown(titleEl, { key: 'Enter' });

    const pm1 = first.container.querySelector('.ProseMirror') as HTMLElement;
    fireEvent.focus(pm1);
    act(() => {
      pasteTextIntoProseMirror(pm1, ' plus new thoughts');
    });
    await waitFor(() => expect(pm1.textContent).toContain('plus new thoughts'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(addNote.mock.calls[0][0].content).toContain('plus new thoughts');
    first.unmount();
    clearEditorDraft('u1', 'restored-1');

    // Variant B: existing Dec 27 note
    const second = render(<EditorView existingNoteId="dec27-judge" />);
    const pm2 = second.container.querySelector('.ProseMirror') as HTMLElement;
    await waitFor(() => expect(pm2.textContent).toContain('Existing Dec 27 content'));
    fireEvent.focus(pm2);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true');
    act(() => {
      pasteTextIntoProseMirror(pm2, ' Added follow-up point');
    });
    await waitFor(() => expect(pm2.textContent).toContain('Added follow-up point'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1));
    expect(updateNote.mock.calls[0][1].content).toContain('Added follow-up point');
    second.unmount();
  });
});
