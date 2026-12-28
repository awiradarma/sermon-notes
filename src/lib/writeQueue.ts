import { useSyncExternalStore } from 'react';
import { doc, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import { db } from './firebase';
import {
  clearEditorDraft,
  getPendingWritesRevision,
  hasPendingWrite,
  readPendingWrites,
  removePendingWrite,
  resetDraftStorageCacheForTests,
  subscribePendingWrites,
  upsertPendingWrite,
  type QueuedNoteWrite,
  type SerializedNotePayload,
} from './draftStorage';
import {
  isOnline,
  registerReconnectFlushHandler,
  setFirestoreNetworkEnabled,
  subscribeNetworkStatus,
  waitForFirestoreSyncWithTimeout,
} from './networkStatus';
import type { Note } from './types';

export interface SnapshotDocSyncState {
  docId: string;
  hasPendingWrites: boolean;
}

export interface SyncStatusState {
  isOnline: boolean;
  pendingCount: number;
  pendingNoteIds: ReadonlySet<string>;
  isSyncing: boolean;
  syncError: string | null;
}

// Per-note in-flight version tracker (at most one active setDoc per noteId)
const inFlightWrites = new Map<string, { userId: string; version: number }>();
// Firestore snapshot metadata tracking per user
const firestorePendingByUser = new Map<string, Set<string>>();
const firestoreConfirmedSyncedByUser = new Map<string, Set<string>>();
// Tracks whether the one-shot startup auto-flush has already run for each signed-in user
const startupFlushAttemptedUsers = new Set<string>();

let activeUserId: string | null = null;
let isSyncing = false;
let syncError: string | null = null;
let queueRevision = 0;

const queueListeners = new Set<() => void>();
let reconnectUnsubscribe: (() => void) | null = null;

function emitQueueChange(): void {
  queueRevision += 1;
  queueListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function formatSyncError(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const code = 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code.trim()
      : '';
    const message = 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message.trim()
      : '';
    if (code) {
      return `Sync failed (${code}) — tap Sync now.`;
    }
    if (message) {
      const compact = message.length > 80 ? `${message.slice(0, 77)}…` : message;
      return `Sync failed: ${compact}`;
    }
  }
  return fallback;
}

function ensureReconnectWired(): void {
  if (reconnectUnsubscribe) return;
  reconnectUnsubscribe = registerReconnectFlushHandler(async () => {
    if (!activeUserId) return;
    await flushPendingWrites(activeUserId);
  });
}

function maybeRunStartupFlush(userId: string): void {
  if (!userId || !isOnline() || startupFlushAttemptedUsers.has(userId)) {
    return;
  }
  if (!hasPendingForUser(userId)) {
    return;
  }
  startupFlushAttemptedUsers.add(userId);
  void flushPendingWrites(userId, { forceEnableNetwork: true });
}

export function setActiveSyncUser(userId: string | null): void {
  if (activeUserId === userId) return;
  if (!userId && activeUserId) {
    startupFlushAttemptedUsers.delete(activeUserId);
  }
  activeUserId = userId;
  syncError = null;
  if (userId) {
    ensureReconnectWired();
    // Auto-flush once on app start if online with queued pending writes from a prior session/update
    maybeRunStartupFlush(userId);
  }
  emitQueueChange();
}

export function getActiveSyncUser(): string | null {
  return activeUserId;
}

export function serializeNotePayload(
  payload: Partial<Note> | Omit<Note, 'docId' | 'userId' | 'updatedAt' | 'heartCount'>,
): SerializedNotePayload {
  const serialized: SerializedNotePayload = {};

  if ('title' in payload && payload.title !== undefined) serialized.title = payload.title;
  if ('authorName' in payload && payload.authorName !== undefined) {
    serialized.authorName = payload.authorName;
  }
  if ('preacher' in payload && payload.preacher !== undefined) serialized.preacher = payload.preacher;
  if ('sermonDate' in payload && payload.sermonDate !== undefined) {
    serialized.sermonDate =
      payload.sermonDate instanceof Date
        ? payload.sermonDate.toISOString()
        : new Date(payload.sermonDate as unknown as string | number).toISOString();
  }
  if ('seriesTitle' in payload && payload.seriesTitle !== undefined) {
    serialized.seriesTitle = payload.seriesTitle;
  }
  if ('isPublic' in payload && payload.isPublic !== undefined) serialized.isPublic = payload.isPublic;
  if ('content' in payload && payload.content !== undefined) serialized.content = payload.content;
  if ('verses' in payload && payload.verses !== undefined) serialized.verses = [...payload.verses];
  if ('bibleVersion' in payload && payload.bibleVersion !== undefined) {
    serialized.bibleVersion = payload.bibleVersion;
  }
  if ('scriptureContent' in payload && payload.scriptureContent !== undefined) {
    const version =
      typeof serialized.bibleVersion === 'string'
        ? serialized.bibleVersion.trim().toUpperCase()
        : '';
    // Defense in depth: never persist ESV scripture text
    serialized.scriptureContent = version === 'ESV' ? null : payload.scriptureContent;
  }
  if ('tags' in payload && payload.tags !== undefined) serialized.tags = [...payload.tags];
  if ('imageUrls' in payload && payload.imageUrls !== undefined) {
    serialized.imageUrls = [...payload.imageUrls];
  }
  if ('planId' in payload && payload.planId !== undefined) serialized.planId = payload.planId;
  if ('planDay' in payload && payload.planDay !== undefined) serialized.planDay = payload.planDay;

  return serialized;
}

function buildFirestoreDocumentPayload(entry: QueuedNoteWrite): Record<string, unknown> {
  const p = entry.payload;
  const firestorePayload: Record<string, unknown> = {};

  if (p.title !== undefined) firestorePayload.title = p.title;
  if (p.authorName !== undefined) firestorePayload.authorName = p.authorName;
  if (p.preacher !== undefined) firestorePayload.preacher = p.preacher;
  if (p.seriesTitle !== undefined) firestorePayload.seriesTitle = p.seriesTitle;
  if (p.isPublic !== undefined) firestorePayload.isPublic = p.isPublic;
  if (p.content !== undefined) firestorePayload.content = p.content;
  if (p.verses !== undefined) firestorePayload.verses = p.verses;
  if (p.bibleVersion !== undefined) firestorePayload.bibleVersion = p.bibleVersion;
  if (p.scriptureContent !== undefined) {
    const version =
      typeof p.bibleVersion === 'string' ? p.bibleVersion.trim().toUpperCase() : '';
    firestorePayload.scriptureContent = version === 'ESV' ? null : p.scriptureContent;
  }
  if (p.tags !== undefined) firestorePayload.tags = p.tags;
  if (p.imageUrls !== undefined) firestorePayload.imageUrls = p.imageUrls;
  if (p.planId !== undefined) firestorePayload.planId = p.planId;
  if (p.planDay !== undefined) firestorePayload.planDay = p.planDay;

  if (p.sermonDate !== undefined) {
    firestorePayload.sermonDate = Timestamp.fromDate(new Date(p.sermonDate));
  }

  if (entry.operation === 'add') {
    firestorePayload.userId = entry.userId;
    firestorePayload.heartCount = 0;
  }

  firestorePayload.updatedAt = serverTimestamp();
  return firestorePayload;
}

function dispatchSingleNoteWrite(userId: string, noteId: string): Promise<void> {
  if (!isOnline()) {
    return Promise.resolve();
  }
  if (inFlightWrites.has(noteId)) {
    // Coalesce: one active write per note at a time; newer payload stays queued
    return Promise.resolve();
  }

  const pendingMap = readPendingWrites(userId);
  const entry = pendingMap[noteId];
  if (!entry) {
    return Promise.resolve();
  }

  const dispatchedVersion = entry.version;
  inFlightWrites.set(noteId, { userId, version: dispatchedVersion });
  firestoreConfirmedSyncedByUser.get(userId)?.delete(noteId);
  syncError = null;
  emitQueueChange();

  const ref = doc(db, 'notes', noteId);
  const firestorePayload = buildFirestoreDocumentPayload(entry);

  let writePromise: Promise<unknown>;
  try {
    writePromise = Promise.resolve(setDoc(ref, firestorePayload, { merge: true }));
  } catch (err) {
    writePromise = Promise.reject(err);
  }

  return writePromise.then(
    () => {
      inFlightWrites.delete(noteId);
      const removed = removePendingWrite(userId, noteId, dispatchedVersion);

      if (!removed && hasPendingWrite(userId, noteId)) {
        // Newer edits arrived while this write was in flight: coalesce into one follow-up flush
        emitQueueChange();
        if (isOnline()) {
          return dispatchSingleNoteWrite(userId, noteId);
        }
        return;
      }

      // If Firestore snapshot already confirmed hasPendingWrites === false, clear the local draft now
      if (firestoreConfirmedSyncedByUser.get(userId)?.has(noteId)) {
        clearEditorDraft(userId, noteId);
      }

      if (inFlightWrites.size === 0) {
        syncError = null;
      }
      emitQueueChange();
    },
    (err) => {
      inFlightWrites.delete(noteId);
      // Keep the coalesced write + local draft intact so nothing is ever lost.
      // Only surface a sync error if we believe we are online; offline waits quietly for reconnect.
      if (isOnline()) {
        console.error('Background note sync failed (kept locally):', err);
        syncError = formatSyncError(err, 'Saved on this phone — could not sync yet.');
      } else {
        syncError = null;
      }
      emitQueueChange();
    },
  );
}

/**
 * Local-first coalesced note write:
 * - Always persists the latest payload locally first (succeeds synchronously with no network).
 * - When offline: queues locally without touching Firestore (zero radio churn).
 * - When online: dispatches at most ONE in-flight write per note without awaiting server ack
 *   for UI success. Newer edits while a write is pending coalesce into one follow-up write.
 */
export function enqueueNoteWrite(
  userId: string,
  noteId: string,
  operation: 'add' | 'update',
  payload: Partial<Note> | Omit<Note, 'docId' | 'userId' | 'updatedAt' | 'heartCount'>,
): { ref: ReturnType<typeof doc>; queued: QueuedNoteWrite } {
  activeUserId = userId;
  ensureReconnectWired();

  const serialized = serializeNotePayload(payload);
  const queued = upsertPendingWrite(userId, noteId, operation, serialized);
  const ref = doc(db, 'notes', noteId);

  if (isOnline()) {
    void dispatchSingleNoteWrite(userId, noteId);
  } else {
    syncError = null;
    emitQueueChange();
  }

  return { ref, queued };
}

function hasInFlightForUser(userId: string): boolean {
  for (const info of inFlightWrites.values()) {
    if (info.userId === userId) return true;
  }
  return false;
}

/**
 * Flushes all coalesced pending writes AND drives any legacy Firestore-only pending
 * mutations (e.g. pre-1.9.8 writes with `hasPendingWrites: true`) to completion.
 * Uses bounded waitForPendingWrites purely for status confirmation — never blocks editing/saving.
 */
export async function flushPendingWrites(
  userId: string,
  options?: { forceEnableNetwork?: boolean },
): Promise<boolean> {
  if (!userId || !isOnline()) {
    return false;
  }

  startupFlushAttemptedUsers.add(userId);

  const pendingMap = readPendingWrites(userId);
  const noteIds = Object.keys(pendingMap);
  const hasFirestorePending = (firestorePendingByUser.get(userId)?.size ?? 0) > 0;

  if (noteIds.length === 0 && !hasFirestorePending) {
    syncError = null;
    emitQueueChange();
    return true;
  }

  isSyncing = true;
  syncError = null;
  emitQueueChange();

  try {
    if (options?.forceEnableNetwork || (noteIds.length === 0 && hasFirestorePending)) {
      await setFirestoreNetworkEnabled(true, { force: true });
    }

    const dispatches = noteIds.map((noteId) => dispatchSingleNoteWrite(userId, noteId));
    await Promise.allSettled(dispatches);

    // Drive any remaining Firestore-level pending writes (including legacy pre-1.9.8 mutations)
    if (isOnline() && hasPendingForUser(userId)) {
      const waitResult = await waitForFirestoreSyncWithTimeout();
      if (waitResult.status === 'synced') {
        // Firestore confirmed all pending writes committed; clear legacy Firestore pending badges
        // for any docs that have no newer app-queued or in-flight writes.
        const remainingQueued = readPendingWrites(userId);
        const fsPending = firestorePendingByUser.get(userId);
        const confirmedSynced = firestoreConfirmedSyncedByUser.get(userId) ?? new Set<string>();
        if (fsPending && fsPending.size > 0) {
          for (const docId of Array.from(fsPending)) {
            if (!remainingQueued[docId] && !inFlightWrites.has(docId)) {
              fsPending.delete(docId);
              confirmedSynced.add(docId);
              clearEditorDraft(userId, docId);
            }
          }
          firestoreConfirmedSyncedByUser.set(userId, confirmedSynced);
        }
        if (!hasPendingForUser(userId) && !hasInFlightForUser(userId)) {
          syncError = null;
        }
      } else if (waitResult.status === 'timeout' && isOnline() && hasPendingForUser(userId)) {
        syncError = 'Sync timed out — check connection and tap Sync now.';
      } else if (waitResult.status === 'error' && isOnline() && hasPendingForUser(userId)) {
        syncError = formatSyncError(
          waitResult.error,
          'Sync failed — tap Sync now to retry.',
        );
      }
    }

    return !hasPendingForUser(userId) && !syncError;
  } finally {
    isSyncing = false;
    emitQueueChange();
  }
}

/**
 * Updates sync status from Firestore snapshot metadata and clears local editor drafts
 * ONLY when a doc is confirmed synced (`metadata.hasPendingWrites === false`) and has
 * no newer un-flushed local write. If legacy Firestore pending writes are discovered
 * on app start while online, triggers one automatic startup flush.
 */
export function reconcileSnapshotPendingState(
  userId: string,
  docStates: SnapshotDocSyncState[],
): void {
  if (!userId) return;

  const pendingSet = new Set<string>();
  const confirmedSynced = firestoreConfirmedSyncedByUser.get(userId) ?? new Set<string>();

  for (const state of docStates) {
    if (state.hasPendingWrites) {
      pendingSet.add(state.docId);
      confirmedSynced.delete(state.docId);
    } else {
      confirmedSynced.add(state.docId);
      // Clear local draft ONLY after server sync is confirmed AND no newer local write is queued/in-flight
      if (!hasPendingWrite(userId, state.docId) && !inFlightWrites.has(state.docId)) {
        clearEditorDraft(userId, state.docId);
      }
    }
  }

  firestorePendingByUser.set(userId, pendingSet);
  firestoreConfirmedSyncedByUser.set(userId, confirmedSynced);

  if (
    pendingSet.size === 0 &&
    Object.keys(readPendingWrites(userId)).length === 0 &&
    !hasInFlightForUser(userId)
  ) {
    syncError = null;
  }

  emitQueueChange();

  // If legacy or cached Firestore pending writes appear on startup while online, flush once automatically
  if (pendingSet.size > 0) {
    maybeRunStartupFlush(userId);
  }
}

export function clearNoteLocalSyncState(userId: string, noteId: string): void {
  inFlightWrites.delete(noteId);
  firestorePendingByUser.get(userId)?.delete(noteId);
  firestoreConfirmedSyncedByUser.get(userId)?.delete(noteId);
  removePendingWrite(userId, noteId);
  clearEditorDraft(userId, noteId);
  emitQueueChange();
}

export function getPendingNoteIdsForUser(userId: string | null | undefined): Set<string> {
  const result = new Set<string>();
  if (!userId) return result;

  const queued = readPendingWrites(userId);
  for (const id of Object.keys(queued)) {
    result.add(id);
  }
  for (const [noteId, info] of inFlightWrites.entries()) {
    if (info.userId === userId) {
      result.add(noteId);
    }
  }
  const fsPending = firestorePendingByUser.get(userId);
  if (fsPending) {
    for (const id of fsPending) {
      result.add(id);
    }
  }

  return result;
}

export function hasPendingForUser(userId: string | null | undefined): boolean {
  return getPendingNoteIdsForUser(userId).size > 0;
}

export function isNotePendingSync(
  userId: string | null | undefined,
  noteId: string | null | undefined,
): boolean {
  if (!userId || !noteId) return false;
  if (hasPendingWrite(userId, noteId)) return true;
  if (inFlightWrites.has(noteId)) return true;
  return Boolean(firestorePendingByUser.get(userId)?.has(noteId));
}

/**
 * Manual "Sync now": forces enableNetwork(db) even if cached state says enabled,
 * then flushes coalesced app-queue writes and any legacy Firestore pending writes once.
 */
export async function manualSyncNow(userId?: string | null): Promise<boolean> {
  const targetUid = userId ?? activeUserId;
  if (!isOnline()) return false;
  await setFirestoreNetworkEnabled(true, { force: true });
  if (targetUid) {
    return flushPendingWrites(targetUid, { forceEnableNetwork: false });
  }
  return true;
}

export function subscribeWriteQueue(listener: () => void): () => void {
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
}

// Per-user snapshot cache (fixes useSyncExternalStore snapshot identity collision when
// SyncIndicator and EditorView subscribe simultaneously with different/unset userId args)
const EMPTY_PENDING_SET: ReadonlySet<string> = new Set<string>();
const DEFAULT_SYNC_SNAPSHOT: SyncStatusState = {
  isOnline: true,
  pendingCount: 0,
  pendingNoteIds: EMPTY_PENDING_SET,
  isSyncing: false,
  syncError: null,
};
const syncSnapshotCacheByUid = new Map<string, { key: string; snapshot: SyncStatusState }>();

function getSyncStatusSnapshot(userId?: string | null): SyncStatusState {
  const resolvedUid = userId !== undefined ? userId : activeUserId;
  const cacheBucket = resolvedUid ?? '__anon__';
  const online = isOnline();
  const key = `${online}|${queueRevision}|${getPendingWritesRevision()}`;
  const cached = syncSnapshotCacheByUid.get(cacheBucket);
  if (cached && cached.key === key) {
    return cached.snapshot;
  }
  const pendingNoteIds = getPendingNoteIdsForUser(resolvedUid);
  const snapshot: SyncStatusState = {
    isOnline: online,
    pendingCount: pendingNoteIds.size,
    pendingNoteIds,
    isSyncing,
    syncError,
  };
  syncSnapshotCacheByUid.set(cacheBucket, { key, snapshot });
  return snapshot;
}

export interface NoteSyncStatusState {
  isOnline: boolean;
  isPending: boolean;
  isSyncing: boolean;
  syncError: string | null;
}

const DEFAULT_NOTE_SYNC_SNAPSHOT: NoteSyncStatusState = {
  isOnline: true,
  isPending: false,
  isSyncing: false,
  syncError: null,
};
const noteSyncSnapshotCache = new Map<string, { key: string; snapshot: NoteSyncStatusState }>();

function getNoteSyncStatusSnapshot(
  userId?: string | null,
  noteId?: string | null,
): NoteSyncStatusState {
  const resolvedUid = userId !== undefined ? userId : activeUserId;
  const cacheBucket = `${resolvedUid ?? '__anon__'}::${noteId ?? ''}`;
  const online = isOnline();
  const isPending = isNotePendingSync(resolvedUid, noteId);
  const effectiveError = isPending || !noteId ? syncError : null;
  const key = `${online}|${isPending}|${isSyncing}|${effectiveError ?? ''}`;
  const cached = noteSyncSnapshotCache.get(cacheBucket);
  if (cached && cached.key === key) {
    return cached.snapshot;
  }
  const snapshot: NoteSyncStatusState = {
    isOnline: online,
    isPending,
    isSyncing,
    syncError: effectiveError,
  };
  noteSyncSnapshotCache.set(cacheBucket, { key, snapshot });
  return snapshot;
}

function subscribeAllSyncSources(listener: () => void): () => void {
  const unsubQueue = subscribeWriteQueue(listener);
  const unsubPending = subscribePendingWrites(listener);
  const unsubNetwork = subscribeNetworkStatus(listener);
  return () => {
    unsubQueue();
    unsubPending();
    unsubNetwork();
  };
}

export function useSyncStatus(userId?: string | null) {
  const state = useSyncExternalStore(
    subscribeAllSyncSources,
    () => getSyncStatusSnapshot(userId),
    () => DEFAULT_SYNC_SNAPSHOT,
  );
  return {
    ...state,
    syncNow: () => manualSyncNow(userId),
  };
}

/**
 * Focused per-note sync status hook for EditorView: only triggers a re-render when
 * THIS note's online/pending/syncing/error state actually changes.
 */
export function useNoteSyncStatus(
  userId?: string | null,
  noteId?: string | null,
) {
  const state = useSyncExternalStore(
    subscribeAllSyncSources,
    () => getNoteSyncStatusSnapshot(userId, noteId),
    () => DEFAULT_NOTE_SYNC_SNAPSHOT,
  );
  return {
    ...state,
    syncNow: () => manualSyncNow(userId),
  };
}

export function resetWriteQueueForTests(): void {
  inFlightWrites.clear();
  firestorePendingByUser.clear();
  firestoreConfirmedSyncedByUser.clear();
  startupFlushAttemptedUsers.clear();
  activeUserId = null;
  isSyncing = false;
  syncError = null;
  if (reconnectUnsubscribe) {
    reconnectUnsubscribe();
    reconnectUnsubscribe = null;
  }
  syncSnapshotCacheByUid.clear();
  noteSyncSnapshotCache.clear();
  resetDraftStorageCacheForTests();
  emitQueueChange();
}
