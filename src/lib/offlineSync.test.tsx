import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import React from 'react';

const fs = vi.hoisted(() => ({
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
  disableNetwork: vi.fn(),
  enableNetwork: vi.fn(),
  waitForPendingWrites: vi.fn(),
}));

const useAuthMock = vi.hoisted(() => vi.fn());

vi.mock('firebase/firestore', () => fs);
vi.mock('./firebase', () => ({ db: { __db: true } }));
vi.mock('../components/auth/AuthProvider', () => ({ useAuth: useAuthMock }));

import {
  clearEditorDraft,
  loadActiveNewDraft,
  loadEditorDraft,
  mergeNotesWithPendingWrites,
  readPendingWrites,
  saveEditorDraft,
  upsertPendingWrite,
} from './draftStorage';
import {
  initNetworkController,
  isOnline,
  resetNetworkControllerForTests,
  setFirestoreNetworkEnabled,
  triggerReconnectSync,
} from './networkStatus';
import {
  FLUSH_SYNC_TIMEOUT_MS,
  enqueueNoteWrite,
  flushPendingWrites,
  getPendingNoteIdsForUser,
  isNotePendingSync,
  manualSyncNow,
  reconcileSnapshotPendingState,
  resetWriteQueueForTests,
  setActiveSyncUser,
  useSyncStatus,
} from './writeQueue';
import { AppDataProvider } from './AppDataProvider';
import { AppDataContext } from './appDataContext';
import { useNotes, usePlanProgress, useUserProfile } from './hooks';

const originalOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

function setNavigatorOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => value,
  });
}

