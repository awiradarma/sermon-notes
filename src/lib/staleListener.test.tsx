import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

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
  arrayUnion: vi.fn(),
  arrayRemove: vi.fn(),
  disableNetwork: vi.fn().mockResolvedValue(undefined),
  enableNetwork: vi.fn().mockResolvedValue(undefined),
  waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
}));

const authState = vi.hoisted(() => ({
  user: { uid: 'andre-uid', email: 'andre@church.org', displayName: 'Andre' },
}));

vi.mock('firebase/firestore', () => fsMocks);
vi.mock('./firebase', () => ({ db: { __db: true } }));
vi.mock('../components/auth/AuthProvider', () => ({
  useAuth: () => ({ user: authState.user, loading: false }),
}));

import { useNotes, useUserProfile } from './hooks';
import { resetNoteSyncStatus, useNoteSyncStatus } from './noteSyncStatus';
import {
  initFirestoreNetworkLifecycle,
  manualSyncNow,
  resetFirestoreNetworkForTests,
} from './firestoreNetwork';

type NotesSnap = {
  docs: Array<{ id: string; data: () => Record<string, unknown>; metadata?: { hasPendingWrites?: boolean } }>;
  metadata?: { hasPendingWrites?: boolean; fromCache?: boolean };
  docChanges?: () => Array<{ type: string }>;
};

type ProfileSnap = {
  exists: () => boolean;
  data: () => Record<string, unknown>;
};

const noteDoc = (id: string, title: string, content = '<p>body</p>') => ({
  id,
  data: () => ({
    userId: 'andre-uid',
    title,
    preacher: '',
    verses: [],
    tags: [],
    content,
    isPublic: false,
    heartCount: 0,
    imageUrls: [],
    sermonDate: { toDate: () => new Date(2026, 11, 29, 12, 0, 0) },
    updatedAt: { toDate: () => new Date(2026, 11, 29, 12, 0, 0) },
  }),
  metadata: { hasPendingWrites: false },
});

