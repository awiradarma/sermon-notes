import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

const fsMocks = vi.hoisted(() => ({
  collection: vi.fn(),
  doc: vi.fn(),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(),
  Timestamp: { fromDate: vi.fn() },
  increment: vi.fn(),
  disableNetwork: vi.fn().mockResolvedValue(undefined),
  enableNetwork: vi.fn().mockResolvedValue(undefined),
  waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
}));

const authState = vi.hoisted(() => ({
  user: {
    uid: 'andre-uid',
    email: 'andre@church.org',
    displayName: 'Andre',
    getIdToken: vi.fn().mockResolvedValue('tok-1'),
  },
}));

vi.mock('firebase/firestore', () => fsMocks);
vi.mock('./firebase', () => ({ db: { __db: true }, auth: { currentUser: authState.user } }));
vi.mock('../components/auth/AuthProvider', () => ({
  useAuth: () => ({ user: authState.user, loading: false }),
}));
vi.mock('../components/editor/TipTapEditor', () => ({
  TipTapEditor: React.forwardRef(function MockTipTap(
    { content, onChange }: { content: string; onChange: (html: string) => void },
    ref: React.Ref<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({
      captureState: () => null,
      restoreState: () => {},
      focus: () => {},
      blur: () => {},
    }));
    return (
      <textarea
        aria-label="Sermon Body"
        value={content}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }),
}));

import { EditorView } from '../components/editor/EditorView';
import { NoteReadView } from '../components/library/NoteReadView';
import { clearBiblePassageCache } from './bibleApi';
import {
  initFirestoreNetworkLifecycle,
  manualSyncNow,
  resetFirestoreNetworkForTests,
} from './firestoreNetwork';
import { useNotes } from './hooks';
import { getNoteSyncStatus, resetNoteSyncStatus } from './noteSyncStatus';
import { PENDING_NOTE_EDITS_PREFIX, resetPendingNoteEditsMemory } from './pendingNoteEdits';

function AppNotesHolder() {
  useNotes();
  return null;
}

type SnapshotPayload = {
  docs: Array<{ id: string; data: () => Record<string, unknown>; metadata?: { hasPendingWrites?: boolean } }>;
  metadata?: { hasPendingWrites?: boolean; fromCache?: boolean };
  docChanges?: () => Array<{ type: string }>;
};

