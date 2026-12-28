import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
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
import { SyncIndicator } from '../components/common/SyncIndicator';
import { clearBiblePassageCache } from './bibleApi';
import {
  initFirestoreNetworkLifecycle,
  manualSyncNow,
  resetFirestoreNetworkForTests,
} from './firestoreNetwork';
import { useNotes } from './hooks';
import { getNoteSyncStatus, resetNoteSyncStatus } from './noteSyncStatus';
import {
  LEGACY_PENDING_EDITS_PREFIX,
  OFFLINE_EDITS_PREFIX,
  resetOfflineJournalMemory,
} from './offlineNoteJournal';

function AppNotesHolder() {
  useNotes();
  return null;
}

type SnapshotPayload = {
  docs: Array<{ id: string; data: () => Record<string, unknown>; metadata?: { hasPendingWrites?: boolean } }>;
  metadata?: { hasPendingWrites?: boolean; fromCache?: boolean };
  docChanges?: () => Array<{ type: string }>;
};

describe('Piece 7 Rework — Acceptance A–D (no online regression + offline persistence + status honesty + residue migration)', () => {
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

  const noteSetDocCalls = () =>
    fsMocks.setDoc.mock.calls.filter(([ref]) => typeof ref?.path === 'string' && ref.path.startsWith('notes/'));

  const baseDoc = (over: Record<string, unknown> = {}) => ({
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
    ...over,
  });

  beforeEach(() => {
    vi.resetAllMocks();
    authState.user.getIdToken.mockResolvedValue('tok-1');
    window.localStorage.clear();
    resetOfflineJournalMemory();
    clearBiblePassageCache();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    setOnline(true);
    notesSnapshotCb = null;

    fsMocks.collection.mockImplementation((_db: unknown, name: string) => ({ _col: name }));
    fsMocks.doc.mockImplementation((a: { _col?: string }, ...rest: string[]) =>
      a && '_col' in a ? { id: 'note-test5' } : { id: rest[rest.length - 1], path: rest.join('/') },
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
    resetOfflineJournalMemory();
    clearBiblePassageCache();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    delete (navigator as { onLine?: boolean }).onLine;
    if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
  });

  it('Acceptance A (Online): new note title+verse, Save, continue typing immediately with no hang/empty reset, reaches server/desktop', async () => {
    const cleanupNet = initFirestoreNetworkLifecycle();
    const appHolder = render(<AppNotesHolder />);
    const syncUi = render(<SyncIndicator />);

    await act(async () => {
      notesSnapshotCb?.({ docs: [], metadata: { hasPendingWrites: false, fromCache: false }, docChanges: () => [] });
    });

    let resolveCreate!: () => void;
    fsMocks.setDoc.mockImplementationOnce((ref: { path?: string }) =>
      ref?.path?.startsWith('notes/') ? new Promise<void>((r) => { resolveCreate = r; }) : Promise.resolve(),
    );

    const onSaved = vi.fn();
    const createView = render(<EditorView preferredBibleId="ESV" onSaved={onSaved} />);
    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), { target: { value: 'Test 5 Online' } });
    fireEvent.change(screen.getByPlaceholderText(/Verses/i), { target: { value: 'John 3:16' } });
    fireEvent.click(screen.getByTitle('Fetch Scripture'));
    await waitFor(() => expect(screen.getByText(/For God so loved the world/i)).toBeInTheDocument());

    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });

    // Online Save must NOT write to the offline localStorage journal, must queue 1 create, and stay Saved — syncing until ack
    expect(onSaved).toHaveBeenCalledWith('note-test5');
    expect(window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`)).toBeNull();
    expect(noteSetDocCalls()).toHaveLength(1);
    const createdPayload = noteSetDocCalls()[0][1];
    expect(createdPayload).toMatchObject({ title: 'Test 5 Online', verses: ['John 3:16'], scriptureContent: null, userId: 'andre-uid', heartCount: 0 });
    expect(within(syncUi.container).getByText('Saved — syncing')).toBeInTheDocument();
    createView.unmount();

    // Reopen immediately and start typing BEFORE late server snapshot arrives -> no hang, no empty reset!
    const editView = render(<EditorView existingNoteId="note-test5" preferredBibleId="ESV" onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Sermon Body'), { target: { value: '<p>Continued typing immediately</p>' } });

    // Late snapshot with empty initial content arrives while user is typing -> must NOT reset editor to empty!
    await act(async () => {
      resolveCreate?.();
      await Promise.resolve();
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-test5', baseDoc({ title: 'Test 5 Online', content: '' }), false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });
    expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>Continued typing immediately</p>');

    // Save the continued text -> reaches server cleanly and settles to Synced
    let resolveUpdate!: () => void;
    fsMocks.setDoc.mockImplementation((ref: { path?: string }) =>
      ref?.path?.startsWith('notes/') ? new Promise<void>((r) => { resolveUpdate = r; }) : Promise.resolve(),
    );
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), { target: { value: 'Test 5 Online' } });
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    expect(noteSetDocCalls()).toHaveLength(2);
    expect(noteSetDocCalls()[1][1]).toMatchObject({ content: '<p>Continued typing immediately</p>', scriptureContent: null });
    expect(window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`)).toBeNull();

    await act(async () => {
      resolveUpdate();
      await Promise.resolve();
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-test5', baseDoc({ title: 'Test 5 Online', content: '<p>Continued typing immediately</p>' }), false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'modified' }],
      });
    });
    expect(within(syncUi.container).getByText('Synced')).toBeInTheDocument();

    editView.unmount();
    syncUi.unmount();
    appHolder.unmount();
    cleanupNet();
  });

  it('Acceptance B (Offline): edit+Save offline (1 mutation), reopen offline shows latest+ESV verse, force-close/reopen preserves, Sync now delivers', async () => {
    const cleanupNet1 = initFirestoreNetworkLifecycle();
    const appHolder1 = render(<AppNotesHolder />);
    const onlineDoc = baseDoc();

    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('note-b', onlineDoc, false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });

    // Warm Piece 5 ESV memory cache online
    const warm = render(<NoteReadView noteId="note-b" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(ESV\)/i }));
    await waitFor(() => expect(screen.getByText(/For God so loved the world/i)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    warm.unmount();

    // Go offline
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));
    fsMocks.setDoc.mockReturnValue(new Promise(() => {}));

    // Edit offline + Save (same-tick change + Save tap)
    const editOffline = render(<EditorView existingNoteId="note-b" preferredBibleId="ESV" onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('Sermon Body')).toHaveValue('<p>Point 1 online</p>'));
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Sermon Body'), { target: { value: '<p>Point 1 online</p><p>Offline edit v2</p>' } });
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });

    expect(noteSetDocCalls()).toHaveLength(1);
    expect(noteSetDocCalls()[0][1]).toMatchObject({ content: '<p>Point 1 online</p><p>Offline edit v2</p>', scriptureContent: null });
    expect(fsMocks.deleteDoc).not.toHaveBeenCalled();
    const rawJournal = window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`) ?? '';
    expect(rawJournal).toContain('Offline edit v2');
    expect(rawJournal).not.toContain('For God so loved the world');
    editOffline.unmount();
    expect(noteSetDocCalls()).toHaveLength(1); // unmount after Save queues 0 extra writes

    // Reopen offline even after stale fromCache:true AND metadata-only docChanges:[] snapshots -> latest + ESV verse shown
    await act(async () => {
      notesSnapshotCb?.({ docs: [makeSnapDoc('note-b', onlineDoc, false)], metadata: { hasPendingWrites: false, fromCache: true }, docChanges: () => [{ type: 'modified' }] });
      notesSnapshotCb?.({ docs: [makeSnapDoc('note-b', onlineDoc, true)], metadata: { hasPendingWrites: true, fromCache: true }, docChanges: () => [] });
    });
    const readOffline = render(<NoteReadView noteId="note-b" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByText('Offline edit v2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(ESV\)/i }));
    await waitFor(() => expect(screen.getByText(/For God so loved the world/i)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1); // 0 fetch offline
    readOffline.unmount();

    // FORCE-CLOSE OFFLINE: tear down all hooks + wipe in-memory caches (keep localStorage only)
    appHolder1.unmount();
    cleanupNet1();
    resetOfflineJournalMemory();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    notesSnapshotCb = null;

    // Reopen app STILL OFFLINE with stale IndexedDB cache snapshot (v1 only)
    const cleanupNet2 = initFirestoreNetworkLifecycle();
    const appHolder2 = render(<AppNotesHolder />);
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(2));
    await act(async () => {
      notesSnapshotCb?.({ docs: [makeSnapDoc('note-b', onlineDoc, false)], metadata: { hasPendingWrites: false, fromCache: true }, docChanges: () => [{ type: 'added' }] });
    });
    const reopenAfterForceClose = render(<NoteReadView noteId="note-b" preferredBibleId="ESV" onBack={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByText('Offline edit v2')).toBeInTheDocument();
    expect(getNoteSyncStatus().hasPendingWrites).toBe(true);
    expect(noteSetDocCalls()).toHaveLength(1); // no write while offline

    // Reconnect + tap Sync now -> replays exact 1 update with latest content, delivers to server
    let resolveReplay!: () => void;
    fsMocks.setDoc.mockImplementationOnce(() => new Promise<void>((r) => { resolveReplay = r; }));
    setOnline(true);
    await manualSyncNow();
    expect(noteSetDocCalls()).toHaveLength(2);
    expect(noteSetDocCalls()[1][1]).toMatchObject({ content: '<p>Point 1 online</p><p>Offline edit v2</p>', scriptureContent: null });
    expect(noteSetDocCalls()[1][1].heartCount).toBeUndefined(); // update payload preserves server heartCount

    await act(async () => {
      resolveReplay();
      await Promise.resolve();
    });
    expect(getNoteSyncStatus().hasPendingWrites).toBe(false);
    expect(window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`)).toBeNull();

    reopenAfterForceClose.unmount();
    appHolder2.unmount();
    cleanupNet2();
  });

  it('Acceptance C (Status honesty): never green Synced while journal entry is unacknowledged; replay errors surface visibly without looping', async () => {
    // Seed an unacknowledged offline edit in v2 journal
    window.localStorage.setItem(`${OFFLINE_EDITS_PREFIX}andre-uid`, JSON.stringify([
      {
        docId: 'note-honest',
        isCreate: true,
        fields: { title: 'Unsynced Sermon', content: '<p>Needs server ack</p>', verses: ['Romans 8:1'], tags: [], preacher: '', seriesTitle: '', isPublic: false, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: Date.now() },
        note: { docId: 'note-honest', userId: 'andre-uid', title: 'Unsynced Sermon', content: '<p>Needs server ack</p>', verses: ['Romans 8:1'], tags: [], preacher: '', seriesTitle: '', isPublic: false, heartCount: 0, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: Date.now(), updatedAtMs: Date.now() },
      },
    ]));

    // Hold replay in-flight and simulate another doc transitioning hasPendingWrites true -> false (the bcfc416 sawPendingSnapDocs bug!)
    let rejectReplay!: (err: Error) => void;
    fsMocks.setDoc.mockImplementationOnce(() => new Promise<void>((_r, rej) => { rejectReplay = rej; }));

    const cleanupNet = initFirestoreNetworkLifecycle();
    const appHolder = render(<AppNotesHolder />);
    const syncUi = render(<SyncIndicator />);

    // Snapshot 1: another doc pending; Snapshot 2: server has other-doc only (note-honest MISSING!)
    await act(async () => {
      notesSnapshotCb?.({ docs: [makeSnapDoc('other-doc', baseDoc({ title: 'Other' }), true)], metadata: { hasPendingWrites: true, fromCache: false }, docChanges: () => [{ type: 'added' }] });
      notesSnapshotCb?.({ docs: [makeSnapDoc('other-doc', baseDoc({ title: 'Other' }), false)], metadata: { hasPendingWrites: false, fromCache: false }, docChanges: () => [{ type: 'modified' }] });
    });

    // Must NEVER show false green Synced while note-honest is missing from server!
    expect(screen.queryByText('Synced')).not.toBeInTheDocument();
    expect(screen.getByText('Saved — syncing')).toBeInTheDocument();
    expect(noteSetDocCalls()).toHaveLength(1); // replayed once, NO loop!

    // Additional snapshots must NOT trigger a replay loop
    await act(async () => {
      notesSnapshotCb?.({ docs: [makeSnapDoc('other-doc', baseDoc({ title: 'Other' }), false)], metadata: { hasPendingWrites: false, fromCache: false }, docChanges: () => [] });
    });
    expect(noteSetDocCalls()).toHaveLength(1);

    // Permanent rejection surfaces visible error alert (never false green Synced!)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      rejectReplay(Object.assign(new Error('Denied'), { code: 'permission-denied' }));
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Sync issue: permission denied');
    expect(screen.queryByText('Synced')).not.toBeInTheDocument();
    errSpy.mockRestore();

    syncUi.unmount();
    appHolder.unmount();
    cleanupNet();
  });

  it('Acceptance D (Legacy v1.9.22 residue): safely migrates/replays orphaned Test 5 notes, ignores blank/corrupt residue, no phantom notes or false green', async () => {
    const now = Date.now();
    // Seed legacy v1.9.22 key with: 2 orphaned Test 5 notes + 1 already-on-server note + 1 blank/corrupt entry
    window.localStorage.setItem(`${LEGACY_PENDING_EDITS_PREFIX}andre-uid`, JSON.stringify([
      {
        docId: 'legacy-test5-a',
        isCreate: true,
        fields: { title: 'Test 5 A', content: '<p>Orphan A</p>', verses: ['John 3:16'], tags: ['john'], preacher: '', seriesTitle: '', isPublic: false, imageUrls: [], bibleVersion: 'ESV', scriptureContent: '<p>LEAKED</p>', sermonDateMs: now },
        note: { docId: 'legacy-test5-a', userId: 'andre-uid', title: 'Test 5 A', content: '<p>Orphan A</p>', verses: ['John 3:16'], tags: ['john'], preacher: '', seriesTitle: '', isPublic: false, heartCount: 0, imageUrls: [], bibleVersion: 'ESV', scriptureContent: '<p>LEAKED</p>', sermonDateMs: now, updatedAtMs: now },
      },
      {
        docId: 'legacy-test5-b',
        isCreate: false, // even if legacy had isCreate:false, missing on server -> replays as valid create!
        fields: { title: 'Test 5 B', content: '<p>Orphan B</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now },
        note: { docId: 'legacy-test5-b', userId: 'andre-uid', title: 'Test 5 B', content: '<p>Orphan B</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, heartCount: 0, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now, updatedAtMs: now },
      },
      {
        docId: 'already-on-server',
        isCreate: true,
        fields: { title: 'Already Synced', content: '<p>On desktop</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now },
        note: { docId: 'already-on-server', userId: 'andre-uid', title: 'Already Synced', content: '<p>On desktop</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, heartCount: 0, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now, updatedAtMs: now },
      },
      { docId: 'corrupt-blank', isCreate: true, fields: {}, note: { docId: 'corrupt-blank', title: '   ', content: '' } },
    ]));

    const resolvers: Array<() => void> = [];
    fsMocks.setDoc.mockImplementation(() => new Promise<void>((r) => { resolvers.push(r); }));

    const cleanupNet = initFirestoreNetworkLifecycle();
    const appHolder = render(<AppNotesHolder />);
    const syncUi = render(<SyncIndicator />);

    // Legacy key was migrated and removed; corrupt blank entry dropped; ESV scrubbed in v2 key
    expect(window.localStorage.getItem(`${LEGACY_PENDING_EDITS_PREFIX}andre-uid`)).toBeNull();
    const v2Raw = window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`) ?? '';
    expect(v2Raw).not.toContain('corrupt-blank');
    expect(v2Raw).not.toContain('LEAKED');
    expect(screen.getByText('Saved — syncing')).toBeInTheDocument();

    // First authoritative server snapshot has 'already-on-server' matching, but NOT the two Test 5 orphans
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('already-on-server', baseDoc({ title: 'Already Synced', content: '<p>On desktop</p>', preacher: '', verses: [], tags: [] }), false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });

    // Only the 2 orphaned Test 5 notes replay (already-on-server cleared with 0 writes; corrupt dropped)
    expect(noteSetDocCalls()).toHaveLength(2);
    expect(noteSetDocCalls().map(([r]) => r.id)).toEqual(['legacy-test5-a', 'legacy-test5-b']);
    expect(noteSetDocCalls()[0][1]).toMatchObject({ title: 'Test 5 A', userId: 'andre-uid', heartCount: 0, scriptureContent: null });
    expect(noteSetDocCalls()[1][1]).toMatchObject({ title: 'Test 5 B', userId: 'andre-uid', heartCount: 0, scriptureContent: null });
    expect(screen.queryByText('Synced')).not.toBeInTheDocument();

    // Server acks both -> v2 journal clears -> honest green Synced!
    await act(async () => {
      resolvers.forEach((r) => r());
      await Promise.resolve();
    });
    expect(window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`)).toBeNull();
    expect(within(syncUi.container).getByText('Synced')).toBeInTheDocument();

    syncUi.unmount();
    appHolder.unmount();
    cleanupNet();
  });

  it('Acceptance E (Delete & cleanup): A/B notes always carry owner userId and delete without hanging offline/online; phantom journal entries remove locally with 0 deleteDoc/permission errors', async () => {
    const now = Date.now();
    // 1. Phantom legacy residue entry (exists ONLY in local journal, NOT on Firestore server)
    window.localStorage.setItem(`${LEGACY_PENDING_EDITS_PREFIX}andre-uid`, JSON.stringify([
      {
        docId: 'phantom-test5',
        isCreate: true,
        fields: { title: 'Test 5 Phantom', content: '<p>Never on server</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now },
        note: { docId: 'phantom-test5', userId: 'andre-uid', title: 'Test 5 Phantom', content: '<p>Never on server</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, heartCount: 0, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now, updatedAtMs: now },
      },
    ]));

    // Start offline so phantom does NOT replay before user deletes it, then go online with server snapshot lacking phantom-test5
    setOnline(false);
    const cleanupNet = initFirestoreNetworkLifecycle();
    const holder = renderHook(() => useNotes());
    const syncUi = render(<SyncIndicator />);

    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('real-test4', baseDoc({ title: 'Test 4 Real', userId: 'andre-uid' }), false)],
        metadata: { hasPendingWrites: false, fromCache: true },
        docChanges: () => [{ type: 'added' }],
      });
    });
    expect(holder.result.current.notes.map((n) => n.docId)).toContain('phantom-test5');

    // Reconnect online with server snapshot containing only real-test4 (phantom-test5 NOT on server), holding replay
    setOnline(true);
    await act(async () => {
      notesSnapshotCb?.({
        docs: [makeSnapDoc('real-test4', baseDoc({ title: 'Test 4 Real', userId: 'andre-uid' }), false)],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [],
      });
    });
    // First test deleting a real note OFFLINE (deleteDoc never resolves while offline -> must NOT hang!)
    setOnline(false);
    fsMocks.deleteDoc.mockReturnValueOnce(new Promise(() => {}));
    const onDeleted = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const editReal = render(<EditorView existingNoteId="real-test4" preferredBibleId="ESV" onSaved={onDeleted} />);
    await waitFor(() => expect(screen.getByPlaceholderText('Sermon Title *')).toHaveValue('Test 4 Real'));
    fireEvent.click(screen.getByLabelText('Note options'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete note/i }));
    });
    // Must resolve immediately (NOT hang offline!) and call onSaved() + remove from list
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(fsMocks.deleteDoc).toHaveBeenCalledTimes(1);
    expect(holder.result.current.notes.map((n) => n.docId)).not.toContain('real-test4');
    editReal.unmount();

    // Now simulate online server snapshot where phantom-test5 is NOT on server and NOT queued in session -> delete locally with 0 deleteDoc / 0 permission error!
    holder.unmount();
    cleanupNet();
    resetOfflineJournalMemory();
    resetFirestoreNetworkForTests();
    resetNoteSyncStatus();
    setOnline(true);
    window.localStorage.setItem(`${OFFLINE_EDITS_PREFIX}andre-uid`, JSON.stringify([
      {
        docId: 'phantom-test5',
        isCreate: true,
        fields: { title: 'Test 5 Phantom', content: '<p>Never on server</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now },
        note: { docId: 'phantom-test5', userId: 'andre-uid', title: 'Test 5 Phantom', content: '<p>Never on server</p>', verses: [], tags: [], preacher: '', seriesTitle: '', isPublic: false, heartCount: 0, imageUrls: [], bibleVersion: 'ESV', scriptureContent: null, sermonDateMs: now, updatedAtMs: now },
      },
    ]));
    // Simulate replay failing with offline-like error (so phantom stays unqueued while lastServerDocIds is known)
    fsMocks.setDoc.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const holder2 = renderHook(() => useNotes());
    await act(async () => {
      notesSnapshotCb?.({
        docs: [],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [],
      });
      await Promise.resolve();
    });
    fsMocks.deleteDoc.mockClear();
    await act(async () => {
      await holder2.result.current.removeNote('phantom-test5');
    });
    // Removed locally with 0 deleteDoc calls and 0 permission-denied error!
    expect(fsMocks.deleteDoc).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(`${OFFLINE_EDITS_PREFIX}andre-uid`)).toBeNull();
    expect(holder2.result.current.notes.map((n) => n.docId)).not.toContain('phantom-test5');
    expect(getNoteSyncStatus().syncError).toBeNull();

    // Verify note created via offline replay payload ALWAYS carries owner userId + heartCount:0 + zero undefined fields
    const editOfflineCreate = render(<EditorView preferredBibleId="ESV" onSaved={vi.fn()} />);
    setOnline(false);
    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), { target: { value: 'Offline Created Deletable' } });
    fireEvent.change(screen.getByLabelText('Sermon Body'), { target: { value: '<p>Owner deletable</p>' } });
    fsMocks.setDoc.mockResolvedValueOnce(undefined);
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });
    const createdCall = noteSetDocCalls()[noteSetDocCalls().length - 1][1];
    expect(createdCall.userId).toBe('andre-uid');
    expect(createdCall.heartCount).toBe(0);
    expect(Object.values(createdCall).some((v) => v === undefined)).toBe(false);
    // And deleting it online calls deleteDoc cleanly without error
    setOnline(true);
    fsMocks.deleteDoc.mockResolvedValueOnce(undefined);
    await act(async () => {
      await holder2.result.current.removeNote('note-test5');
    });
    expect(fsMocks.deleteDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'notes/note-test5' }));
    expect(getNoteSyncStatus().syncError).toBeNull();

    editOfflineCreate.unmount();
    holder2.unmount();
    syncUi.unmount();
    confirmSpy.mockRestore();
    errSpy.mockRestore();
  });
});