describe('Stale in-session listener regression suite (v1.9.26)', () => {
  const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  const origVisibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');

  let notesListeners: Array<{ onNext: (s: NotesSnap) => void; onError?: (e: Error) => void; unsub: ReturnType<typeof vi.fn> }> = [];
  let profileListeners: Array<{ onNext: (s: ProfileSnap) => void; onError?: (e: Error) => void; unsub: ReturnType<typeof vi.fn> }> = [];

  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  };
  const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  };

  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.clear();
    resetNoteSyncStatus();
    resetFirestoreNetworkForTests();
    setOnline(true);
    setVisibility('visible');
    notesListeners = [];
    profileListeners = [];

    fsMocks.collection.mockImplementation((_db: unknown, name: string) => ({ _col: name }));
    fsMocks.doc.mockImplementation((a: { _col?: string }, ...rest: string[]) =>
      a && '_col' in a ? { id: 'gen-note-1' } : { id: rest[rest.length - 1], path: rest.join('/') },
    );
    fsMocks.query.mockImplementation((...args: unknown[]) => ({ query: args }));
    fsMocks.where.mockImplementation((...args: unknown[]) => ({ where: args }));
    fsMocks.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
    fsMocks.limit.mockImplementation((...args: unknown[]) => ({ limit: args }));
    fsMocks.serverTimestamp.mockReturnValue('SERVER_TS');
    fsMocks.Timestamp.fromDate.mockImplementation((d: Date) => ({ toDate: () => d }));
    fsMocks.getDoc.mockResolvedValue({ exists: () => false });
    fsMocks.setDoc.mockResolvedValue(undefined);
    fsMocks.disableNetwork.mockResolvedValue(undefined);
    fsMocks.enableNetwork.mockResolvedValue(undefined);
    fsMocks.waitForPendingWrites.mockResolvedValue(undefined);

    fsMocks.onSnapshot.mockImplementation((target: unknown, optsOrCb: unknown, maybeCb?: unknown, maybeErr?: unknown) => {
      const unsub = vi.fn();
      if (target && typeof target === 'object' && 'query' in target) {
        const onNext = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (s: NotesSnap) => void;
        const onError = (typeof optsOrCb === 'function' ? maybeCb : maybeErr) as ((e: Error) => void) | undefined;
        notesListeners.push({ onNext, onError, unsub });
      } else {
        const onNext = optsOrCb as (s: ProfileSnap) => void;
        const onError = maybeCb as ((e: Error) => void) | undefined;
        profileListeners.push({ onNext, onError, unsub });
      }
      return unsub;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    resetNoteSyncStatus();
    resetFirestoreNetworkForTests();
    delete (navigator as { onLine?: boolean }).onLine;
    if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
    delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    if (origVisibility) Object.defineProperty(Document.prototype, 'visibilityState', origVisibility);
  });

  it('Sequence 1: new note in-session list update & sync spinner clears even when snapshot has empty docChanges or listener went stale', async () => {
    const { result, unmount } = renderHook(() => ({ notes: useNotes(), sync: useNoteSyncStatus() }));
    expect(notesListeners).toHaveLength(1);

    // Initial snapshot with 1 existing note
    act(() => {
      notesListeners[0].onNext({
        docs: [noteDoc('old-1', 'Old Sermon')],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });
    expect(result.current.notes.notes.map((n) => n.docId)).toEqual(['old-1']);

    // 1a. Piece 3 metadata-only skip must NOT drop a snapshot whose docs list actually grew!
    act(() => {
      notesListeners[0].onNext({
        docs: [noteDoc('old-1', 'Old Sermon'), noteDoc('remote-2', 'From Desktop')],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [],
      });
    });
    expect(result.current.notes.notes.map((n) => n.docId)).toEqual(['old-1', 'remote-2']);

    // 1b. Online addNote resolves on server while old listener is dead/stale (never fires!) ->
    // spinner MUST clear (no 5+ min hang) AND stale listener MUST re-subscribe to deliver the new note!
    let resolveWrite!: () => void;
    fsMocks.setDoc.mockImplementationOnce(() => new Promise<void>((r) => { resolveWrite = r; }));

    await act(async () => {
      await result.current.notes.addNote(
        {
          title: 'Morning Note',
          preacher: '',
          sermonDate: new Date(2026, 11, 29, 12, 0, 0),
          verses: [],
          tags: [],
          content: '<p>Saved online</p>',
          scriptureContent: null,
          bibleVersion: 'ESV',
          isPublic: false,
          imageUrls: [],
        },
        'new-online-1',
      );
    });
    expect(result.current.sync.hasPendingWrites).toBe(true);

    // Server acks setDoc, but stale listener #0 never delivers a snapshot
    await act(async () => {
      resolveWrite();
      await Promise.resolve();
    });

    // Spinner must NOT stay stuck spinning once server acked!
    expect(result.current.sync.hasPendingWrites).toBe(false);
    // Stale listener detected (new-online-1 absent after server ack) -> re-subscribed cleanly!
    expect(notesListeners).toHaveLength(2);
    expect(notesListeners[0].unsub).toHaveBeenCalledTimes(1);

    // Fresh listener delivers the new note in-session
    act(() => {
      notesListeners[1].onNext({
        docs: [noteDoc('new-online-1', 'Morning Note'), noteDoc('old-1', 'Old Sermon'), noteDoc('remote-2', 'From Desktop')],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
    });
    expect(result.current.notes.notes.map((n) => n.docId)).toContain('new-online-1');

    // 1c. If onSnapshot errors (Firestore terminates listener), mounting a sibling consumer re-attaches instead of leaving a dead zombie
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
      notesListeners[1].onError?.(new Error('stream aborted'));
    });
    const sibling = renderHook(() => useNotes());
    expect(notesListeners).toHaveLength(3);
    sibling.unmount();
    errSpy.mockRestore();
    unmount();
  });

  it('Sequence 2: Advanced views toggle updates BOTH Settings and App immediately in-session even if profile listener is stale, with 1 shared profile listener', async () => {
    const appProfile = renderHook(() => useUserProfile());
    const settingsProfile = renderHook(() => useUserProfile());

    // Shared profile listener (not duplicated per component)
    expect(profileListeners).toHaveLength(1);

    // Initial profile snapshot has advancedViews: false
    act(() => {
      profileListeners[0].onNext({
        exists: () => true,
        data: () => ({
          userId: 'andre-uid',
          displayName: 'Andre',
          knownPreachers: [],
          knownTags: [],
          themePreference: 'auto',
          advancedViews: false,
        }),
      });
    });
    expect(appProfile.result.current.advancedViews).toBe(false);
    expect(settingsProfile.result.current.advancedViews).toBe(false);

    // Toggle Advanced views from SettingsView while profile onSnapshot is stale (does NOT fire!)
    await act(async () => {
      await settingsProfile.result.current.updateUserProfile({ advancedViews: true });
    });

    // BOTH SettingsView AND App must immediately reflect advancedViews = true in-session!
    expect(settingsProfile.result.current.advancedViews).toBe(true);
    expect(appProfile.result.current.advancedViews).toBe(true);

    // Toggle back OFF -> BOTH reflect false immediately
    await act(async () => {
      await settingsProfile.result.current.updateUserProfile({ advancedViews: false });
    });
    expect(settingsProfile.result.current.advancedViews).toBe(false);
    expect(appProfile.result.current.advancedViews).toBe(false);

    settingsProfile.unmount();
    appProfile.unmount();
  });

  it('Sequence 3: network pause/resume (Sync now) and long-sleep resume re-attach stale listeners without blanking UI or looping on rapid tab switches', async () => {
    const cleanupNet = initFirestoreNetworkLifecycle();
    const notesHook = renderHook(() => useNotes());
    const profileHook = renderHook(() => useUserProfile());

    expect(notesListeners).toHaveLength(1);
    expect(profileListeners).toHaveLength(1);

    // Initial online data
    act(() => {
      notesListeners[0].onNext({
        docs: [noteDoc('n1', 'Initial Note')],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
      profileListeners[0].onNext({
        exists: () => true,
        data: () => ({ userId: 'andre-uid', displayName: 'Andre', knownPreachers: [], knownTags: [], themePreference: 'auto', advancedViews: false }),
      });
    });

    // Go offline -> disableNetwork once
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(fsMocks.disableNetwork).toHaveBeenCalledTimes(1));

    // Back online + tap Sync now -> enableNetwork runs AND re-attaches fresh notes + profile listeners without blanking current notes!
    setOnline(true);
    await act(async () => {
      await manualSyncNow();
    });

    expect(notesListeners).toHaveLength(2);
    expect(profileListeners).toHaveLength(2);
    expect(notesListeners[0].unsub).toHaveBeenCalledTimes(1);
    expect(profileListeners[0].unsub).toHaveBeenCalledTimes(1);
    // Existing notes remain visible (no loading flash) until new snapshot arrives
    expect(notesHook.result.current.loading).toBe(false);
    expect(notesHook.result.current.notes.map((n) => n.docId)).toEqual(['n1']);

    // Fresh listeners deliver remote changes created on the other device during pause
    act(() => {
      notesListeners[1].onNext({
        docs: [noteDoc('n1', 'Initial Note'), noteDoc('n2', 'Created On Desktop')],
        metadata: { hasPendingWrites: false, fromCache: false },
        docChanges: () => [{ type: 'added' }],
      });
      profileListeners[1].onNext({
        exists: () => true,
        data: () => ({ userId: 'andre-uid', displayName: 'Andre', knownPreachers: [], knownTags: [], themePreference: 'auto', advancedViews: true }),
      });
    });
    expect(notesHook.result.current.notes.map((n) => n.docId)).toEqual(['n1', 'n2']);
    expect(profileHook.result.current.advancedViews).toBe(true);

    // Rapid tab hide/show (< 5 min) must NOT re-subscribe (0 extra Firestore reads!)
    const nowSpy = vi.spyOn(Date, 'now');
    let fakeNow = 1_700_000_000_000;
    nowSpy.mockImplementation(() => fakeNow);

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    fakeNow += 30_000; // only 30s hidden
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(notesListeners).toHaveLength(2);
    expect(profileListeners).toHaveLength(2);

    // Long idle/overnight hide (>= 5 min) -> visible online re-attaches fresh listeners once!
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    fakeNow += 6 * 60_000; // 6 minutes hidden
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => {
      expect(notesListeners).toHaveLength(3);
      expect(profileListeners).toHaveLength(3);
    });

    profileHook.unmount();
    notesHook.unmount();
    cleanupNet();
  });
});
