import { useSyncExternalStore } from 'react';
import { doc, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import * as firebaseMod from './firebase';
import { db } from './firebase';
import { getTraceEvents, recordTrace } from './perfTrace';
import {
  clearEditorDraft,
  getPendingWritesRevision,
  hasPendingWrite,
  readPendingWrites,
  removePendingWrite,
  replacePendingWritePayload,
  resetDraftStorageCacheForTests,
  subscribePendingWrites,
  upsertPendingWrite,
  type QueuedNoteWrite,
  type SerializedNotePayload,
} from './draftStorage';
import {
  getNetworkDiagnostics,
  isOnline,
  registerReconnectFlushHandler,
  setFirestoreNetworkEnabled,
  subscribeNetworkStatus,
  waitForFirestoreSyncWithTimeout,
} from './networkStatus';
import {
  preflightAndRepairQueuedPayload,
  summarizePayloadForDiagnostics,
  type PreflightRepair,
  type PreflightViolation,
} from './notePreflight';
import type { Note } from './types';

export const FLUSH_SYNC_TIMEOUT_MS = 8_000;
export const CONNECTION_BACKOFF_BASE_MS = 2_000;
export const CONNECTION_BACKOFF_MAX_MS = 30_000;

export type SyncErrorCategory =
  | 'preflight'
  | 'permission-denied'
  | 'connection'
  | 'unauthenticated'
  | 'unknown';

export interface SyncErrorDetail {
  category: SyncErrorCategory;
  code: string;
  message: string;
  plainSummary: string;
  noteId?: string;
  violations?: PreflightViolation[];
  occurredAt: number;
}

export interface PendingNoteSummary {
  noteId: string;
  title: string;
  operation?: 'add' | 'update';
  source: 'queue' | 'firestore';
}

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
  syncErrorDetail: SyncErrorDetail | null;
  lastAttemptAt: number | null;
  nextRetryAllowedAt: number | null;
}

// Per-note in-flight version, attemptId, timestamp & promise tracker (at most one active setDoc per noteId)
const inFlightWrites = new Map<
  string,
  { userId: string; version: number; attemptId: number; startedAt: number; promise: Promise<void> }
>();
// Firestore snapshot metadata tracking per user
const firestorePendingByUser = new Map<string, Set<string>>();
const firestoreConfirmedSyncedByUser = new Map<string, Set<string>>();
// Tracks whether the one-shot startup auto-flush has already run for each signed-in user
const startupFlushAttemptedUsers = new Set<string>();
// Tracks notes paused by permission-denied for a specific queued version (stops blind retries)
const permissionDeniedByNote = new Map<string, { version: number; manualRetried: boolean }>();
// Tracks latest preflight repairs & violations per note for diagnostics (in-memory only)
const lastPreflightRepairsByNote = new Map<string, PreflightRepair[]>();
const lastPreflightViolationsByNote = new Map<string, PreflightViolation[]>();

let activeUserId: string | null = null;
let isSyncing = false;
let syncError: string | null = null;
let syncErrorDetail: SyncErrorDetail | null = null;
let lastAttemptAt: number | null = null;
let consecutiveConnectionFailures = 0;
let nextRetryAllowedAt: number | null = null;
let queueRevision = 0;
let nextAttemptId = 1;
let stuckInFlightRecoveryCount = 0;
let cachedAuthTokenExpiresAt: string | null = null;
let cachedAuthTokenUid: string | null = null;
let activeFlushPromise: Promise<boolean> | null = null;
let activeFlushUserId: string | null = null;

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

function setErrorState(detail: SyncErrorDetail | null): void {
  syncErrorDetail = detail;
  syncError = detail ? detail.plainSummary : null;
}

function recordConnectionBackoff(): void {
  consecutiveConnectionFailures += 1;
  const delay = Math.min(
    CONNECTION_BACKOFF_MAX_MS,
    CONNECTION_BACKOFF_BASE_MS * 2 ** (consecutiveConnectionFailures - 1),
  );
  nextRetryAllowedAt = Date.now() + delay;
}

function clearConnectionBackoff(): void {
  consecutiveConnectionFailures = 0;
  nextRetryAllowedAt = null;
}