describe('Piece 7 — offline edit persistence (Andre Dec 28 v1.9.21 sequence)', () => {
  const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  const origFetch = globalThis.fetch;
  let notesSnapshotCb: ((snap: SnapshotPayload) => void) | null = null;
  let fetchMock: ReturnType<typeof vi.fn>;

  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  };

  const makeSnapDoc = (id: string, data: Record<string, unknown>, hasPendingWrites = false) => ({
    id,
    data: () => data,
    metadata: { hasPendingWrites },
  });

  beforeEach(() => {
    vi.resetAllMocks();
    authState.user.getIdToken.mockResolvedValue('tok-1');
    window.localStorage.clear();
    resetPendingNoteEditsMemory();
    clearBiblePassageCache();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    setOnline(true);
    notesSnapshotCb = null;

    fsMocks.collection.mockImplementation((_db: unknown, name: string) => ({ _col: name }));
    fsMocks.doc.mockImplementation((a: { _col?: string }, ...rest: string[]) =>
      a && '_col' in a ? { id: 'note-andre' } : { id: rest[rest.length - 1], path: rest.join('/') },
    );
    fsMocks.query.mockImplementation((...args: unknown[]) => ({ query: args }));
    fsMocks.where.mockImplementation((...args: unknown[]) => ({ where: args }));
    fsMocks.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
    fsMocks.limit.mockImplementation((...args: unknown[]) => ({ limit: args }));
    fsMocks.serverTimestamp.mockReturnValue('SERVER_TS');
    fsMocks.Timestamp.fromDate.mockImplementation((d: Date) => ({ toDate: () => d }));
    fsMocks.getDoc.mockResolvedValue({ exists: () => false });
    fsMocks.setDoc.mockResolvedValue(undefined);
    fsMocks.deleteDoc.mockResolvedValue(undefined);
    fsMocks.disableNetwork.mockResolvedValue(undefined);
    fsMocks.enableNetwork.mockResolvedValue(undefined);
    fsMocks.waitForPendingWrites.mockResolvedValue(undefined);

    fsMocks.onSnapshot.mockImplementation((target: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
      if (target && typeof target === 'object' && 'query' in target) {
        notesSnapshotCb = cb as (snap: SnapshotPayload) => void;
      } else if (typeof cb === 'function') {
        cb({ exists: () => false, data: () => ({}) });
      }
      return vi.fn();
    });

    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        html: '<p>For God so loved the world, that he gave his only Son.</p>',
        reference: 'John 3:16',
        version: 'ESV',
        copyright: 'Scripture quotations are from the ESV® Bible.',
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    window.localStorage.clear();
    resetPendingNoteEditsMemory();
    clearBiblePassageCache();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    delete (navigator as { onLine?: boolean }).onLine;
    if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
  });

  it('exact Andre sequence: create+verse+Save online -> offline edit+Save (1 mutation) -> reopen offline shows latest+verse -> Sync now delivers to server', async () => {
    const cleanupNet = initFirestoreNetworkLifecycle();
    const appHolder = render(<AppNotesHolder />);

    // 1. ONLINE: Create new note, add verse (ESV), load verse, add initial content, tap Save
    const onSaved = vi.fn();
    const createView = render(<EditorView preferredBibleId="ESV" onSaved={onSaved} />);
    await act(async () => {
      notesSnapshotCb?.({ docs: [], metadata: { hasPendingWrites: false, fromCache: false }, docChanges: () => [] });
    });

    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), { target: { value: 'Sunday Grace' } });
    fireEvent.change(screen.getByPlaceholderText(/Verses/i), { target: { value: 'John 3:16' } });
    fireEvent.click(screen.getByTitle('Fetch Scripture'));
    await waitFor(() => expect(screen.getByText(/For God so loved the world/i)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const noteSetDocCalls = () =>
      fsMocks.setDoc.mock.calls.filter(([ref]) => typeof ref?.path === 'string' && ref.path.startsWith('notes/'));
    const profileWriteCount = () =>
      fsMocks.setDoc.mock.calls.filter(([ref]) => typeof ref?.path === 'string' && ref.path.startsWith('userProfiles/')).length;

    fireEvent.change(screen.getByLabelText('Sermon Body'), { target: { value: '<p>Point 1 online</p>' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    expect(onSaved).toHaveBeenCalledWith('note-andre');
    expect(noteSetDocCalls()).toHaveLength(1);
    const onlineSavedDoc = noteSetDocCalls()[0][1];
    expect(onlineSavedDoc.scriptureContent).toBeNull();
    expect(onlineSavedDoc.verses).toEqual(['John 3:16']);

    // Server acks the online note
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-andre', { ...onlineSavedDoc, updatedAt: { toDate: () => new Date() } }, false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });
    createView.unmount();

    // 2. GO OFFLINE (manual-reconnect default ON -> disableNetwork called once)
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));

    // Pending setDoc for offline write (will resolve only when Sync now delivers to server)
    let resolveOfflineWrite!: () => void;
    fsMocks.setDoc.mockImplementationOnce(() => new Promise<void>((res) => { resolveOfflineWrite = res; }));
    const profileWritesBeforeOffline = profileWriteCount();

    // 3. REOPEN NOTE OFFLINE -> ADD MORE CONTENT -> SAVE
    const editOffline = render(<EditorView existingNoteId="note-andre" preferredBibleId="ESV" onSaved={onSaved} />);
    await waitFor(() => expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>Point 1 online</p>'));

    fireEvent.change(screen.getByLabelText('Sermon Body'), {
      target: { value: '<p>Point 1 online</p><p>Point 2 added offline</p>' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });

    // Offline manual Save queues EXACTLY ONE note mutation (0 profile writes) with latest content and ESV scriptureContent: null
    expect(noteSetDocCalls()).toHaveLength(2);
    expect(profileWriteCount()).toBe(profileWritesBeforeOffline);
    const offlinePayload = noteSetDocCalls()[1][1];
    expect(offlinePayload.content).toBe('<p>Point 1 online</p><p>Point 2 added offline</p>');
    expect(offlinePayload.scriptureContent).toBeNull();
    expect(fsMocks.deleteDoc).not.toHaveBeenCalled();

    // Verify localStorage has ZERO ESV passage text
    const persistedRaw = window.localStorage.getItem(`${PENDING_NOTE_EDITS_PREFIX}andre-uid`) ?? '';
    expect(persistedRaw).toContain('Point 2 added offline');
    expect(persistedRaw).not.toContain('For God so loved the world');

    editOffline.unmount();
    // Unmount after Save must NOT queue a second offline write
    expect(noteSetDocCalls()).toHaveLength(2);

    // 4. REOPEN NOTE OFFLINE — even if Firestore emits a STALE cache snapshot (fromCache:true, old v1)!
    const readView = render(
      <NoteReadView noteId="note-andre" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />,
    );
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-andre', { ...onlineSavedDoc, updatedAt: { toDate: () => new Date() } }, false)],
        metadata: { hasPendingWrites: false, fromCache: true },
        docChanges: () => [{ type: 'modified' }],
      });
    });

    // Latest offline edit is STILL shown, AND verses still shown via Piece 5 ESV memory cache (0 fetch)
    expect(screen.getByText('Point 2 added offline')).toBeInTheDocument();
    expect(getNoteSyncStatus().hasPendingWrites).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(ESV\)/i }));
    await waitFor(() => expect(screen.getByText(/For God so loved the world/i)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    readView.unmount();

    // Also reopen in EditorView offline -> hydrates latest content (NOT stale online v1)
    const reopenEditor = render(<EditorView existingNoteId="note-andre" preferredBibleId="ESV" />);
    await waitFor(() =>
      expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>Point 1 online</p><p>Point 2 added offline</p>'),
    );

    // 5. RECONNECT + SYNC NOW -> delivers latest to server with NO duplicate mutations
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1); // only cold-start init so far

    await manualSyncNow();
    expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(2);
    expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(2);
    expect(noteSetDocCalls()).toHaveLength(2); // no duplicate write

    // Server acknowledges the single queued offline write
    await act(async () => {
      resolveOfflineWrite();
      await Promise.resolve();
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-andre', { ...onlineSavedDoc, content: '<p>Point 1 online</p><p>Point 2 added offline</p>', updatedAt: { toDate: () => new Date() } }, false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'modified' }],
      });
    });

    expect(getNoteSyncStatus().hasPendingWrites).toBe(false);
    expect(window.localStorage.getItem(`${PENDING_NOTE_EDITS_PREFIX}andre-uid`)).toBeNull();
    expect(fsMocks.deleteDoc).not.toHaveBeenCalled();

    reopenEditor.unmount();
    appHolder.unmount();
    cleanupNet();
  });

  it('force-close offline -> reopen offline preserves latest content -> Sync now replays once to server', async () => {
    const cleanupNet1 = initFirestoreNetworkLifecycle();
    const baseServerDoc = {
      userId: 'andre-uid',
      title: 'Sunday Grace',
      preacher: 'Pastor Bob',
      sermonDate: { toDate: () => new Date(2026, 11, 28, 12, 0, 0) },
      verses: ['John 3:16'],
      tags: ['john'],
      seriesTitle: '',
      content: '<p>Point 1 online</p>',
      scriptureContent: null,
      bibleVersion: 'ESV',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: { toDate: () => new Date(2026, 11, 28, 12, 0, 0) },
    };

    // Go offline and save an edit whose setDoc never resolves before force-close
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));
    fsMocks.setDoc.mockReturnValueOnce(new Promise(() => {}));

    const editView = render(<EditorView existingNoteId="note-fc" preferredBibleId="ESV" onSaved={vi.fn()} />);
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-fc', baseServerDoc, false)],
        metadata: { hasPendingWrites: false, fromCache: true },
        docChanges: () => [{ type: 'added' }],
      });
    });
    await waitFor(() => expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>Point 1 online</p>'));
    fireEvent.change(screen.getByLabelText('Sermon Body'), {
      target: { value: '<p>Point 1 online</p><p>Survived force close</p>' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    expect(fsMocks.setDoc).toHaveBeenCalledTimes(1);

    // SIMULATE FORCE-CLOSE OFFLINE: unmount all hooks, wipe all in-memory caches (keep localStorage)
    editView.unmount();
    cleanupNet1();
    resetPendingNoteEditsMemory();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    notesSnapshotCb = null;

    // REOPEN APP STILL OFFLINE (IndexedDB cache only has stale v1 because IDB write was dropped)
    const cleanupNet2 = initFirestoreNetworkLifecycle();
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(2));

    const reopenRead = render(
      <NoteReadView noteId="note-fc" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />,
    );
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-fc', baseServerDoc, false)],
        metadata: { hasPendingWrites: false, fromCache: true },
        docChanges: () => [{ type: 'added' }],
      });
    });

    // Latest content survives force-close offline!
    expect(screen.getByText('Survived force close')).toBeInTheDocument();
    expect(getNoteSyncStatus().hasPendingWrites).toBe(true);
    expect(fsMocks.setDoc).toHaveBeenCalledTimes(1); // zero writes while still offline

    // Reconnect and tap Sync now -> replays EXACTLY ONE setDoc with latest content to server
    let resolveReplay!: () => void;
    fsMocks.setDoc.mockImplementationOnce(() => new Promise<void>((res) => { resolveReplay = res; }));
    setOnline(true);
    await manualSyncNow();

    expect(fsMocks.setDoc).toHaveBeenCalledTimes(2);
    expect(fsMocks.setDoc.mock.calls[1][1]).toMatchObject({
      content: '<p>Point 1 online</p><p>Survived force close</p>',
      scriptureContent: null,
    });

    await act(async () => {
      resolveReplay();
      await Promise.resolve();
    });
    expect(getNoteSyncStatus().hasPendingWrites).toBe(false);
    expect(window.localStorage.getItem(`${PENDING_NOTE_EDITS_PREFIX}andre-uid`)).toBeNull();
    expect(fsMocks.deleteDoc).not.toHaveBeenCalled();

    reopenRead.unmount();
    cleanupNet2();
  });

  it('flushes dirty edits on EditorView unmount while offline instead of silently discarding them', async () => {
    const cleanupNet = initFirestoreNetworkLifecycle();
    const baseServerDoc = {
      userId: 'andre-uid',
      title: 'Back Button Note',
      preacher: '',
      sermonDate: { toDate: () => new Date(2026, 11, 28, 12, 0, 0) },
      verses: ['Romans 8:1'],
      tags: [],
      seriesTitle: '',
      content: '<p>Before back</p>',
      scriptureContent: null,
      bibleVersion: 'ESV',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: { toDate: () => new Date(2026, 11, 28, 12, 0, 0) },
    };

    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));
    fsMocks.setDoc.mockReturnValueOnce(new Promise(() => {}));

    const editView = render(<EditorView existingNoteId="note-back" preferredBibleId="ESV" />);
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-back', baseServerDoc, false)],
        metadata: { hasPendingWrites: false, fromCache: true },
        docChanges: () => [{ type: 'added' }],
      });
    });
    await waitFor(() => expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>Before back</p>'));

    // Edit offline, then unmount WITHOUT clicking Save (e.g. Back or tab switch)
    fireEvent.change(screen.getByLabelText('Sermon Body'), {
      target: { value: '<p>Before back</p><p>Saved on close offline</p>' },
    });
    editView.unmount();

    expect(fsMocks.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMocks.setDoc.mock.calls[0][1]).toMatchObject({
      content: '<p>Before back</p><p>Saved on close offline</p>',
      scriptureContent: null,
    });

    // Reopen offline -> shows flushed edit
    const reopen = render(
      <NoteReadView noteId="note-back" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />,
    );
    expect(screen.getByText('Saved on close offline')).toBeInTheDocument();
    expect(fsMocks.deleteDoc).not.toHaveBeenCalled();

    reopen.unmount();
    cleanupNet();
  });

  it('covers (a) repeat offline manual saves while pending, (b) metadata-only snapshot skip retaining latest, and (d) same-tick content update + Save tap', async () => {
    const cleanupNet = initFirestoreNetworkLifecycle();
    const appHolder = render(<AppNotesHolder />);
    const baseServerDoc = {
      userId: 'andre-uid',
      title: 'Focus Mode Sermon',
      preacher: '',
      sermonDate: { toDate: () => new Date(2026, 11, 28, 12, 0, 0) },
      verses: ['Psalm 23:1'],
      tags: ['psalms'],
      seriesTitle: '',
      content: '<p>v1 online</p>',
      scriptureContent: null,
      bibleVersion: 'ESV',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: { toDate: () => new Date(2026, 11, 28, 12, 0, 0) },
    };

    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-multi', baseServerDoc, false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });

    // Go offline
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));

    let resolveWrite1!: () => void;
    let resolveWrite2!: () => void;
    fsMocks.setDoc
      .mockImplementationOnce(() => new Promise<void>((r) => { resolveWrite1 = r; }))
      .mockImplementationOnce(() => new Promise<void>((r) => { resolveWrite2 = r; }));

    // (d) Same-tick onChange + Save click (before React commits content re-render)
    const edit1 = render(<EditorView existingNoteId="note-multi" preferredBibleId="ESV" onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>v1 online</p>'));
    const bodyEl = screen.getByLabelText('Sermon Body');
    const saveBtn = screen.getByTestId('sticky-save-btn');
    await act(async () => {
      fireEvent.change(bodyEl, { target: { value: '<p>v2 same-tick save</p>' } });
      fireEvent.click(saveBtn);
    });
    expect(fsMocks.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMocks.setDoc.mock.calls[0][1].content).toBe('<p>v2 same-tick save</p>');
    edit1.unmount();

    // (b) Metadata-only snapshot (docChanges: []) after offline save still retains latest v2 on reopen
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-multi', { ...baseServerDoc, content: '<p>v1 online</p>' }, true)],
        metadata: { hasPendingWrites: true, fromCache: true },
        docChanges: () => [],
      });
    });

    // (a) Second offline manual Save while pendingNoteWriteIds already has 'note-multi'
    const edit2 = render(<EditorView existingNoteId="note-multi" preferredBibleId="ESV" onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>v2 same-tick save</p>'));
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Sermon Body'), { target: { value: '<p>v3 second offline save</p>' } });
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    expect(fsMocks.setDoc).toHaveBeenCalledTimes(2);
    expect(fsMocks.setDoc.mock.calls[1][1].content).toBe('<p>v3 second offline save</p>');
    edit2.unmount();

    // Reopen offline -> shows v3
    const readView = render(<NoteReadView noteId="note-multi" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByText('v3 second offline save')).toBeInTheDocument();

    // Reconnect + Sync now: resolving older write #1 must NOT clear newer write #2's pending state!
    setOnline(true);
    await manualSyncNow();
    await act(async () => {
      resolveWrite1();
      await Promise.resolve();
    });
    expect(getNoteSyncStatus().hasPendingWrites).toBe(true);
    expect(window.localStorage.getItem(`${PENDING_NOTE_EDITS_PREFIX}andre-uid`)).toContain('v3 second offline save');

    // Resolving latest write #2 clears pending state & localStorage cleanly
    await act(async () => {
      resolveWrite2();
      await Promise.resolve();
    });
    expect(getNoteSyncStatus().hasPendingWrites).toBe(false);
    expect(window.localStorage.getItem(`${PENDING_NOTE_EDITS_PREFIX}andre-uid`)).toBeNull();

    readView.unmount();
    appHolder.unmount();
    cleanupNet();
  });
});
