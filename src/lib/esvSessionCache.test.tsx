import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from './types';

const mockAuthState = vi.hoisted(() => ({
  currentUser: {
    uid: 'u-esv',
    getIdToken: vi.fn().mockResolvedValue('tok-esv'),
  } as null | { uid: string; getIdToken: ReturnType<typeof vi.fn> },
}));
const useNotesMock = vi.hoisted(() => vi.fn());

vi.mock('./firebase', () => ({
  auth: mockAuthState,
  db: {},
}));
vi.mock('../components/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuthState.currentUser, loading: false }),
}));
vi.mock('./hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./hooks')>();
  return {
    ...actual,
    useNotes: useNotesMock,
    useUserProfile: () => ({
      profile: null,
      loading: false,
      displayName: 'Andre',
      advancedViews: false,
      defaultReflectionPublic: false,
      updateUserProfile: vi.fn(),
    }),
    fetchUserProfile: vi.fn().mockResolvedValue(null),
  };
});

import { clearBiblePassageCache } from './bibleApi';
import { NoteReadView } from '../components/library/NoteReadView';
import { EditorView } from '../components/editor/EditorView';

const esvNote: Note = {
  docId: 'esv-remount-1',
  userId: 'u-esv',
  title: 'Sunday Sermon',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 11, 28, 12, 0, 0),
  verses: ['John 3:16'],
  tags: ['john'],
  content: '<p>Sermon notes body</p>',
  scriptureContent: null,
  bibleVersion: 'ESV',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  updatedAt: new Date(2026, 11, 28, 12, 0, 0),
};

describe('Piece 5: session-wide in-memory ESV cache across unmount/remount & offline reopen', () => {
  const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearBiblePassageCache();
    window.localStorage.clear();
    mockAuthState.currentUser = {
      uid: 'u-esv',
      getIdToken: vi.fn().mockResolvedValue('tok-esv'),
    };
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    useNotesMock.mockReturnValue({
      notes: [esvNote],
      loading: false,
      addNote: vi.fn().mockResolvedValue({ id: 'esv-remount-1' }),
      updateNote: vi.fn().mockResolvedValue(undefined),
      removeNote: vi.fn().mockResolvedValue(undefined),
      generateNoteId: vi.fn().mockReturnValue('esv-remount-1'),
    });
  });

  afterEach(() => {
    clearBiblePassageCache();
    vi.unstubAllGlobals();
    delete (navigator as { onLine?: boolean }).onLine;
    if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
  });

  it('survives EditorView unmount/remount and NoteReadView reopen offline with zero fetch calls and never writes ESV to storage', async () => {
    const user = userEvent.setup();
    const lsSpy = vi.spyOn(Storage.prototype, 'setItem');
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        ref: 'John 3:16',
        version: 'ESV',
        html: '<p>For God so loved the world, that he gave his only Son.</p>',
        copyright: 'ESV Copyright',
        copyrightUrl: 'https://www.esv.org',
      }),
    } as Response);

    // 1. Open note online in EditorView -> fetches ESV once, then unmount (simulating Save/close)
    const first = render(<EditorView existingNoteId="esv-remount-1" preferredBibleId="ESV" />);
    expect(await screen.findByText(/For God so loved the world/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.unmount();

    // 2. Switch offline -> reopen in NoteReadView and expand Scripture -> serves cache with ZERO fetch!
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const readView = render(
      <NoteReadView
        noteId="esv-remount-1"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Scripture Reference \(ESV\)/i }));
    expect(await screen.findByText(/For God so loved the world/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    readView.unmount();

    // 3. Reopen EditorView offline -> serves cache with ZERO fetch!
    const remount = render(<EditorView existingNoteId="esv-remount-1" preferredBibleId="ESV" />);
    expect(await screen.findByText(/For God so loved the world/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    remount.unmount();

    // Verify ESV html was NEVER written to localStorage/sessionStorage
    for (const call of lsSpy.mock.calls) {
      expect(String(call[1])).not.toContain('For God so loved the world');
    }
  });
});
