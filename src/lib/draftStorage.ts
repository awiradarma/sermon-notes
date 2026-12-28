import type { Note } from './types';

export const DRAFT_KEY_PREFIX = 'sanctuary_draft_';
export const ACTIVE_NEW_DRAFT_PREFIX = 'sanctuary_active_new_draft_';
export const PENDING_WRITES_PREFIX = 'sanctuary_pending_writes_';

/**
 * Local-first editor draft persisted independently of Firestore.
 * Intentionally excludes scripture HTML so ESV text is never stored locally.
 */
export interface EditorDraft {
  noteId: string;
  userId: string;
  isNewNote: boolean;
  composerKind?: 'sermon' | 'reflection';
  title: string;
  preacher: string;
  sermonDate: string; // YYYY-MM-DD
  seriesTitle: string;
  versesText: string;
  tags: string[];
  content: string;
  isPublic: boolean;
  planId?: string;
  planDay?: number;
  bibleVersion?: string | null;
  savedLocallyAt: number;
  hasSubmittedSave?: boolean;
}

export interface SerializedNotePayload {
  title?: string;
  authorName?: string;
  preacher?: string;
  sermonDate?: string; // ISO string
  seriesTitle?: string;
  isPublic?: boolean;
  content?: string;
  verses?: string[];
  scriptureContent?: string | null;
  bibleVersion?: string | null;
  tags?: string[];
  imageUrls?: string[];
  planId?: string;
  planDay?: number;
}

export interface QueuedNoteWrite {
  noteId: string;
  userId: string;
  operation: 'add' | 'update';
  payload: SerializedNotePayload;
  queuedAt: number;
  version: number;
}

// Separate listener sets so in-progress draft typing NEVER triggers
// App-wide useNotes() or SyncIndicator re-renders (only pendingWrites changes do).
const draftListeners = new Set<() => void>();
const pendingWritesListeners = new Set<() => void>();
let draftRevision = 0;
let pendingWritesRevision = 0;

// In-memory fingerprint cache to skip redundant synchronous localStorage.setItem writes
const lastPersistedDraftFingerprints = new Map<string, string>();

function notifyListeners(set: Set<() => void>): void {
  set.forEach((listener) => {
    try {
      listener();
    } catch {
      // Never let one subscriber break others
    }
  });
}

function emitDraftChange(): void {
  draftRevision += 1;
  notifyListeners(draftListeners);
}

function emitPendingWritesChange(): void {
  pendingWritesRevision += 1;
  notifyListeners(pendingWritesListeners);
}

export function subscribeDraftStorage(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}

export function getDraftStorageRevision(): number {
  return draftRevision;
}

export function subscribePendingWrites(listener: () => void): () => void {
  pendingWritesListeners.add(listener);
  return () => {
    pendingWritesListeners.delete(listener);
  };
}

