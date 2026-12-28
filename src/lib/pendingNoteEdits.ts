import type { Note } from './types';

export const PENDING_NOTE_EDITS_PREFIX = 'sanctuary_pending_note_edits_';
type StoredNote = Omit<Note, 'sermonDate' | 'updatedAt'> & { sermonDateMs: number; updatedAtMs: number };
export interface PendingNoteEdit { docId: string; isCreate: boolean; fields: Record<string, unknown>; note: StoredNote }

const cache = new Map<string, Map<string, PendingNoteEdit>>();
const keyFor = (uid: string) => `${PENDING_NOTE_EDITS_PREFIX}${uid}`;
const isEsv = (v: unknown) => typeof v === 'string' && v.trim().toUpperCase() === 'ESV';

function load(uid: string): Map<string, PendingNoteEdit> {
  const hit = cache.get(uid);
  if (hit) return hit;
  const map = new Map<string, PendingNoteEdit>();
  try {
    const arr = typeof window !== 'undefined' ? JSON.parse(window.localStorage.getItem(keyFor(uid)) || 'null') : null;
    if (Array.isArray(arr)) arr.forEach((e) => e?.docId && e.note && map.set(e.docId, e));
  } catch { /* ignore storage errors */ }
  cache.set(uid, map);
  return map;
}

function save(uid: string, map: Map<string, PendingNoteEdit>): void {
  try {
    if (typeof window === 'undefined') return;
    if (map.size === 0) window.localStorage.removeItem(keyFor(uid));
    else window.localStorage.setItem(keyFor(uid), JSON.stringify(Array.from(map.values())));
  } catch { /* ignore storage errors */ }
}

const toNote = ({ sermonDateMs, updatedAtMs, ...rest }: StoredNote): Note => ({
  ...rest,
  scriptureContent: isEsv(rest.bibleVersion) ? null : (rest.scriptureContent ?? null),
  sermonDate: new Date(sermonDateMs),
  updatedAt: new Date(updatedAtMs),
});

export function recordPendingNoteEdit(uid: string, docId: string, updates: Partial<Note>, baseNote: Note | undefined, isCreate: boolean): Note {
  const map = load(uid), prev = map.get(docId), now = Date.now(), base = prev ? toNote(prev.note) : baseNote;
  const bibleVersion = updates.bibleVersion !== undefined ? updates.bibleVersion : (base?.bibleVersion ?? null);
  const esv = isEsv(bibleVersion);
  const fields: Record<string, unknown> = { ...(prev?.fields ?? {}) };
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) fields[k === 'sermonDate' && v instanceof Date ? 'sermonDateMs' : k] = k === 'sermonDate' && v instanceof Date ? v.getTime() : v;
  }
  if (esv) fields.scriptureContent = null;
  const { sermonDate, updatedAt: _u, ...mergedBase } = { title: '', preacher: '', verses: [], tags: [], content: '', isPublic: false, heartCount: 0, imageUrls: [], ...base, ...updates };
  void _u;
  const note: StoredNote = { ...mergedBase, docId, userId: uid, bibleVersion, heartCount: base?.heartCount ?? 0, scriptureContent: esv ? null : (mergedBase.scriptureContent ?? null), sermonDateMs: sermonDate instanceof Date ? sermonDate.getTime() : now, updatedAtMs: now };
  map.set(docId, { docId, isCreate: Boolean(prev?.isCreate || isCreate), fields, note });
  save(uid, map);
  return toNote(note);
}

export const clearPendingNoteEdit = (uid: string, docId: string): boolean => { const m = load(uid); if (!m.delete(docId)) return false; save(uid, m); return true; };
export const getPendingNoteEdits = (uid: string): PendingNoteEdit[] => Array.from(load(uid).values());
export const hasPendingNoteEdits = (uid: string): boolean => load(uid).size > 0;
export const hasPendingNoteEdit = (uid: string, docId: string): boolean => load(uid).has(docId);
export const resetPendingNoteEditsMemory = (): void => { cache.clear(); };

export function applyPendingEditsToNotes(uid: string, baseNotes: Note[]): Note[] {
  const map = load(uid);
  if (map.size === 0) return baseNotes;
  const seen = new Set<string>();
  const out = baseNotes.map((n) => {
    const e = n.docId ? map.get(n.docId) : undefined;
    if (!e) return n;
    seen.add(e.docId);
    const p = toNote(e.note);
    return e.isCreate ? p : { ...n, ...p, heartCount: n.heartCount };
  });
  let added = false;
  map.forEach((e) => { if (!seen.has(e.docId)) { out.push(toNote(e.note)); added = true; } });
  if (added) out.sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime());
  return out;
}

export function reconcileServerSnapshot(
  uid: string, mapped: Note[], snapshot: { metadata?: { hasPendingWrites?: boolean }; docs: Array<{ id: string; metadata?: { hasPendingWrites?: boolean } }> },
  inSessionWriteDocs: Set<string>, sawPendingSnapDocs: Set<string>,
): boolean {
  const byId = new Map(mapped.map((n) => [n.docId, n]));
  let cleared = false;
  for (const e of getPendingNoteEdits(uid)) {
    const docPending = Boolean(snapshot.metadata?.hasPendingWrites || snapshot.docs.find((d) => d.id === e.docId)?.metadata?.hasPendingWrites);
    const serverDoc = byId.get(e.docId);
    const matches = Boolean(serverDoc && (['title', 'content', 'preacher', 'seriesTitle', 'isPublic', 'verses', 'tags'] as const).every((k) => {
      if (e.fields[k] === undefined) return true;
      const nv = k === 'seriesTitle' ? (serverDoc.seriesTitle ?? '') : serverDoc[k];
      return Array.isArray(e.fields[k]) ? JSON.stringify(nv) === JSON.stringify(e.fields[k]) : nv === e.fields[k];
    }));
    if (!docPending && (matches || (inSessionWriteDocs.has(e.docId) && sawPendingSnapDocs.has(e.docId)))) {
      cleared = clearPendingNoteEdit(uid, e.docId) || cleared;
      inSessionWriteDocs.delete(e.docId); sawPendingSnapDocs.delete(e.docId);
    }
  }
  return cleared;
}
