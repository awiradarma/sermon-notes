import type { Note } from './types';

export const OFFLINE_EDITS_PREFIX = 'sanctuary_offline_edits_v2_';
export const LEGACY_PENDING_EDITS_PREFIX = 'sanctuary_pending_note_edits_';
type StoredNote = Omit<Note, 'sermonDate' | 'updatedAt'> & { sermonDateMs: number; updatedAtMs: number };
export interface OfflineNoteEdit { docId: string; isCreate: boolean; fields: Record<string, unknown>; note: StoredNote }

const cache = new Map<string, Map<string, OfflineNoteEdit>>();
const keyFor = (uid: string) => `${OFFLINE_EDITS_PREFIX}${uid}`;
const legacyKeyFor = (uid: string) => `${LEGACY_PENDING_EDITS_PREFIX}${uid}`;
const isEsv = (v: unknown) => typeof v === 'string' && v.trim().toUpperCase() === 'ESV';
const toNote = ({ sermonDateMs, updatedAtMs, ...rest }: StoredNote): Note => ({
  ...rest, scriptureContent: isEsv(rest.bibleVersion) ? null : (rest.scriptureContent ?? null),
  sermonDate: new Date(sermonDateMs), updatedAt: new Date(updatedAtMs),
});
const stripUndef = (obj: Record<string, unknown>) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
const save = (uid: string, map: Map<string, OfflineNoteEdit>) => {
  try { if (typeof window !== 'undefined') { if (map.size === 0) window.localStorage.removeItem(keyFor(uid)); else window.localStorage.setItem(keyFor(uid), JSON.stringify(Array.from(map.values()))); } } catch { /* ignore */ }
};

function sanitize(uid: string, raw: unknown): OfflineNoteEdit | null {
  const e = raw && typeof raw === 'object' ? (raw as Partial<OfflineNoteEdit>) : null;
  const n = e?.note && typeof e.note === 'object' ? (e.note as Partial<StoredNote>) : null;
  if (!e || typeof e.docId !== 'string' || !e.docId.trim() || !n || typeof n.title !== 'string' || !n.title.trim()) return null;
  const bibleVersion = typeof n.bibleVersion === 'string' ? n.bibleVersion : null, esv = isEsv(bibleVersion), now = Date.now();
  const fields: Record<string, unknown> = e.fields && typeof e.fields === 'object' ? { ...e.fields } : {};
  if (esv) fields.scriptureContent = null;
  return {
    docId: e.docId, isCreate: Boolean(e.isCreate), fields,
    note: {
      preacher: '', content: '', isPublic: false, heartCount: 0, ...n, docId: e.docId, userId: uid, title: n.title, bibleVersion,
      scriptureContent: esv ? null : (n.scriptureContent ?? null), verses: Array.isArray(n.verses) ? n.verses : [], tags: Array.isArray(n.tags) ? n.tags : [],
      imageUrls: Array.isArray(n.imageUrls) ? n.imageUrls : [], sermonDateMs: typeof n.sermonDateMs === 'number' ? n.sermonDateMs : now, updatedAtMs: typeof n.updatedAtMs === 'number' ? n.updatedAtMs : now,
    },
  };
}

function load(uid: string): Map<string, OfflineNoteEdit> {
  const hit = cache.get(uid);
  if (hit) return hit;
  const map = new Map<string, OfflineNoteEdit>();
  if (typeof window !== 'undefined') {
    const read = (k: string) => { try { const a = JSON.parse(window.localStorage.getItem(k) || 'null'); return Array.isArray(a) ? a : []; } catch { return []; } };
    for (const r of read(keyFor(uid))) { const e = sanitize(uid, r); if (e) map.set(e.docId, e); }
    if (window.localStorage.getItem(legacyKeyFor(uid)) !== null) {
      for (const r of read(legacyKeyFor(uid))) { const e = sanitize(uid, r); if (e && !map.has(e.docId)) map.set(e.docId, e); }
      try { window.localStorage.removeItem(legacyKeyFor(uid)); } catch { /* ignore */ }
      save(uid, map);
    }
  }
  cache.set(uid, map);
  return map;
}