export function classifySyncError(
  err: unknown,
  context?: { noteId?: string; isTimeout?: boolean; fallbackMessage?: string },
): SyncErrorDetail {
  const occurredAt = Date.now();
  if (context?.isTimeout) {
    return {
      category: 'connection',
      code: 'timeout',
      message: context.fallbackMessage || 'Firestore sync timed out while waiting for acknowledgement.',
      plainSummary:
        'Sync timed out — saved on this phone. Check your Wi-Fi or VPN connection, then tap Sync now.',
      noteId: context.noteId,
      occurredAt,
    };
  }

  let rawCode = '';
  let rawMessage = '';
  if (err && typeof err === 'object') {
    if ('code' in err && typeof (err as { code?: unknown }).code === 'string') {
      rawCode = (err as { code: string }).code.trim();
    }
    if ('message' in err && typeof (err as { message?: unknown }).message === 'string') {
      rawMessage = (err as { message: string }).message.trim();
    }
  } else if (typeof err === 'string') {
    rawMessage = err.trim();
  }

  const normalizedCode = rawCode.toLowerCase();
  const normalizedMsg = rawMessage.toLowerCase();

  if (
    normalizedCode === 'unauthenticated' ||
    normalizedCode.startsWith('auth/') ||
    normalizedMsg.includes('unauthenticated')
  ) {
    return {
      category: 'unauthenticated',
      code: rawCode || 'unauthenticated',
      message: rawMessage || 'Authentication required to sync notes.',
      plainSummary:
        'Sign-in expired (unauthenticated). Sign out and sign back in to resume syncing — your notes stay saved on this phone.',
      noteId: context?.noteId,
      occurredAt,
    };
  }

  if (
    normalizedCode === 'permission-denied' ||
    normalizedCode === 'invalid-argument' ||
    normalizedCode === 'failed-precondition' ||
    normalizedMsg.includes('missing or insufficient permissions')
  ) {
    const code = rawCode || 'permission-denied';
    return {
      category: 'permission-denied',
      code,
      message: rawMessage || 'Firestore rejected this note write.',
      plainSummary: `Sync blocked (${code}) — automatic retries paused. Tap Sync issue for field details.`,
      noteId: context?.noteId,
      occurredAt,
    };
  }

  if (
    normalizedCode === 'unavailable' ||
    normalizedCode === 'deadline-exceeded' ||
    normalizedCode === 'aborted' ||
    normalizedCode === 'cancelled' ||
    normalizedCode === 'resource-exhausted' ||
    normalizedMsg.includes('network') ||
    normalizedMsg.includes('timeout') ||
    normalizedMsg.includes('unavailable') ||
    normalizedMsg.includes('failed to fetch')
  ) {
    const code = rawCode || 'unavailable';
    return {
      category: 'connection',
      code,
      message: rawMessage || 'Could not reach Firestore right now.',
      plainSummary: `Connection issue (${code}) — saved on this phone. Check your VPN or Wi-Fi, then try Sync now.`,
      noteId: context?.noteId,
      occurredAt,
    };
  }

  const compact =
    rawMessage.length > 100 ? `${rawMessage.slice(0, 97)}…` : rawMessage;
  return {
    category: 'unknown',
    code: rawCode || 'sync-error',
    message: rawMessage || context?.fallbackMessage || 'Unknown sync error.',
    plainSummary: rawCode
      ? `Sync failed (${rawCode}) — tap Sync issue for details.`
      : compact
        ? `Sync failed: ${compact}`
        : context?.fallbackMessage || 'Saved on this phone — could not sync yet.',
    noteId: context?.noteId,
    occurredAt,
  };
}

function buildPreflightErrorDetail(
  noteId: string,
  violations: PreflightViolation[],
): SyncErrorDetail {
  const first = violations[0];
  return {
    category: 'preflight',
    code: first ? `preflight/${first.field}` : 'preflight/invalid-note-shape',
    message: violations.map((v) => `${v.field}: ${v.message}`).join(' '),
    plainSummary: first
      ? `Cannot sync yet (${first.field}): ${first.message}`
      : 'Note failed validation before sync — tap Sync issue for details.',
    noteId,
    violations,
    occurredAt: Date.now(),
  };
}

function ensureReconnectWired(): void {
  if (reconnectUnsubscribe) return;
  reconnectUnsubscribe = registerReconnectFlushHandler(async () => {
    if (!activeUserId) return;
    await flushPendingWrites(activeUserId);
  });
}