export function getPendingWritesRevision(): number {
  return pendingWritesRevision;
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function draftStorageKey(userId: string, noteId: string): string {
  return `${DRAFT_KEY_PREFIX}${userId}_${noteId}`;
}

function activeNewDraftKey(userId: string): string {
  return `${ACTIVE_NEW_DRAFT_PREFIX}${userId}`;
}

function pendingWritesKey(userId: string): string {
  return `${PENDING_WRITES_PREFIX}${userId}`;
}

function stripEsvFromPayload(payload: SerializedNotePayload): SerializedNotePayload {
  const version = typeof payload.bibleVersion === 'string' ? payload.bibleVersion.trim().toUpperCase() : '';
  if (version === 'ESV' || !version) {
    if ('scriptureContent' in payload && version === 'ESV') {
      return { ...payload, scriptureContent: null };
    }
  }
  return payload;
}

function buildDraftFingerprint(draft: Omit<EditorDraft, 'savedLocallyAt'>): string {
  return JSON.stringify([
    draft.noteId,
    draft.userId,
    draft.isNewNote,
    draft.composerKind ?? '',
    draft.title,
    draft.preacher,
    draft.sermonDate,
    draft.seriesTitle,
    draft.versesText,
    draft.tags,
    draft.content,
    draft.isPublic,
    draft.planId ?? '',
    draft.planDay ?? null,
    draft.bibleVersion ?? null,
    Boolean(draft.hasSubmittedSave),
  ]);
}

function formatNoteDateIso(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

function normalizeHtmlForComparison(html: string): string {
  const trimmed = (html || '').trim();
  if (trimmed === '<p></p>' || trimmed === '<p><br></p>') return '';
  return trimmed;
}

/**
 * Returns true if a local EditorDraft genuinely differs from a synced Firestore Note.
 * Used to surface clear "Unsaved changes on this phone" status without silently swapping content.
 */
export function doesDraftDifferFromNote(draft: EditorDraft, note: Note): boolean {
  if ((draft.title || '') !== (note.title || '')) return true;
  if ((draft.preacher || '') !== (note.preacher || '')) return true;
  if ((draft.seriesTitle || '') !== (note.seriesTitle || '')) return true;
  if (Boolean(draft.isPublic) !== Boolean(note.isPublic)) return true;

  const noteDateIso = formatNoteDateIso(note.sermonDate);
  if (noteDateIso && draft.sermonDate && draft.sermonDate !== noteDateIso) return true;

  const draftVerses = (draft.versesText || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const noteVerses = (note.verses || []).map((v) => v.trim()).filter(Boolean);
  if (draftVerses.length !== noteVerses.length || draftVerses.some((v, i) => v !== noteVerses[i])) {
    return true;
  }

  const draftTags = Array.isArray(draft.tags) ? draft.tags : [];
  const noteTags = Array.isArray(note.tags) ? note.tags : [];
  if (draftTags.length !== noteTags.length || draftTags.some((t, i) => t !== noteTags[i])) {
    return true;
  }

  if (normalizeHtmlForComparison(draft.content) !== normalizeHtmlForComparison(note.content)) {
    return true;
  }

  return false;
}

export function saveEditorDraft(draft: EditorDraft): boolean {
  const storage = getStorage();
  if (!storage || !draft.userId || !draft.noteId) return false;
  try {
    const cleanDraft: EditorDraft = {
      noteId: draft.noteId,
      userId: draft.userId,
      isNewNote: draft.isNewNote,
      composerKind: draft.composerKind,
      title: draft.title,
      preacher: draft.preacher,
      sermonDate: draft.sermonDate,
      seriesTitle: draft.seriesTitle,
      versesText: draft.versesText,
      tags: Array.isArray(draft.tags) ? [...draft.tags] : [],
      content: draft.content,
      isPublic: Boolean(draft.isPublic),
      ...(draft.planId ? { planId: draft.planId } : {}),
      ...(draft.planDay != null ? { planDay: draft.planDay } : {}),
      ...(draft.bibleVersion !== undefined ? { bibleVersion: draft.bibleVersion } : {}),
      savedLocallyAt: draft.savedLocallyAt || Date.now(),
      hasSubmittedSave: Boolean(draft.hasSubmittedSave),
    };

    const storageKey = draftStorageKey(draft.userId, draft.noteId);
    const fingerprint = buildDraftFingerprint(cleanDraft);

    // Skip synchronous localStorage write when identical draft is already persisted
    if (
      lastPersistedDraftFingerprints.get(storageKey) === fingerprint &&
      storage.getItem(storageKey) !== null
    ) {
      return false;
    }

    storage.setItem(storageKey, JSON.stringify(cleanDraft));
    lastPersistedDraftFingerprints.set(storageKey, fingerprint);

    if (cleanDraft.isNewNote && !cleanDraft.hasSubmittedSave) {
      storage.setItem(activeNewDraftKey(draft.userId), cleanDraft.noteId);
    } else if (cleanDraft.hasSubmittedSave) {
      const currentActive = storage.getItem(activeNewDraftKey(draft.userId));
      if (currentActive === cleanDraft.noteId) {
        storage.removeItem(activeNewDraftKey(draft.userId));
      }
    }
    emitDraftChange();
    return true;
  } catch {
    return false;
  }
}

export function loadEditorDraft(userId: string, noteId: string): EditorDraft | null {
  const storage = getStorage();
  if (!storage || !userId || !noteId) return null;
  try {
    const raw = storage.getItem(draftStorageKey(userId, noteId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EditorDraft;
    if (!parsed || parsed.noteId !== noteId || parsed.userId !== userId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function loadActiveNewDraft(userId: string): EditorDraft | null {
  const storage = getStorage();
  if (!storage || !userId) return null;
  try {
    const noteId = storage.getItem(activeNewDraftKey(userId));
    if (!noteId) return null;
    const draft = loadEditorDraft(userId, noteId);
    if (!draft) {
      storage.removeItem(activeNewDraftKey(userId));
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

export function clearActiveNewDraftPointer(userId: string, expectedNoteId?: string): void {
  const storage = getStorage();
  if (!storage || !userId) return;
  try {
    const key = activeNewDraftKey(userId);
    const current = storage.getItem(key);
    if (!current) return;
    if (!expectedNoteId || current === expectedNoteId) {
      storage.removeItem(key);
      emitDraftChange();
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearEditorDraft(userId: string, noteId: string): boolean {
  const storage = getStorage();
  if (!storage || !userId || !noteId) return false;
  try {
    const key = draftStorageKey(userId, noteId);
    lastPersistedDraftFingerprints.delete(key);
    const existed = storage.getItem(key) !== null;
    if (existed) {
      storage.removeItem(key);
    }
    const activeKey = activeNewDraftKey(userId);
    const activeId = storage.getItem(activeKey);
    let activeRemoved = false;
    if (activeId === noteId) {
      storage.removeItem(activeKey);
      activeRemoved = true;
    }
    if (existed || activeRemoved) {
      emitDraftChange();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function listEditorDrafts(userId: string): EditorDraft[] {
  const storage = getStorage();
  if (!storage || !userId) return [];
  const prefix = `${DRAFT_KEY_PREFIX}${userId}_`;
  const drafts: EditorDraft[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as EditorDraft;
        if (parsed && parsed.userId === userId && parsed.noteId) {
          drafts.push(parsed);
        }
      } catch {
        // Ignore malformed entry
      }
    }
  } catch {
    return [];
  }
  return drafts.sort((a, b) => (b.savedLocallyAt || 0) - (a.savedLocallyAt || 0));
}

export function readPendingWrites(userId: string): Record<string, QueuedNoteWrite> {
  const storage = getStorage();
  if (!storage || !userId) return {};
  try {
    const raw = storage.getItem(pendingWritesKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, QueuedNoteWrite>;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed;
  } catch {
    return {};
  }
}

function writePendingWritesMap(userId: string, map: Record<string, QueuedNoteWrite>): void {
  const storage = getStorage();
  if (!storage || !userId) return;
  try {
    if (Object.keys(map).length === 0) {
      storage.removeItem(pendingWritesKey(userId));
    } else {
      storage.setItem(pendingWritesKey(userId), JSON.stringify(map));
    }
    emitPendingWritesChange();
  } catch {
    // Ignore quota/storage errors
  }
}

export function upsertPendingWrite(
  userId: string,
  noteId: string,
  operation: 'add' | 'update',
  payload: SerializedNotePayload,
): QueuedNoteWrite {
  const current = readPendingWrites(userId);
  const existing = current[noteId];
  const sanitizedPayload = stripEsvFromPayload(payload);

  // Preserve 'add' when coalescing subsequent updates onto an unsynced new note
  const nextOperation: 'add' | 'update' =
    existing?.operation === 'add' ? 'add' : operation;
  const mergedPayload: SerializedNotePayload = existing
    ? { ...existing.payload, ...sanitizedPayload }
    : sanitizedPayload;

  const entry: QueuedNoteWrite = {
    noteId,
    userId,
    operation: nextOperation,
    payload: stripEsvFromPayload(mergedPayload),
    queuedAt: Date.now(),
    version: (existing?.version ?? 0) + 1,
  };

  current[noteId] = entry;
  writePendingWritesMap(userId, current);
  return entry;
}

/**
 * Persists a safe, lossless preflight repair onto the queued payload ONLY
 * (never alters local editor drafts and preserves the entry's version).
 */
export function replacePendingWritePayload(
  userId: string,
  noteId: string,
  expectedVersion: number,
  repairedPayload: SerializedNotePayload,
): boolean {
  const current = readPendingWrites(userId);
  const existing = current[noteId];
  if (!existing || existing.version !== expectedVersion) {
    return false;
  }
  current[noteId] = {
    ...existing,
    payload: stripEsvFromPayload(repairedPayload),
  };
  writePendingWritesMap(userId, current);
  return true;
}

export function removePendingWrite(
  userId: string,
  noteId: string,
  expectedVersion?: number,
): boolean {
  const current = readPendingWrites(userId);
  const existing = current[noteId];
  if (!existing) return false;
  if (expectedVersion !== undefined && existing.version > expectedVersion) {
    return false;
  }
  delete current[noteId];
  writePendingWritesMap(userId, current);
  return true;
}

export function hasPendingWrite(userId: string, noteId: string): boolean {
  const current = readPendingWrites(userId);
  return Boolean(current[noteId]);
}

export function resetDraftStorageCacheForTests(): void {
  lastPersistedDraftFingerprints.clear();
}

function parseSafeDate(value?: string | Date | null, fallbackMs?: number): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(fallbackMs ?? Date.now());
}

/**
 * Merges Firestore notes with locally queued pending writes so notes saved
 * offline remain visible immediately and across cold restarts until synced.
 */
export function mergeNotesWithPendingWrites(
  userId: string | null | undefined,
  firestoreNotes: Note[],
): Note[] {
  if (!userId) return firestoreNotes;
  const pendingMap = readPendingWrites(userId);
  const pendingEntries = Object.values(pendingMap);
  if (pendingEntries.length === 0) return firestoreNotes;

  const byId = new Map<string, Note>();
  for (const note of firestoreNotes) {
    if (note.docId) {
      byId.set(note.docId, note);
    }
  }

  for (const entry of pendingEntries) {
    const existing = byId.get(entry.noteId);
    const p = entry.payload;
    if (existing) {
      byId.set(entry.noteId, {
        ...existing,
        ...(p.title !== undefined ? { title: p.title } : {}),
        ...(p.authorName !== undefined ? { authorName: p.authorName } : {}),
        ...(p.preacher !== undefined ? { preacher: p.preacher } : {}),
        ...(p.sermonDate !== undefined
          ? { sermonDate: parseSafeDate(p.sermonDate, existing.sermonDate.getTime()) }
          : {}),
        ...(p.seriesTitle !== undefined ? { seriesTitle: p.seriesTitle } : {}),
        ...(p.isPublic !== undefined ? { isPublic: p.isPublic } : {}),
        ...(p.content !== undefined ? { content: p.content } : {}),
        ...(p.verses !== undefined ? { verses: p.verses } : {}),
        ...(p.scriptureContent !== undefined ? { scriptureContent: p.scriptureContent } : {}),
        ...(p.bibleVersion !== undefined ? { bibleVersion: p.bibleVersion } : {}),
        ...(p.tags !== undefined ? { tags: p.tags } : {}),
        ...(p.imageUrls !== undefined ? { imageUrls: p.imageUrls } : {}),
        ...(p.planId !== undefined ? { planId: p.planId } : {}),
        ...(p.planDay !== undefined ? { planDay: p.planDay } : {}),
        updatedAt: new Date(entry.queuedAt),
      });
    } else if (p.title !== undefined || p.content !== undefined) {
      byId.set(entry.noteId, {
        docId: entry.noteId,
        userId: entry.userId,
        ...(p.authorName ? { authorName: p.authorName } : {}),
        title: p.title ?? '',
        preacher: p.preacher ?? '',
        sermonDate: parseSafeDate(p.sermonDate, entry.queuedAt),
        seriesTitle: p.seriesTitle ?? '',
        verses: Array.isArray(p.verses) ? p.verses : [],
        tags: Array.isArray(p.tags) ? p.tags : [],
        content: p.content ?? '',
        scriptureContent: p.scriptureContent ?? null,
        bibleVersion: p.bibleVersion ?? null,
        isPublic: Boolean(p.isPublic),
        heartCount: 0,
        imageUrls: Array.isArray(p.imageUrls) ? p.imageUrls : [],
        updatedAt: new Date(entry.queuedAt),
        ...(p.planId ? { planId: p.planId } : {}),
        ...(p.planDay != null ? { planDay: p.planDay } : {}),
      });
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => b.sermonDate.getTime() - a.sermonDate.getTime(),
  );
}