describe('Offline-first draft storage, write coalescing, network gating & quiet capture', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    setNavigatorOnline(true);
    resetNetworkControllerForTests();
    resetWriteQueueForTests();

    fs.collection.mockImplementation((_db: unknown, name: string) => ({ _col: name }));
    fs.doc.mockImplementation((a: { _col?: string }, ...rest: string[]) =>
      a && '_col' in a ? { id: 'auto-id' } : { id: rest[rest.length - 1], path: rest.join('/') },
    );
    fs.query.mockImplementation((...args: unknown[]) => ({ query: args }));
    fs.where.mockImplementation((...args: unknown[]) => ({ where: args }));
    fs.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
    fs.limit.mockImplementation((...args: unknown[]) => ({ limit: args }));
    fs.serverTimestamp.mockReturnValue('SERVER_TS');
    fs.Timestamp.fromDate.mockImplementation((d: Date) => ({ __ts: d }));
    fs.setDoc.mockResolvedValue(undefined);
    fs.updateDoc.mockResolvedValue(undefined);
    fs.deleteDoc.mockResolvedValue(undefined);
    fs.getDoc.mockResolvedValue({ exists: () => false });
    fs.disableNetwork.mockResolvedValue(undefined);
    fs.enableNetwork.mockResolvedValue(undefined);
    fs.waitForPendingWrites.mockResolvedValue(undefined);
    fs.onSnapshot.mockImplementation(() => vi.fn());
    useAuthMock.mockReturnValue({ user: { uid: 'u1', email: 'andre@church.org' }, loading: false });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine);
    }
    resetNetworkControllerForTests();
    resetWriteQueueForTests();
    vi.restoreAllMocks();
  });

  describe('Local-first draft persistence and restore', () => {
    it('persists and restores all editor fields independently of Firestore and strips ESV from queued payloads', () => {
      saveEditorDraft({
        noteId: 'draft-1',
        userId: 'u1',
        isNewNote: true,
        composerKind: 'sermon',
        title: 'Living Hope',
        preacher: 'Pastor Sam',
        sermonDate: '2026-12-27',
        seriesTitle: '1 Peter',
        versesText: '1 Peter 1:3-9',
        tags: ['1peter', 'hope'],
        content: '<p>Born again to a living hope</p>',
        isPublic: false,
        planId: 'two-year-volume-1',
        planDay: 42,
        bibleVersion: 'ESV',
        savedLocallyAt: 1_700_000_000_000,
      });

      const active = loadActiveNewDraft('u1');
      expect(active).toMatchObject({
        noteId: 'draft-1',
        title: 'Living Hope',
        preacher: 'Pastor Sam',
        sermonDate: '2026-12-27',
        seriesTitle: '1 Peter',
        versesText: '1 Peter 1:3-9',
        tags: ['1peter', 'hope'],
        content: '<p>Born again to a living hope</p>',
        isPublic: false,
        planId: 'two-year-volume-1',
        planDay: 42,
      });

      // Defense-in-depth: queued ESV write never persists ESV scriptureContent
      setNavigatorOnline(false);
      enqueueNoteWrite('u1', 'draft-1', 'add', {
        title: 'Living Hope',
        preacher: 'Pastor Sam',
        sermonDate: new Date('2026-12-27T12:00:00Z'),
        verses: ['1 Peter 1:3-9'],
        tags: ['1peter'],
        content: '<p>Born again to a living hope</p>',
        scriptureContent: '<p>SHOULD BE STRIPPED</p>',
        bibleVersion: 'ESV',
        isPublic: false,
        imageUrls: [],
      });

      const queued = readPendingWrites('u1')['draft-1'];
      expect(queued.payload.scriptureContent).toBeNull();
      expect(JSON.stringify(localStorage)).not.toContain('SHOULD BE STRIPPED');
    });

    it('merges locally queued offline notes so cold-start reopen keeps them visible until synced', () => {
      setNavigatorOnline(false);
      enqueueNoteWrite('u1', 'offline-note-1', 'add', {
        title: 'Sunday Sermon in Airplane Mode',
        preacher: 'Pastor Bob',
        sermonDate: new Date('2026-12-27T12:00:00Z'),
        verses: ['Psalm 23'],
        tags: ['psalms'],
        content: '<p>Typed during church offline</p>',
        isPublic: false,
        imageUrls: [],
      });

      // Simulate cold-start reopen with empty Firestore cache snapshot
      const merged = mergeNotesWithPendingWrites('u1', []);
      expect(merged).toHaveLength(1);
      expect(merged[0]).toMatchObject({
        docId: 'offline-note-1',
        title: 'Sunday Sermon in Airplane Mode',
        preacher: 'Pastor Bob',
        content: '<p>Typed during church offline</p>',
      });
      expect(getPendingNoteIdsForUser('u1').has('offline-note-1')).toBe(true);
    });

    it('clears the local draft ONLY after Firestore confirms metadata.hasPendingWrites === false', async () => {
      setNavigatorOnline(false);
      saveEditorDraft({
        noteId: 'n1',
        userId: 'u1',
        isNewNote: true,
        title: 'Sermon',
        preacher: '',
        sermonDate: '2026-12-27',
        seriesTitle: '',
        versesText: '',
        tags: [],
        content: '<p>Point 1</p>',
        isPublic: false,
        savedLocallyAt: Date.now(),
        hasSubmittedSave: true,
      });

      enqueueNoteWrite('u1', 'n1', 'add', {
        title: 'Sermon',
        preacher: '',
        sermonDate: new Date('2026-12-27T12:00:00Z'),
        verses: [],
        tags: [],
        content: '<p>Point 1</p>',
        isPublic: false,
        imageUrls: [],
      });

      // Even if a stale cache snapshot has hasPendingWrites: false, draft is NOT cleared while local queue has n1
      reconcileSnapshotPendingState('u1', [{ docId: 'n1', hasPendingWrites: false }]);
      expect(loadEditorDraft('u1', 'n1')).not.toBeNull();

      // Reconnect and flush
      setNavigatorOnline(true);
      await flushPendingWrites('u1');

      // Snapshot with hasPendingWrites: true keeps the draft
      reconcileSnapshotPendingState('u1', [{ docId: 'n1', hasPendingWrites: true }]);
      expect(loadEditorDraft('u1', 'n1')).not.toBeNull();
      expect(isNotePendingSync('u1', 'n1')).toBe(true);

      // Snapshot confirms hasPendingWrites: false -> NOW draft clears and pending clears
      reconcileSnapshotPendingState('u1', [{ docId: 'n1', hasPendingWrites: false }]);
      expect(loadEditorDraft('u1', 'n1')).toBeNull();
      expect(isNotePendingSync('u1', 'n1')).toBe(false);
    });
  });

  describe('Write coalescing & network gating', () => {
    it('coalesces multiple offline edits into ONE queued write and flushes EXACTLY ONCE on reconnect', async () => {
      setNavigatorOnline(false);
      initNetworkController();
      await waitFor(() => expect(fs.disableNetwork).toHaveBeenCalledTimes(1));

      // Edit 1 (add) + Edit 2 (update) + Edit 3 (update) while offline
      enqueueNoteWrite('u1', 'church-note', 'add', {
        title: 'Draft v1',
        preacher: 'Pastor Bob',
        sermonDate: new Date('2026-12-27T12:00:00Z'),
        verses: [],
        tags: [],
        content: '<p>v1</p>',
        isPublic: false,
        imageUrls: [],
      });
      enqueueNoteWrite('u1', 'church-note', 'update', {
        title: 'Draft v2',
        content: '<p>v2</p>',
      });
      enqueueNoteWrite('u1', 'church-note', 'update', {
        title: 'Final Sermon Title',
        content: '<p>Final sermon body</p>',
      });

      // Zero Firestore setDoc calls while offline; only 1 coalesced entry preserving 'add'
      expect(fs.setDoc).not.toHaveBeenCalled();
      const pending = readPendingWrites('u1');
      expect(Object.keys(pending)).toEqual(['church-note']);
      expect(pending['church-note'].operation).toBe('add');
      expect(pending['church-note'].version).toBe(3);
      expect(pending['church-note'].payload.title).toBe('Final Sermon Title');

      // Turn airplane mode off -> enableNetwork called once + EXACTLY ONE setDoc with latest payload
      setNavigatorOnline(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      await waitFor(() => expect(fs.enableNetwork).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(fs.setDoc).toHaveBeenCalledTimes(1));

      const [, payload, opts] = fs.setDoc.mock.calls[0];
      expect(payload).toMatchObject({
        userId: 'u1',
        heartCount: 0,
        title: 'Final Sermon Title',
        preacher: 'Pastor Bob',
        content: '<p>Final sermon body</p>',
        updatedAt: 'SERVER_TS',
      });
      expect(opts).toEqual({ merge: true });
      expect(readPendingWrites('u1')).toEqual({});
    });

    it('coalesces rapid online edits while a write is in-flight (one active setDoc per note at a time)', async () => {
      let resolveFirst!: () => void;
      fs.setDoc
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValueOnce(undefined);

      enqueueNoteWrite('u1', 'live-note', 'update', { title: 'Edit 1', content: '<p>1</p>' });
      expect(fs.setDoc).toHaveBeenCalledTimes(1);

      // While Edit 1 is still in-flight, Edit 2 and Edit 3 arrive -> NO new setDoc calls yet!
      enqueueNoteWrite('u1', 'live-note', 'update', { title: 'Edit 2', content: '<p>2</p>' });
      enqueueNoteWrite('u1', 'live-note', 'update', { title: 'Edit 3', content: '<p>3</p>' });
      expect(fs.setDoc).toHaveBeenCalledTimes(1);

      // Resolve Edit 1 -> flushes ONE coalesced follow-up with Edit 3 (Edit 2 skipped!)
      await act(async () => {
        resolveFirst();
      });

      await waitFor(() => expect(fs.setDoc).toHaveBeenCalledTimes(2));
      expect(fs.setDoc.mock.calls[1][1]).toMatchObject({
        title: 'Edit 3',
        content: '<p>3</p>',
      });
    });

    it('keeps local draft and surfaces plain syncError with manual Sync now (no retry storm) if reconnect sync fails', async () => {
      setNavigatorOnline(true);
      fs.setDoc.mockRejectedValueOnce(new Error('unavailable'));

      saveEditorDraft({
        noteId: 'flaky-1',
        userId: 'u1',
        isNewNote: false,
        title: 'Flaky Network Sermon',
        preacher: '',
        sermonDate: '2026-12-27',
        seriesTitle: '',
        versesText: '',
        tags: [],
        content: '<p>Must not lose this</p>',
        isPublic: false,
        savedLocallyAt: Date.now(),
        hasSubmittedSave: true,
      });

      const statusHolder: { current?: ReturnType<typeof useSyncStatus> } = {};
      function StatusProbe() {
        const status = useSyncStatus('u1');
        React.useEffect(() => {
          statusHolder.current = status;
        }, [status]);
        return null;
      }
      render(<StatusProbe />);

      act(() => {
        enqueueNoteWrite('u1', 'flaky-1', 'update', { title: 'Flaky Network Sermon' });
      });

      await waitFor(() => expect(statusHolder.current?.syncError).toBeTruthy());
      // Only 1 attempt (no retry storm), local draft & pending write preserved
      expect(fs.setDoc).toHaveBeenCalledTimes(1);
      expect(loadEditorDraft('u1', 'flaky-1')?.title).toBe('Flaky Network Sermon');
      expect(readPendingWrites('u1')['flaky-1']).toBeDefined();

      // Manual Sync now retries once and succeeds
      fs.setDoc.mockResolvedValueOnce(undefined);
      await act(async () => {
        await manualSyncNow('u1');
      });
      expect(fs.setDoc).toHaveBeenCalledTimes(2);
      expect(readPendingWrites('u1')).toEqual({});
      await waitFor(() => expect(statusHolder.current?.syncError).toBeNull());
    });

    it('deduplicates disableNetwork / enableNetwork transitions across repeated offline/online events', async () => {
      setNavigatorOnline(true);
      initNetworkController();

      setNavigatorOnline(false);
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('offline'));
      await waitFor(() => expect(fs.disableNetwork).toHaveBeenCalledTimes(1));
      expect(isOnline()).toBe(false);

      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
      await waitFor(() => expect(fs.enableNetwork).toHaveBeenCalledTimes(1));
      expect(isOnline()).toBe(true);
    });

    it('recovers from a missed iOS online event on PWA resume (visibilitychange/pageshow) by re-enabling Firestore and flushing once', async () => {
      setNavigatorOnline(false);
      initNetworkController();
      await waitFor(() => expect(fs.disableNetwork).toHaveBeenCalledTimes(1));

      enqueueNoteWrite('u1', 'missed-online-1', 'add', {
        title: 'Offline Church Note',
        preacher: 'Pastor Bob',
        sermonDate: new Date('2026-12-28T12:00:00Z'),
        verses: [],
        tags: [],
        content: '<p>Saved in airplane mode</p>',
        isPublic: false,
        imageUrls: [],
      });
      expect(fs.setDoc).not.toHaveBeenCalled();

      // Simulate iOS waking up on Wi-Fi WITHOUT firing window 'online' event
      setNavigatorOnline(true);
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });

      await waitFor(() => expect(fs.enableNetwork).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(fs.setDoc).toHaveBeenCalledTimes(1));
      expect(readPendingWrites('u1')).toEqual({});
    });

    it('forces enableNetwork on manual Sync now / triggerReconnectSync even when cached network state already says enabled', async () => {
      setNavigatorOnline(true);
      initNetworkController();
      await setFirestoreNetworkEnabled(true);
      expect(fs.enableNetwork).toHaveBeenCalledTimes(1);

      // Normal non-forced call is deduplicated
      await setFirestoreNetworkEnabled(true);
      expect(fs.enableNetwork).toHaveBeenCalledTimes(1);

      // Manual Sync now / triggerReconnectSync MUST force enableNetwork again
      await triggerReconnectSync();
      expect(fs.enableNetwork).toHaveBeenCalledTimes(2);

      await manualSyncNow('u1');
      expect(fs.enableNetwork).toHaveBeenCalledTimes(3);
    });

    it('auto-flushes once on app start while online for pre-existing app-queue pending writes', async () => {
      setNavigatorOnline(true);
      upsertPendingWrite('u1', 'startup-queued-1', 'update', {
        title: 'Queued Before Update',
        content: '<p>Recovered after reload</p>',
      });

      setActiveSyncUser('u1');

      await waitFor(() => expect(fs.enableNetwork).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(fs.setDoc).toHaveBeenCalledTimes(1));
      expect(readPendingWrites('u1')).toEqual({});
    });

    it('auto-flushes and clears legacy pre-1.9.8 Firestore hasPendingWrites (no app-queue entry), and surfaces specific error if waitForPendingWrites fails', async () => {
      setNavigatorOnline(true);
      initNetworkController();

      // 1. Legacy note with hasPendingWrites: true and NO app-queue entry triggers one startup auto-flush and clears badge
      act(() => {
        reconcileSnapshotPendingState('u1', [{ docId: 'legacy-v197', hasPendingWrites: true }]);
      });

      await waitFor(() => expect(fs.enableNetwork).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(fs.waitForPendingWrites).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(isNotePendingSync('u1', 'legacy-v197')).toBe(false));

      // 2. If a legacy pending mutation fails to flush on manual Sync now, surface a real specific error and log it
      const permErr = Object.assign(new Error('Missing permissions'), { code: 'permission-denied' });
      fs.waitForPendingWrites.mockRejectedValueOnce(permErr);

      const statusHolder: { current?: ReturnType<typeof useSyncStatus> } = {};
      function LegacyProbe() {
        const s = useSyncStatus('u1');
        React.useEffect(() => {
          statusHolder.current = s;
        }, [s]);
        return null;
      }
      render(<LegacyProbe />);

      act(() => {
        reconcileSnapshotPendingState('u1', [{ docId: 'legacy-stuck', hasPendingWrites: true }]);
      });
      expect(isNotePendingSync('u1', 'legacy-stuck')).toBe(true);

      await act(async () => {
        await manualSyncNow('u1');
      });

      expect(console.error).toHaveBeenCalled();
      await waitFor(() =>
        expect(statusHolder.current?.syncError).toContain('permission-denied'),
      );
      expect(isNotePendingSync('u1', 'legacy-stuck')).toBe(true);

      // 3. Subsequent manual Sync now succeeds -> clears badge and error
      fs.waitForPendingWrites.mockResolvedValueOnce(undefined);
      await act(async () => {
        await manualSyncNow('u1');
      });
      await waitFor(() => expect(isNotePendingSync('u1', 'legacy-stuck')).toBe(false));
      await waitFor(() => expect(statusHolder.current?.syncError).toBeNull());
    });

    it('bounds flushPendingWrites / manualSyncNow spinner when setDoc never resolves, deduplicates concurrent Sync now taps, preserves local data, and recovers once setDoc resolves', async () => {
      expect(FLUSH_SYNC_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      setNavigatorOnline(true);
      initNetworkController();

      let resolveHungSetDoc!: () => void;
      fs.setDoc.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveHungSetDoc = resolve;
          }),
      );

      saveEditorDraft({
        noteId: 'dec27-hung',
        userId: 'u1',
        isNewNote: false,
        title: 'Dec 27 Sermon',
        preacher: 'Pastor Bob',
        sermonDate: '2026-12-27',
        seriesTitle: '',
        versesText: '',
        tags: [],
        content: '<p>Preserved sermon content</p>',
        isPublic: false,
        savedLocallyAt: Date.now(),
        hasSubmittedSave: true,
      });

      const statusHolder: { current?: ReturnType<typeof useSyncStatus> } = {};
      function HungProbe() {
        const s = useSyncStatus('u1');
        React.useEffect(() => {
          statusHolder.current = s;
        }, [s]);
        return null;
      }
      render(<HungProbe />);

      // Enqueue write while online -> setDoc is dispatched and hangs indefinitely
      act(() => {
        enqueueNoteWrite('u1', 'dec27-hung', 'update', {
          title: 'Dec 27 Sermon',
          content: '<p>Preserved sermon content</p>',
        });
      });
      expect(fs.setDoc).toHaveBeenCalledTimes(1);
      expect(isNotePendingSync('u1', 'dec27-hung')).toBe(true);

      // Two overlapping manual Sync now clicks must share ONE single-flight bounded flush (no duplicate setDoc/enableNetwork)
      let p1!: Promise<boolean>;
      let p2!: Promise<boolean>;
      act(() => {
        p1 = manualSyncNow('u1', { timeoutMs: 80 });
        p2 = manualSyncNow('u1', { timeoutMs: 80 });
      });
      await waitFor(() => expect(statusHolder.current?.isSyncing).toBe(true));

      // Both calls MUST settle within the bounded timeout without duplicating enableNetwork/setDoc
      const [flushResult1, flushResult2] = await act(async () => await Promise.all([p1, p2]));
      expect(flushResult1).toBe(false);
      expect(flushResult2).toBe(false);
      await waitFor(() => expect(statusHolder.current?.isSyncing).toBe(false));
      expect(statusHolder.current?.syncError).toMatch(/timed out/i);
      expect(fs.setDoc).toHaveBeenCalledTimes(1);
      expect(fs.enableNetwork).toHaveBeenCalledTimes(1);

      // Local pending write & draft MUST remain intact (zero data loss)
      expect(readPendingWrites('u1')['dec27-hung']).toBeDefined();
      expect(loadEditorDraft('u1', 'dec27-hung')?.content).toBe('<p>Preserved sermon content</p>');

      // Once network recovers and the hung setDoc resolves + snapshot confirms synced -> clears cleanly
      await act(async () => {
        resolveHungSetDoc();
        await Promise.resolve();
      });
      act(() => {
        reconcileSnapshotPendingState('u1', [{ docId: 'dec27-hung', hasPendingWrites: false }]);
      });
      await waitFor(() => expect(isNotePendingSync('u1', 'dec27-hung')).toBe(false));
      await waitFor(() => expect(statusHolder.current?.syncError).toBeNull());
      expect(loadEditorDraft('u1', 'dec27-hung')).toBeNull();
    });

    it('never enters a flush loop or re-renders sync subscribers on repeated identical snapshot reconciles during a stuck sync', async () => {
      setNavigatorOnline(true);
      initNetworkController();

      // Keep waitForPendingWrites pending briefly then resolve cleanly
      fs.waitForPendingWrites.mockResolvedValue(undefined);

      let syncHookRenders = 0;
      function SyncRenderCounter() {
        useSyncStatus('u1');
        return null;
      }
      render(
        <React.Profiler
          id="sync-counter"
          onRender={() => {
            syncHookRenders += 1;
          }}
        >
          <SyncRenderCounter />
        </React.Profiler>,
      );

      // First snapshot with pending doc triggers at most ONE startup flush
      act(() => {
        reconcileSnapshotPendingState('u1', [{ docId: 'stuck-1', hasPendingWrites: true }]);
      });
      await waitFor(() => expect(fs.enableNetwork).toHaveBeenCalledTimes(1));

      // Re-seed pending state after startup flush and fire 10 identical snapshot metadata ticks
      act(() => {
        reconcileSnapshotPendingState('u1', [{ docId: 'stuck-1', hasPendingWrites: true }]);
      });
      const rendersBeforeRepeat = syncHookRenders;
      for (let i = 0; i < 10; i++) {
        act(() => {
          reconcileSnapshotPendingState('u1', [{ docId: 'stuck-1', hasPendingWrites: true }]);
        });
      }

      // Zero extra flushes and zero redundant subscriber re-renders!
      expect(fs.enableNetwork).toHaveBeenCalledTimes(1);
      expect(syncHookRenders - rendersBeforeRepeat).toBe(0);
    });
  });

  describe('Quiet sermon-capture mode & shared notes subscription', () => {
    it('shares ONE notes subscription across multiple consumers and pauses profile/plan listeners while editor is open', () => {
      const unsubNotes = vi.fn();
      const unsubProfile = vi.fn();
      const unsubPlan = vi.fn();

      fs.onSnapshot.mockImplementation((target: { _col?: string; query?: unknown[]; path?: string }) => {
        if (target?.path?.startsWith('userProfiles/')) return unsubProfile;
        if (target?.path?.startsWith('planProgress/')) return unsubPlan;
        return unsubNotes;
      });

      const captureSetterHolder: { current?: (active: boolean) => void } = {};
      function ConsumerA() {
        useNotes();
        useUserProfile();
        usePlanProgress();
        const ctx = React.useContext(AppDataContext);
        React.useEffect(() => {
          if (ctx) captureSetterHolder.current = ctx.setSermonCaptureActive;
        }, [ctx]);
        return null;
      }
      function ConsumerB() {
        // Simulates EditorView mounting alongside App
        useNotes();
        useUserProfile();
        return null;
      }

      render(
        <AppDataProvider initialSermonCaptureActive={false}>
          <ConsumerA />
          <ConsumerB />
        </AppDataProvider>,
      );

      // Total 3 listeners across the entire app (1 notes + 1 profile + 1 planProgress), NOT duplicated by ConsumerB!
      expect(fs.onSnapshot).toHaveBeenCalledTimes(3);

      // Enter quiet sermon-capture mode (editor opens) -> profile & planProgress unsubscribe, notes stays shared
      act(() => {
        captureSetterHolder.current?.(true);
      });
      expect(unsubProfile).toHaveBeenCalledTimes(1);
      expect(unsubPlan).toHaveBeenCalledTimes(1);
      expect(unsubNotes).not.toHaveBeenCalled();

      // Exit sermon-capture mode -> profile & planProgress resume
      act(() => {
        captureSetterHolder.current?.(false);
      });
      expect(fs.onSnapshot).toHaveBeenCalledTimes(5);
      clearEditorDraft('u1', 'nonexistent');
    });
  });
});