function maybeRunStartupFlush(userId: string): void {
  if (
    !userId ||
    !isOnline() ||
    startupFlushAttemptedUsers.has(userId) ||
    activeFlushPromise
  ) {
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
  setErrorState(null);
  clearConnectionBackoff();
  permissionDeniedByNote.clear();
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

function dispatchSingleNoteWrite(
  userId: string,
  noteId: string,
  options?: { manual?: boolean; forceFreshDispatch?: boolean },
): Promise<void> {
  if (!isOnline()) {
    return Promise.resolve();
  }
  const existingInFlight = inFlightWrites.get(noteId);
  if (existingInFlight) {
    const isStale =
      Boolean(options?.forceFreshDispatch) ||
      Date.now() - existingInFlight.startedAt >= FLUSH_SYNC_TIMEOUT_MS;
    if (!isStale) {
      // Coalesce: one active write per note at a time; newer payload stays queued and
      // callers (like bounded flushPendingWrites) observe the existing promise without re-dispatching.
      return existingInFlight.promise;
    }
    // Recover from a stuck inFlight dispatch: evict so a fresh idempotent setDoc(merge:true) can run
    inFlightWrites.delete(noteId);
    stuckInFlightRecoveryCount += 1;
  }

  const pendingMap = readPendingWrites(userId);
  const entry = pendingMap[noteId];
  if (!entry) {
    return Promise.resolve();
  }

  // Respect unauthenticated state: never blindly hammer Firestore until user signs in again
  if (syncErrorDetail?.category === 'unauthenticated') {
    return Promise.resolve();
  }

  // Respect permission-denied stop-retry policy for the same unchanged queued version
  const permState = permissionDeniedByNote.get(noteId);
  if (permState && permState.version === entry.version) {
    if (!options?.manual || permState.manualRetried) {
      return Promise.resolve();
    }
    permState.manualRetried = true;
  }

  // Client-side preflight + safe lossless repair mirroring firestore.rules isValidNoteShape
  const preflight = preflightAndRepairQueuedPayload(
    entry.operation,
    entry.payload as SerializedNotePayload & Record<string, unknown>,
  );

  if (preflight.repairs.length > 0) {
    lastPreflightRepairsByNote.set(noteId, preflight.repairs);
    replacePendingWritePayload(userId, noteId, entry.version, preflight.repairedPayload);
  } else {
    lastPreflightRepairsByNote.delete(noteId);
  }

  if (!preflight.valid) {
    lastPreflightViolationsByNote.set(noteId, preflight.violations);
    lastAttemptAt = Date.now();
    setErrorState(buildPreflightErrorDetail(noteId, preflight.violations));
    emitQueueChange();
    return Promise.resolve();
  }
  lastPreflightViolationsByNote.delete(noteId);

  const effectiveEntry: QueuedNoteWrite = {
    ...entry,
    payload: preflight.repairedPayload,
  };

  const dispatchedVersion = entry.version;
  const attemptId = nextAttemptId++;
  const startedAt = Date.now();
  lastAttemptAt = startedAt;
  firestoreConfirmedSyncedByUser.get(userId)?.delete(noteId);
  setErrorState(null);

  const ref = doc(db, 'notes', noteId);
  const firestorePayload = buildFirestoreDocumentPayload(effectiveEntry);
  recordTrace('sync.dispatch', {
    meta: {
      op: entry.operation,
      version: dispatchedVersion,
      contentBytes:
        typeof effectiveEntry.payload.content === 'string'
          ? effectiveEntry.payload.content.length
          : 0,
      manual: Boolean(options?.manual),
    },
  });

  let writePromise: Promise<unknown>;
  try {
    writePromise = Promise.resolve(setDoc(ref, firestorePayload, { merge: true }));
  } catch (err) {
    writePromise = Promise.reject(err);
  }

  const trackedPromise = writePromise.then(
    () => {
      recordTrace('sync.ack', {
        durationMs: Date.now() - startedAt,
        meta: { version: dispatchedVersion, op: entry.operation },
      });
      // Only clear inFlightWrites if this attempt is still the active one (don't clobber a newer retry)
      if (inFlightWrites.get(noteId)?.attemptId === attemptId) {
        inFlightWrites.delete(noteId);
      }
      permissionDeniedByNote.delete(noteId);
      lastPreflightViolationsByNote.delete(noteId);
      clearConnectionBackoff();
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

      if (inFlightWrites.size === 0 && !hasPendingForUser(userId)) {
        setErrorState(null);
      }
      emitQueueChange();
    },
    (err) => {
      if (inFlightWrites.get(noteId)?.attemptId === attemptId) {
        inFlightWrites.delete(noteId);
      }
      // Keep the coalesced write + local draft intact so nothing is ever lost.
      // Only surface a sync error if we believe we are online; offline waits quietly for reconnect.
      if (isOnline()) {
        console.error('Background note sync failed (kept locally):', err);
        const detail = classifySyncError(err, {
          noteId,
          fallbackMessage: 'Saved on this phone — could not sync yet.',
        });
        if (detail.category === 'permission-denied') {
          permissionDeniedByNote.set(noteId, {
            version: dispatchedVersion,
            manualRetried: Boolean(options?.manual),
          });
        } else if (detail.category === 'connection') {
          recordConnectionBackoff();
        }
        setErrorState(detail);
        recordTrace('sync.error', {
          durationMs: Date.now() - startedAt,
          meta: { category: detail.category, code: detail.code },
        });
      } else {
        setErrorState(null);
      }
      emitQueueChange();
    },
  );

  inFlightWrites.set(noteId, {
    userId,
    version: dispatchedVersion,
    attemptId,
    startedAt,
    promise: trackedPromise,
  });
  emitQueueChange();
  return trackedPromise;
}

/**
 * Local-first coalesced note write:
 * - Always persists the latest payload locally first (succeeds synchronously with no network).
 * - When offline: queues locally without touching Firestore (zero radio churn).
 * - When online: preflights/repairs queued payload and dispatches at most ONE in-flight write
 *   per note without awaiting server ack for UI success.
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
  recordTrace('autosave.enqueue', {
    meta: {
      op: queued.operation,
      version: queued.version,
      online: isOnline(),
      contentBytes: typeof serialized.content === 'string' ? serialized.content.length : 0,
    },
  });
  // A new user edit supersedes prior permission-denied/preflight blocks on this note
  permissionDeniedByNote.delete(noteId);
  lastPreflightViolationsByNote.delete(noteId);
  const ref = doc(db, 'notes', noteId);

  if (isOnline()) {
    void dispatchSingleNoteWrite(userId, noteId);
  } else {
    setErrorState(null);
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

type BoundedRaceResult<T> =
  | { status: 'settled'; value: T }
  | { status: 'timeout' }
  | { status: 'offline' };

async function raceWithTimeoutOrOffline<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<BoundedRaceResult<T>> {
  if (!isOnline()) {
    return { status: 'offline' };
  }
  const safeTimeout = Math.max(0, timeoutMs);

  return await new Promise<BoundedRaceResult<T>>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubNet = subscribeNetworkStatus(() => {
      if (!isOnline()) {
        finish({ status: 'offline' });
      }
    });

    const finish = (res: BoundedRaceResult<T>) => {
      if (done) return;
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubNet();
      resolve(res);
    };

    timer = setTimeout(() => {
      finish({ status: 'timeout' });
    }, safeTimeout);

    promise.then(
      (value) => finish({ status: 'settled', value }),
      () => finish({ status: 'settled', value: undefined as unknown as T }),
    );
  });
}

function areSetsEqual(a: Set<string> | undefined, b: Set<string>): boolean {
  if (!a) return b.size === 0;
  if (a.size !== b.size) return false;
  for (const item of b) {
    if (!a.has(item)) return false;
  }
  return true;
}

/**
 * Flushes all coalesced pending writes AND drives any legacy Firestore-only pending
 * mutations (e.g. pre-1.9.8 writes with `hasPendingWrites: true`) to completion.
 * Strictly single-flight and bounded end-to-end (<= timeoutMs, default 8s) so `isSyncing`
 * can NEVER spin forever even if `enableNetwork`, `setDoc`, or `waitForPendingWrites` hangs.
 * Never blocks editing/saving or deletes queued local data on timeout.
 */
export async function flushPendingWrites(
  userId: string,
  options?: {
    forceEnableNetwork?: boolean;
    timeoutMs?: number;
    manual?: boolean;
    bypassBackoff?: boolean;
  },
): Promise<boolean> {
  if (!userId || !isOnline()) {
    return false;
  }

  // Single-flight guard: never run overlapping flushes or queue duplicate attempts
  if (activeFlushPromise && activeFlushUserId === userId) {
    return activeFlushPromise;
  }

  const isManual = Boolean(options?.manual);

  // Respect error classification before hammering Firestore:
  // 1. Unauthenticated requires re-sign-in, never blind retries
  if (syncErrorDetail?.category === 'unauthenticated') {
    return false;
  }

  // 2. Connection backoff: prevent hammering on flaky Wi-Fi/VPN (bounded exponential backoff).
  //    Automatic flushes always honor backoff after the 1st failure; explicit manual Sync now
  //    allows 1 immediate retry (e.g. after toggling VPN), then enforces backoff on repeated failures.
  const backoffApplies = isManual
    ? consecutiveConnectionFailures >= 2
    : consecutiveConnectionFailures >= 1;
  if (
    !options?.bypassBackoff &&
    backoffApplies &&
    nextRetryAllowedAt !== null &&
    Date.now() < nextRetryAllowedAt &&
    hasPendingForUser(userId)
  ) {
    return false;
  }

  startupFlushAttemptedUsers.add(userId);

  const timeoutMs = options?.timeoutMs ?? FLUSH_SYNC_TIMEOUT_MS;
  const pendingMap = readPendingWrites(userId);
  const noteIds = Object.keys(pendingMap);
  const hasFirestorePending = (firestorePendingByUser.get(userId)?.size ?? 0) > 0;
  const hasInFlight = hasInFlightForUser(userId);

  if (noteIds.length === 0 && !hasFirestorePending && !hasInFlight) {
    if (options?.forceEnableNetwork) {
      await raceWithTimeoutOrOffline(
        setFirestoreNetworkEnabled(true, { force: true }),
        timeoutMs,
      );
    }
    if (syncError !== null || syncErrorDetail !== null) {
      setErrorState(null);
      clearConnectionBackoff();
      emitQueueChange();
    }
    return true;
  }

  // 3. Check whether ALL queued notes are paused by permission-denied / preflight (no legacy FS pending)
  if (noteIds.length > 0 && !hasFirestorePending && !hasInFlight) {
    const anyDispatchable = noteIds.some((noteId) => {
      const entry = pendingMap[noteId];
      if (!entry) return false;
      const permState = permissionDeniedByNote.get(noteId);
      if (permState && permState.version === entry.version) {
        if (!isManual || permState.manualRetried) return false;
      }
      return true;
    });
    if (!anyDispatchable) {
      return false;
    }
  }

  const runFlush = async (): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    const getRemainingMs = () => Math.max(0, deadline - Date.now());

    lastAttemptAt = Date.now();
    isSyncing = true;
    const prevErrorDetail = syncErrorDetail;
    setErrorState(null);
    emitQueueChange();

    try {
      // Run preflight across queued notes BEFORE touching Firestore enableNetwork/setDoc
      let allBlockedByPreflight = noteIds.length > 0 && !hasFirestorePending && !hasInFlight;
      let firstPreflightError: SyncErrorDetail | null = null;
      for (const noteId of noteIds) {
        const entry = pendingMap[noteId];
        if (!entry) continue;
        const preflight = preflightAndRepairQueuedPayload(
          entry.operation,
          entry.payload as SerializedNotePayload & Record<string, unknown>,
        );
        if (preflight.repairs.length > 0) {
          lastPreflightRepairsByNote.set(noteId, preflight.repairs);
          replacePendingWritePayload(userId, noteId, entry.version, preflight.repairedPayload);
        }
        if (!preflight.valid) {
          lastPreflightViolationsByNote.set(noteId, preflight.violations);
          if (!firstPreflightError) {
            firstPreflightError = buildPreflightErrorDetail(noteId, preflight.violations);
          }
        } else {
          lastPreflightViolationsByNote.delete(noteId);
          allBlockedByPreflight = false;
        }
      }

      if (allBlockedByPreflight && firstPreflightError) {
        setErrorState(firstPreflightError);
        return false;
      }

      if (options?.forceEnableNetwork || (noteIds.length === 0 && hasFirestorePending)) {
        const enableRes = await raceWithTimeoutOrOffline(
          setFirestoreNetworkEnabled(true, { force: true }),
          getRemainingMs(),
        );
        if (enableRes.status === 'offline') {
          setErrorState(null);
          return false;
        }
        if (enableRes.status === 'timeout') {
          console.warn(`Firestore enableNetwork timed out after ${timeoutMs}ms while online.`);
          if (isOnline() && hasPendingForUser(userId)) {
            recordConnectionBackoff();
            setErrorState(
              classifySyncError(null, {
                isTimeout: true,
                fallbackMessage: `Firestore enableNetwork timed out after ${timeoutMs}ms.`,
              }),
            );
          }
          return false;
        }
      }

      // Dispatch queued writes AND observe any already-in-flight writes for this user without duplicating setDoc
      const dispatchSet = new Set<Promise<void>>();
      for (const noteId of noteIds) {
        dispatchSet.add(dispatchSingleNoteWrite(userId, noteId, { manual: isManual }));
      }
      for (const info of inFlightWrites.values()) {
        if (info.userId === userId) {
          dispatchSet.add(info.promise);
        }
      }

      if (dispatchSet.size > 0) {
        const dispatchRace = await raceWithTimeoutOrOffline(
          Promise.allSettled(Array.from(dispatchSet)),
          getRemainingMs(),
        );
        if (dispatchRace.status === 'offline') {
          setErrorState(null);
          return false;
        }
        if (dispatchRace.status === 'timeout') {
          // Part C stuck-inFlight recovery: evict timed-out attempts so they NEVER block
          // future Sync now / coalesced follow-up writes forever. Local queue + drafts stay intact.
          for (const [stuckId, info] of Array.from(inFlightWrites.entries())) {
            if (info.userId === userId) {
              inFlightWrites.delete(stuckId);
              stuckInFlightRecoveryCount += 1;
            }
          }
          console.warn(
            `Note write flush timed out after ${timeoutMs}ms while online (marked failed-but-queued for retry).`,
          );
          recordTrace('sync.timeout', {
            durationMs: timeoutMs,
            meta: { phase: 'dispatch', queuedCount: noteIds.length },
          });
          if (isOnline() && hasPendingForUser(userId)) {
            recordConnectionBackoff();
            setErrorState(
              classifySyncError(null, {
                isTimeout: true,
                noteId: noteIds[0],
                fallbackMessage: `Note write flush timed out after ${timeoutMs}ms.`,
              }),
            );
          }
          return false;
        }
      }

      // If dispatch already surfaced a classified error (e.g. permission-denied, preflight, unauthenticated),
      // don't also wait for waitForPendingWrites on a doomed write.
      if (
        syncErrorDetail &&
        (syncErrorDetail.category === 'permission-denied' ||
          syncErrorDetail.category === 'preflight' ||
          syncErrorDetail.category === 'unauthenticated')
      ) {
        return false;
      }

      // Drive any remaining Firestore-level pending writes (including legacy pre-1.9.8 mutations)
      // within the remaining budget of the same overall flush timeout.
      if (isOnline() && hasPendingForUser(userId)) {
        const remainingMs = getRemainingMs();
        if (remainingMs <= 0) {
          recordConnectionBackoff();
          setErrorState(
            classifySyncError(null, {
              isTimeout: true,
              fallbackMessage: `Firestore sync timed out after ${timeoutMs}ms.`,
            }),
          );
          return false;
        }

        const waitRace = await raceWithTimeoutOrOffline(
          waitForFirestoreSyncWithTimeout(remainingMs),
          remainingMs + 50,
        );
        if (waitRace.status === 'offline') {
          setErrorState(null);
          return false;
        }
        if (waitRace.status === 'timeout') {
          if (isOnline() && hasPendingForUser(userId)) {
            recordConnectionBackoff();
            setErrorState(
              classifySyncError(null, {
                isTimeout: true,
                fallbackMessage: `Firestore waitForPendingWrites timed out after ${timeoutMs}ms.`,
              }),
            );
          }
          return false;
        }

        const waitResult = waitRace.value;
        if (waitResult?.status === 'synced') {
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
            setErrorState(null);
            clearConnectionBackoff();
          }
        } else if (waitResult?.status === 'timeout' && isOnline() && hasPendingForUser(userId)) {
          recordConnectionBackoff();
          setErrorState(
            classifySyncError(null, {
              isTimeout: true,
              fallbackMessage: `Firestore waitForPendingWrites timed out after ${remainingMs}ms.`,
            }),
          );
        } else if (waitResult?.status === 'error' && isOnline() && hasPendingForUser(userId)) {
          const detail = classifySyncError(waitResult.error, {
            fallbackMessage: 'Sync failed — tap Sync now to retry.',
          });
          if (detail.category === 'connection') {
            recordConnectionBackoff();
          }
          setErrorState(detail);
        } else if (!syncErrorDetail && prevErrorDetail && hasPendingForUser(userId)) {
          setErrorState(prevErrorDetail);
        }
      }

      return !hasPendingForUser(userId) && !syncError;
    } finally {
      isSyncing = false;
      activeFlushPromise = null;
      activeFlushUserId = null;
      emitQueueChange();
    }
  };

  activeFlushUserId = userId;
  activeFlushPromise = runFlush();
  return activeFlushPromise;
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

  const prevPendingSet = firestorePendingByUser.get(userId);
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

  const pendingChanged = !areSetsEqual(prevPendingSet, pendingSet);
  firestorePendingByUser.set(userId, pendingSet);
  firestoreConfirmedSyncedByUser.set(userId, confirmedSynced);

  let errorChanged = false;
  if (
    (syncError !== null || syncErrorDetail !== null) &&
    pendingSet.size === 0 &&
    Object.keys(readPendingWrites(userId)).length === 0 &&
    !hasInFlightForUser(userId)
  ) {
    setErrorState(null);
    clearConnectionBackoff();
    errorChanged = true;
  }

  // Only emit when pending set or error state actually changed (prevents snapshot render churn)
  if (pendingChanged || errorChanged) {
    recordTrace('sync.reconcile', {
      meta: {
        docCount: docStates.length,
        pendingCount: pendingSet.size,
        changed: true,
      },
    });
    emitQueueChange();
  }

  // If legacy or cached Firestore pending writes appear on startup while online, flush once automatically
  if (pendingSet.size > 0) {
    maybeRunStartupFlush(userId);
  }
}