export function recordOfflineEdit(uid: string, docId: string, updates: Partial<Note>, baseNote: Note | undefined, isCreate: boolean): Note {
  const map = load(uid), prev = map.get(docId), now = Date.now(), base = prev ? toNote(prev.note) : baseNote;
  const bibleVersion = updates.bibleVersion !== undefined ? updates.bibleVersion : (base?.bibleVersion ?? null), esv = isEsv(bibleVersion);
  const fields: Record<string, unknown> = { ...(prev?.fields ?? {}) };
  for (const [k, v] of Object.entries(updates)) if (v !== undefined) fields[k === 'sermonDate' && v instanceof Date ? 'sermonDateMs' : k] = k === 'sermonDate' && v instanceof Date ? v.getTime() : v;
  if (esv) fields.scriptureContent = null;
  const { sermonDate, updatedAt: _u, ...merged } = { title: '', preacher: '', verses: [], tags: [], content: '', isPublic: false, heartCount: 0, imageUrls: [], ...base, ...updates };
  void _u;
  const note: StoredNote = { ...merged, docId, userId: uid, bibleVersion, heartCount: base?.heartCount ?? 0, scriptureContent: esv ? null : (merged.scriptureContent ?? null), sermonDateMs: sermonDate instanceof Date ? sermonDate.getTime() : now, updatedAtMs: now };
  map.set(docId, { docId, isCreate: Boolean(prev?.isCreate || isCreate), fields, note });
  save(uid, map);
  return toNote(note);
}

export const clearOfflineEdit = (uid: string, docId: string): boolean => { const m = load(uid); if (!m.delete(docId)) return false; save(uid, m); return true; };
export const getOfflineEdits = (uid: string): OfflineNoteEdit[] => Array.from(load(uid).values());
export const hasOfflineEdits = (uid: string): boolean => load(uid).size > 0;
export const hasOfflineEdit = (uid: string, docId: string): boolean => load(uid).has(docId);
export const resetOfflineJournalMemory = (): void => { cache.clear(); };

export function applyOfflineEditsToNotes(uid: string, baseNotes: Note[]): Note[] {
  const map = load(uid);
  if (map.size === 0) return baseNotes;
  const seen = new Set<string>(), out = baseNotes.map((n) => { const e = n.docId ? map.get(n.docId) : undefined; if (!e) return n; seen.add(e.docId); const p = toNote(e.note); return e.isCreate ? p : { ...n, ...p, heartCount: n.heartCount }; });
  let added = false;
  map.forEach((e) => { if (!seen.has(e.docId)) { out.push(toNote(e.note)); added = true; } });
  return added ? out.sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime()) : out;
}

export function reconcileAuthoritativeSnapshot(uid: string, mapped: Note[], snapshot: { metadata?: { hasPendingWrites?: boolean }; docs: Array<{ id: string; metadata?: { hasPendingWrites?: boolean } }> }): boolean {
  const byId = new Map(mapped.map((n) => [n.docId, n]));
  let cleared = false;
  for (const e of getOfflineEdits(uid)) {
    const serverDoc = byId.get(e.docId), docPending = Boolean(snapshot.metadata?.hasPendingWrites || snapshot.docs.find((d) => d.id === e.docId)?.metadata?.hasPendingWrites);
    if (!docPending && serverDoc && (['title', 'content', 'preacher', 'seriesTitle', 'isPublic', 'verses', 'tags'] as const).every((k) => e.fields[k] === undefined || (Array.isArray(e.fields[k]) ? JSON.stringify(serverDoc[k]) === JSON.stringify(e.fields[k]) : (k === 'seriesTitle' ? (serverDoc.seriesTitle ?? '') : serverDoc[k]) === e.fields[k]))) cleared = clearOfflineEdit(uid, e.docId) || cleared;
  }
  return cleared;
}

export function buildReplayPayload(uid: string, e: OfflineNoteEdit, asCreate: boolean, toTs: (d: Date) => unknown, serverTs: () => unknown): Record<string, unknown> {
  if (asCreate) { const { docId: _d, sermonDateMs, updatedAtMs: _u, ...rest } = e.note; void _d; void _u; return stripUndef({ ...rest, userId: uid, heartCount: 0, scriptureContent: isEsv(rest.bibleVersion) ? null : (rest.scriptureContent ?? null), sermonDate: toTs(new Date(sermonDateMs)), updatedAt: serverTs() }); }
  const { sermonDateMs, userId: _uid, heartCount: _hc, docId: _d, ...rest } = e.fields; void _uid; void _hc; void _d;
  return stripUndef({ ...rest, updatedAt: serverTs(), ...(typeof sermonDateMs === 'number' ? { sermonDate: toTs(new Date(sermonDateMs)) } : {}) });
}