export function clearNoteLocalSyncState(userId: string, noteId: string): void {
  inFlightWrites.delete(noteId);
  permissionDeniedByNote.delete(noteId);
  lastPreflightRepairsByNote.delete(noteId);
  lastPreflightViolationsByNote.delete(noteId);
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
 * Manual "Sync now": respects error classification (preflight, permission-denied,
 * unauthenticated, connection backoff), forces enableNetwork(db) when retrying,
 * and stays single-flight & bounded.
 */
export async function manualSyncNow(
  userId?: string | null,
  options?: { timeoutMs?: number; bypassBackoff?: boolean },
): Promise<boolean> {
  const targetUid = userId ?? activeUserId;
  if (!isOnline()) return false;
  if (targetUid) {
    return flushPendingWrites(targetUid, {
      forceEnableNetwork: true,
      timeoutMs: options?.timeoutMs,
      manual: true,
      bypassBackoff: options?.bypassBackoff,
    });
  }
  const res = await raceWithTimeoutOrOffline(
    setFirestoreNetworkEnabled(true, { force: true }),
    options?.timeoutMs ?? FLUSH_SYNC_TIMEOUT_MS,
  );
  return res.status === 'settled';
}

/**
 * Returns pending note titles for display inside the Sync Detail Sheet UI.
 * (Titles are shown locally to the signed-in user only; never exported in copied diagnostics.)
 */
export function getPendingNoteSummaries(
  userId?: string | null,
  knownNotes?: ReadonlyArray<Pick<Note, 'docId' | 'title'>>,
): PendingNoteSummary[] {
  const resolvedUid = userId !== undefined ? userId : activeUserId;
  if (!resolvedUid) return [];

  const titleById = new Map<string, string>();
  if (knownNotes) {
    for (const note of knownNotes) {
      if (note.docId && note.title) {
        titleById.set(note.docId, note.title);
      }
    }
  }

  const summaries: PendingNoteSummary[] = [];
  const seen = new Set<string>();
  const queued = readPendingWrites(resolvedUid);

  for (const [noteId, entry] of Object.entries(queued)) {
    seen.add(noteId);
    const title = entry.payload.title?.trim() || titleById.get(noteId) || 'Untitled note';
    summaries.push({
      noteId,
      title,
      operation: entry.operation,
      source: 'queue',
    });
  }

  const fsPending = firestorePendingByUser.get(resolvedUid);
  if (fsPending) {
    for (const noteId of fsPending) {
      if (seen.has(noteId)) continue;
      seen.add(noteId);
      summaries.push({
        noteId,
        title: titleById.get(noteId) || 'Pending note',
        source: 'firestore',
      });
    }
  }

  return summaries;
}

/**
 * Part D safe non-destructive queue replay: clears any stuck inFlight/backoff/permission
 * locks for the user, forces bounded enableNetwork(db), and re-dispatches all queued writes
 * as fresh idempotent setDoc(merge: true) attempts.
 */
export async function replayQueuedWritesNow(
  userId?: string | null,
  options?: { timeoutMs?: number },
): Promise<boolean> {
  const targetUid = userId ?? activeUserId;
  if (!targetUid || !isOnline()) return false;

  for (const [noteId, info] of Array.from(inFlightWrites.entries())) {
    if (info.userId === targetUid) {
      inFlightWrites.delete(noteId);
      stuckInFlightRecoveryCount += 1;
    }
  }
  const queued = readPendingWrites(targetUid);
  for (const noteId of Object.keys(queued)) {
    permissionDeniedByNote.delete(noteId);
  }
  clearConnectionBackoff();
  emitQueueChange();

  return flushPendingWrites(targetUid, {
    forceEnableNetwork: true,
    timeoutMs: options?.timeoutMs,
    manual: true,
    bypassBackoff: true,
  });
}

/**
 * Part D pre-reset backup: before a user-confirmed reset of Firestore's IndexedDB cache,
 * ensures every pending Firestore note is safely preserved in `sanctuary_pending_writes_<uid>`
 * (never stripping/truncating user content and always keeping ESV scriptureContent null).
 */
export function backupPendingNotesBeforeCacheReset(
  userId: string,
  knownNotes?: ReadonlyArray<Note>,
): number {
  if (!userId) return 0;
  const queued = readPendingWrites(userId);
  const fsPending = firestorePendingByUser.get(userId);
  let backedUp = Object.keys(queued).length;

  if (fsPending && fsPending.size > 0 && knownNotes) {
    const byId = new Map<string, Note>();
    for (const note of knownNotes) {
      if (note.docId) byId.set(note.docId, note);
    }
    for (const noteId of fsPending) {
      if (queued[noteId]) continue;
      const note = byId.get(noteId);
      if (!note) continue;
      const serialized = serializeNotePayload({
        title: note.title,
        authorName: note.authorName,
        preacher: note.preacher,
        sermonDate: note.sermonDate,
        seriesTitle: note.seriesTitle,
        isPublic: note.isPublic,
        content: note.content,
        verses: note.verses,
        bibleVersion: note.bibleVersion,
        scriptureContent: note.scriptureContent,
        tags: note.tags,
        imageUrls: note.imageUrls,
        planId: note.planId,
        planDay: note.planDay,
      });
      upsertPendingWrite(userId, noteId, 'update', serialized);
      backedUp += 1;
    }
  }
  return backedUp;
}

/**
 * Refreshes cached auth token expiration metadata (NEVER storing or exposing the token value).
 */
export async function refreshAuthDiagnosticsForSync(): Promise<void> {
  try {
    const currentUser = firebaseMod.auth?.currentUser;
    if (!currentUser) {
      cachedAuthTokenUid = null;
      cachedAuthTokenExpiresAt = null;
      return;
    }
    cachedAuthTokenUid = currentUser.uid;
    if (typeof currentUser.getIdTokenResult === 'function') {
      const result = await currentUser.getIdTokenResult(false);
      cachedAuthTokenExpiresAt = result?.expirationTime ?? null;
    }
  } catch {
    // Non-fatal diagnostic lookup
  }
}

function readAuthDiagnosticsMeta(): {
  hasCurrentUser: boolean;
  uidMatchesActiveSyncUser: boolean | null;
  tokenExpiresAt: string | null;
  tokenExpired: boolean | null;
  providerIds: string[];
} {
  try {
    const currentUser = firebaseMod.auth?.currentUser;
    if (!currentUser) {
      return {
        hasCurrentUser: false,
        uidMatchesActiveSyncUser: activeUserId ? false : null,
        tokenExpiresAt: null,
        tokenExpired: null,
        providerIds: [],
      };
    }
    const expiresAt =
      cachedAuthTokenUid === currentUser.uid ? cachedAuthTokenExpiresAt : null;
    const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
    const tokenExpired = Number.isFinite(expiresMs) ? expiresMs <= Date.now() : null;
    const providerIds = Array.isArray(currentUser.providerData)
      ? currentUser.providerData
          .map((p) => p?.providerId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    return {
      hasCurrentUser: true,
      uidMatchesActiveSyncUser: activeUserId ? currentUser.uid === activeUserId : null,
      tokenExpiresAt: expiresAt,
      tokenExpired,
      providerIds,
    };
  } catch {
    return {
      hasCurrentUser: false,
      uidMatchesActiveSyncUser: null,
      tokenExpiresAt: null,
      tokenExpired: null,
      providerIds: [],
    };
  }
}

function readPersistenceDiagnosticsMeta(): {
  tabManager: string;
  isStandalonePwa: boolean;
  visibilityState: string | null;
  indexedDbAvailable: boolean;
  localStorageAvailable: boolean;
  broadcastChannelAvailable: boolean;
} {
  let tabManager = 'persistentMultipleTabManager';
  let standalone = false;
  try {
    if (typeof firebaseMod.ACTIVE_TAB_MANAGER === 'string') {
      tabManager = firebaseMod.ACTIVE_TAB_MANAGER;
    }
  } catch {
    // Partial firebase mock in unit tests
  }
  try {
    if (typeof firebaseMod.isStandalonePwa === 'function') {
      standalone = firebaseMod.isStandalonePwa();
    }
  } catch {
    // Partial firebase mock in unit tests
  }
  return {
    tabManager,
    isStandalonePwa: standalone,
    visibilityState: typeof document !== 'undefined' ? document.visibilityState : null,
    indexedDbAvailable: typeof indexedDB !== 'undefined',
    localStorageAvailable: typeof window !== 'undefined' && Boolean(window.localStorage),
    broadcastChannelAvailable: typeof BroadcastChannel !== 'undefined',
  };
}

/**
 * Builds a copy-safe diagnostics payload containing ONLY metadata, sizes/counts,
 * app version, online state, network transitions, auth presence/expiry (no token),
 * tab/persistence metadata, error code/message, and queue metadata.
 * STRICT GUARANTEE: NEVER includes note content, scripture text, auth tokens, or note titles.
 */
export function buildSyncDiagnosticsText(
  userId?: string | null,
  appVersion?: string,
): string {
  const resolvedUid = userId !== undefined ? userId : activeUserId;
  const queuedMap = resolvedUid ? readPendingWrites(resolvedUid) : {};
  const fsPendingIds = resolvedUid
    ? Array.from(firestorePendingByUser.get(resolvedUid) ?? [])
    : [];

  const queuedEntries = Object.values(queuedMap).map((entry) => {
    const preflight = preflightAndRepairQueuedPayload(
      entry.operation,
      entry.payload as SerializedNotePayload & Record<string, unknown>,
    );
    const inFlightInfo = inFlightWrites.get(entry.noteId);
    return {
      noteId: entry.noteId,
      operation: entry.operation,
      version: entry.version,
      queuedAt: new Date(entry.queuedAt).toISOString(),
      inFlight: Boolean(inFlightInfo),
      inFlightAgeMs: inFlightInfo ? Math.max(0, Date.now() - inFlightInfo.startedAt) : null,
      permissionPaused: Boolean(
        permissionDeniedByNote.get(entry.noteId)?.version === entry.version,
      ),
      payloadMeta: summarizePayloadForDiagnostics(
        entry.payload as SerializedNotePayload & Record<string, unknown>,
      ),
      repairs: lastPreflightRepairsByNote.get(entry.noteId) ?? preflight.repairs,
      violations: (lastPreflightViolationsByNote.get(entry.noteId) ?? preflight.violations).map(
        (v) => ({ field: v.field, rule: v.rule }),
      ),
    };
  });

  const resolvedVersion =
    appVersion ||
    (typeof import.meta !== 'undefined' &&
      (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_APP_VERSION) ||
    'unknown';

  const report = {
    appVersion: resolvedVersion,
    capturedAt: new Date().toISOString(),
    isOnline: isOnline(),
    navigatorOnLine: typeof navigator !== 'undefined' ? navigator.onLine : null,
    isSyncing,
    lastAttemptAt: lastAttemptAt ? new Date(lastAttemptAt).toISOString() : null,
    nextRetryAllowedAt: nextRetryAllowedAt ? new Date(nextRetryAllowedAt).toISOString() : null,
    consecutiveConnectionFailures,
    stuckInFlightRecoveryCount,
    network: getNetworkDiagnostics(),
    auth: readAuthDiagnosticsMeta(),
    persistence: readPersistenceDiagnosticsMeta(),
    error: syncErrorDetail
      ? {
          category: syncErrorDetail.category,
          code: syncErrorDetail.code,
          message: syncErrorDetail.message,
          noteId: syncErrorDetail.noteId ?? null,
          occurredAt: new Date(syncErrorDetail.occurredAt).toISOString(),
          violations: syncErrorDetail.violations?.map((v) => ({
            field: v.field,
            rule: v.rule,
          })),
        }
      : null,
    firestorePending: {
      hasPendingWrites: fsPendingIds.length > 0,
      count: fsPendingIds.length,
      noteIds: fsPendingIds,
    },
    queuedWritesCount: queuedEntries.length,
    queuedWrites: queuedEntries,
    traceCount: getTraceEvents().length,
    traces: getTraceEvents(),
  };

  return JSON.stringify(report, null, 2);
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
  syncErrorDetail: null,
  lastAttemptAt: null,
  nextRetryAllowedAt: null,
};
const syncSnapshotCacheByUid = new Map<
  string,
  { revKey: string; semanticKey: string; snapshot: SyncStatusState }
>();

function getSyncStatusSnapshot(userId?: string | null): SyncStatusState {
  const resolvedUid = userId !== undefined ? userId : activeUserId;
  const cacheBucket = resolvedUid ?? '__anon__';
  const online = isOnline();
  const revKey = `${online}|${queueRevision}|${getPendingWritesRevision()}`;
  const cached = syncSnapshotCacheByUid.get(cacheBucket);
  if (cached && cached.revKey === revKey) {
    return cached.snapshot;
  }

  const pendingNoteIds = getPendingNoteIdsForUser(resolvedUid);
  const sortedIds =
    pendingNoteIds.size > 0 ? Array.from(pendingNoteIds).sort().join(',') : '';
  const detailKey = syncErrorDetail
    ? `${syncErrorDetail.category}|${syncErrorDetail.code}|${syncErrorDetail.occurredAt}`
    : '';
  const semanticKey = `${online}|${isSyncing}|${syncError ?? ''}|${detailKey}|${lastAttemptAt ?? ''}|${nextRetryAllowedAt ?? ''}|${sortedIds}`;
  if (cached && cached.semanticKey === semanticKey) {
    cached.revKey = revKey;
    return cached.snapshot;
  }

  const snapshot: SyncStatusState = {
    isOnline: online,
    pendingCount: pendingNoteIds.size,
    pendingNoteIds: pendingNoteIds.size > 0 ? pendingNoteIds : EMPTY_PENDING_SET,
    isSyncing,
    syncError,
    syncErrorDetail,
    lastAttemptAt,
    nextRetryAllowedAt,
  };
  syncSnapshotCacheByUid.set(cacheBucket, { revKey, semanticKey, snapshot });
  return snapshot;
}

export interface NoteSyncStatusState {
  isOnline: boolean;
  isPending: boolean;
  isSyncing: boolean;
  syncError: string | null;
  syncErrorDetail: SyncErrorDetail | null;
  lastAttemptAt: number | null;
  nextRetryAllowedAt: number | null;
}

const DEFAULT_NOTE_SYNC_SNAPSHOT: NoteSyncStatusState = {
  isOnline: true,
  isPending: false,
  isSyncing: false,
  syncError: null,
  syncErrorDetail: null,
  lastAttemptAt: null,
  nextRetryAllowedAt: null,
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
  const effectiveDetail = isPending || !noteId ? syncErrorDetail : null;
  const detailKey = effectiveDetail
    ? `${effectiveDetail.category}|${effectiveDetail.code}|${effectiveDetail.occurredAt}`
    : '';
  const key = `${online}|${isPending}|${isSyncing}|${effectiveError ?? ''}|${detailKey}|${lastAttemptAt ?? ''}|${nextRetryAllowedAt ?? ''}`;
  const cached = noteSyncSnapshotCache.get(cacheBucket);
  if (cached && cached.key === key) {
    return cached.snapshot;
  }
  const snapshot: NoteSyncStatusState = {
    isOnline: online,
    isPending,
    isSyncing,
    syncError: effectiveError,
    syncErrorDetail: effectiveDetail,
    lastAttemptAt,
    nextRetryAllowedAt,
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
  permissionDeniedByNote.clear();
  lastPreflightRepairsByNote.clear();
  lastPreflightViolationsByNote.clear();
  activeUserId = null;
  isSyncing = false;
  syncError = null;
  syncErrorDetail = null;
  lastAttemptAt = null;
  consecutiveConnectionFailures = 0;
  nextRetryAllowedAt = null;
  nextAttemptId = 1;
  stuckInFlightRecoveryCount = 0;
  cachedAuthTokenExpiresAt = null;
  cachedAuthTokenUid = null;
  activeFlushPromise = null;
  activeFlushUserId = null;
  if (reconnectUnsubscribe) {
    reconnectUnsubscribe();
    reconnectUnsubscribe = null;
  }
  syncSnapshotCacheByUid.clear();
  noteSyncSnapshotCache.clear();
  resetDraftStorageCacheForTests();
  emitQueueChange();
}
