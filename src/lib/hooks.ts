import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import { db } from './firebase';
import { 
  collection, doc, setDoc, getDoc, updateDoc, deleteDoc, 
  query, where, orderBy, limit, onSnapshot, serverTimestamp, 
  Timestamp, increment, arrayUnion, arrayRemove
} from 'firebase/firestore';
import { useAuth } from '../components/auth/AuthProvider';
import type { Note, PlanProgress, UserProfile } from './types';
import { DEFAULT_PLAN_ID, getReadingPlan } from './readingPlan';
import {
  emitNoteSyncStatus,
  formatWriteError,
  isOfflineLikeWriteError,
  resetNoteSyncStatus,
} from './noteSyncStatus';
import { isSyncOnline, registerNetworkEnableFlush } from './firestoreNetwork';
import * as offlineJournal from './offlineNoteJournal';

// Convert Firestore timestamps to Dates
export const mapNote = (docSnap: any): Note => {
  const data = docSnap.data();
  // Firestore serverTimestamp resolves to null locally until synced, which causes .toDate() to crash
  const getSafeDate = (field: any) => {
    if (!field) return new Date();
    if (typeof field.toDate === 'function') return field.toDate();
    if (field.seconds) return new Date(field.seconds * 1000);
    return new Date(field);
  };

  return {
    ...data,
    docId: docSnap.id,
    sermonDate: getSafeDate(data.sermonDate),
    updatedAt: getSafeDate(data.updatedAt)
  } as Note;
};

export function usePublicNotes() {
  const { user } = useAuth();
  const [publicNotes, setPublicNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setPublicNotes([]);
      setLoading(false);
      return;
    }

    const q = query(
      collection(db, 'notes'),
      where('isPublic', '==', true),
      orderBy('sermonDate', 'desc'),
      limit(100),
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      setPublicNotes(snapshot.docs.map(mapNote));
      setLoading(false);
    }, (err) => {
      console.error("Error fetching public notes:", err);
      setLoading(false);
    });

    return unsubscribe;
  }, [user]);

  const likeNote = useCallback(async (docId: string) => {
    if (!user) throw new Error("Must be logged in");
    const ref = doc(db, 'notes', docId);
    await updateDoc(ref, { heartCount: increment(1) });
  }, [user]);

  return { publicNotes, loading, likeNote };
}

interface SharedNotesState {
  uid: string | null;
  notes: Note[];
  loading: boolean;
}

const EMPTY_NOTES_STATE: SharedNotesState = { uid: null, notes: [], loading: false };
let sharedNotesState: SharedNotesState = EMPTY_NOTES_STATE;
let activeNotesUid: string | null = null;
let notesSubscriberCount = 0;
let notesUnsubscribe: (() => void) | null = null;
let notesHasFirstSnapshot = false;
const notesStoreListeners = new Set<() => void>();
const pendingNoteWriteIds = new Set<string>(), inSessionWriteDocs = new Set<string>(), writeGenByDocId = new Map<string, number>();
let writeSeq = 0, networkFlushUnsub: (() => void) | null = null, lastServerDocIds: Set<string> | null = null, replayedOnServerSnap = false;

export const hasPendingNoteWrite = (docId?: string): boolean =>
  Boolean(docId && (pendingNoteWriteIds.has(docId) || (activeNotesUid && offlineJournal.hasOfflineEdit(activeNotesUid, docId))));

function stageOfflineEdit(uid: string, docId: string, updates: Partial<Note>, isCreate: boolean): void {
  const note = offlineJournal.recordOfflineEdit(uid, docId, updates, sharedNotesState.uid === uid ? sharedNotesState.notes.find((n) => n.docId === docId) : undefined, isCreate);
  if (activeNotesUid !== uid) return;
  const idx = sharedNotesState.notes.findIndex((n) => n.docId === docId);
  const next = idx >= 0 ? sharedNotesState.notes.map((n, i) => (i === idx ? note : n)) : [note, ...sharedNotesState.notes].sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime());
  sharedNotesState = { uid, notes: next, loading: false };
  notifyNotesStore();
}

function trackSharedNoteWrite(uid: string, docId: string, writePromise: Promise<unknown>): void {
  const gen = ++writeSeq;
  writeGenByDocId.set(docId, gen); pendingNoteWriteIds.add(docId); inSessionWriteDocs.add(docId);
  emitNoteSyncStatus({ hasPendingWrites: true, syncError: null });
  void Promise.resolve(writePromise).then(
    () => { if (writeGenByDocId.get(docId) === gen) { pendingNoteWriteIds.delete(docId); inSessionWriteDocs.delete(docId); offlineJournal.clearOfflineEdit(uid, docId); emitNoteSyncStatus({ hasPendingWrites: pendingNoteWriteIds.size > 0 || offlineJournal.hasOfflineEdits(uid), syncError: null }); } },
    (err) => { console.error('Note sync error:', err); if (writeGenByDocId.get(docId) !== gen) return; if (isOfflineLikeWriteError(err)) { inSessionWriteDocs.delete(docId); return; } pendingNoteWriteIds.delete(docId); inSessionWriteDocs.delete(docId); offlineJournal.clearOfflineEdit(uid, docId); emitNoteSyncStatus({ hasPendingWrites: pendingNoteWriteIds.size > 0 || offlineJournal.hasOfflineEdits(uid), syncError: formatWriteError(err) }); },
  );
}

function flushUnqueuedOfflineEdits(allowReset = false): void {
  const uid = activeNotesUid;
  if (allowReset) replayedOnServerSnap = false;
  if (!uid || !isSyncOnline() || !notesHasFirstSnapshot) return;
  for (const e of offlineJournal.getOfflineEdits(uid)) {
    if (inSessionWriteDocs.has(e.docId) || pendingNoteWriteIds.has(e.docId)) continue;
    const payload = offlineJournal.buildReplayPayload(uid, e, lastServerDocIds ? !lastServerDocIds.has(e.docId) : e.isCreate, (d) => Timestamp.fromDate(d), serverTimestamp);
    trackSharedNoteWrite(uid, e.docId, setDoc(doc(db, 'notes', e.docId), payload, { merge: true }));
  }
}

function notifyNotesStore(): void {
  notesStoreListeners.forEach((fn) => fn());
}

function teardownSharedNotes(): void {
  if (notesUnsubscribe) {
    notesUnsubscribe();
    notesUnsubscribe = null;
  }
  if (networkFlushUnsub) { networkFlushUnsub(); networkFlushUnsub = null; }
  activeNotesUid = null;
  notesSubscriberCount = 0;
  notesHasFirstSnapshot = false;
  pendingNoteWriteIds.clear(); inSessionWriteDocs.clear(); writeGenByDocId.clear(); lastServerDocIds = null; replayedOnServerSnap = false;
  sharedNotesState = EMPTY_NOTES_STATE;
}

function retainSharedNotes(uid: string): () => void {
  if (activeNotesUid !== uid) {
    teardownSharedNotes();
    activeNotesUid = uid;
    sharedNotesState = { uid, notes: [], loading: true };
    if (offlineJournal.hasOfflineEdits(uid)) emitNoteSyncStatus({ hasPendingWrites: true });
    notifyNotesStore();
  }
  notesSubscriberCount += 1;
  if (!networkFlushUnsub && typeof registerNetworkEnableFlush === 'function') networkFlushUnsub = registerNetworkEnableFlush(() => flushUnqueuedOfflineEdits(true));
  if (!notesUnsubscribe) {
    const q = query(
      collection(db, 'notes'),
      where('userId', '==', uid),
      orderBy('sermonDate', 'desc'),
    );
    notesUnsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snapshot) => {
        if (activeNotesUid !== uid) return;
        const snapPending = Boolean(
          snapshot.metadata?.hasPendingWrites ||
            snapshot.docs.some((d) => d.metadata?.hasPendingWrites),
        );
        const serverSnap = isSyncOnline() && !snapshot.metadata?.fromCache;
        const mapped = snapshot.docs.map(mapNote);
        if (serverSnap) lastServerDocIds = new Set(mapped.map((n) => n.docId!).filter(Boolean));
        const clearedAny = serverSnap && offlineJournal.reconcileAuthoritativeSnapshot(uid, mapped, snapshot);
        const pending = snapPending || offlineJournal.hasOfflineEdits(uid);
        if (!pending) {
          pendingNoteWriteIds.clear();
        } else {
          snapshot.docs.forEach((d) => {
            if (d.metadata?.hasPendingWrites) pendingNoteWriteIds.add(d.id);
            else if (d.metadata?.hasPendingWrites === false && !offlineJournal.hasOfflineEdit(uid, d.id)) pendingNoteWriteIds.delete(d.id);
          });
        }
        emitNoteSyncStatus({ hasPendingWrites: pending });
        const hasDocChanges =
          !notesHasFirstSnapshot ||
          clearedAny ||
          typeof snapshot.docChanges !== 'function' ||
          snapshot.docChanges().length > 0;
        notesHasFirstSnapshot = true;
        if (serverSnap && !replayedOnServerSnap && offlineJournal.hasOfflineEdits(uid)) { replayedOnServerSnap = true; flushUnqueuedOfflineEdits(); }
        if (!hasDocChanges) return;
        sharedNotesState = { uid, notes: offlineJournal.applyOfflineEditsToNotes(uid, mapped), loading: false };
        notifyNotesStore();
      },
      (err) => {
        console.error('Error fetching notes:', err);
        if (activeNotesUid !== uid) return;
        sharedNotesState = { ...sharedNotesState, loading: false };
        notifyNotesStore();
      },
    );
  }
  return () => {
    if (activeNotesUid !== uid) return;
    notesSubscriberCount = Math.max(0, notesSubscriberCount - 1);
    if (notesSubscriberCount === 0) {
      teardownSharedNotes();
    }
  };
}

export function useNotes() {
  const { user } = useAuth();
  const snapshot = useSyncExternalStore(
    (cb) => {
      notesStoreListeners.add(cb);
      return () => notesStoreListeners.delete(cb);
    },
    () => sharedNotesState,
    () => sharedNotesState,
  );

  useEffect(() => {
    if (!user) {
      teardownSharedNotes();
      resetNoteSyncStatus();
      notifyNotesStore();
      return;
    }
    return retainSharedNotes(user.uid);
  }, [user]);

  const notes = user && snapshot.uid === user.uid ? snapshot.notes : [];
  const loading = Boolean(user) && (snapshot.uid !== user?.uid || snapshot.loading);

  const generateNoteId = useCallback(() => doc(collection(db, 'notes')).id, []);

  const addNote = useCallback(async (
    note: Omit<Note, 'docId' | 'userId' | 'updatedAt' | 'heartCount'>,
    explicitDocId?: string,
    options?: { isAutosave?: boolean },
  ) => {
    if (!user) throw new Error("Must be logged in");
    const newDocId = explicitDocId || doc(collection(db, 'notes')).id;
    const ref = doc(db, 'notes', newDocId);

    if (options?.isAutosave && (!isSyncOnline() || pendingNoteWriteIds.has(newDocId))) {
      return ref;
    }

    if (!isSyncOnline() || offlineJournal.hasOfflineEdit(user.uid, newDocId)) stageOfflineEdit(user.uid, newDocId, note, true);

    // Never queue profile metadata reads/writes while offline so note mutations are never blocked
    if (isSyncOnline() && (note.preacher || (note.tags && note.tags.length > 0))) {
      saveMetadataToProfile(user.uid, note.preacher, note.tags).catch(console.error);
    }

    trackSharedNoteWrite(user.uid, newDocId, setDoc(ref, {
      ...note,
      userId: user.uid,
      heartCount: 0,
      updatedAt: serverTimestamp(),
      sermonDate: Timestamp.fromDate(note.sermonDate)
    }, { merge: true }));

    return ref;
  }, [user]);

  const updateNote = useCallback(async (
    docId: string,
    updates: Partial<Note>,
    options?: { isAutosave?: boolean },
  ) => {
    if (!user) throw new Error("Must be logged in");
    if (options?.isAutosave && (!isSyncOnline() || pendingNoteWriteIds.has(docId))) {
      return;
    }
    const ref = doc(db, 'notes', docId);
    if (!isSyncOnline() || offlineJournal.hasOfflineEdit(user.uid, docId)) stageOfflineEdit(user.uid, docId, updates, false);

    if (isSyncOnline() && (updates.preacher || (updates.tags && updates.tags.length > 0))) {
      saveMetadataToProfile(user.uid, updates.preacher, updates.tags).catch(console.error);
    }

    const payload: any = { ...updates, updatedAt: serverTimestamp() };
    if (updates.sermonDate) {
      payload.sermonDate = Timestamp.fromDate(updates.sermonDate as Date);
    }

    trackSharedNoteWrite(user.uid, docId, setDoc(ref, payload, { merge: true }));
  }, [user]);

  const removeNote = useCallback(async (docId: string) => {
    if (!user) throw new Error("Must be logged in");
    const hadJournal = offlineJournal.clearOfflineEdit(user.uid, docId), wasQueued = inSessionWriteDocs.has(docId);
    pendingNoteWriteIds.delete(docId); inSessionWriteDocs.delete(docId);
    if (activeNotesUid === user.uid) { sharedNotesState = { ...sharedNotesState, notes: sharedNotesState.notes.filter((n) => n.docId !== docId) }; notifyNotesStore(); }
    if (hadJournal && !wasQueued && lastServerDocIds !== null && !lastServerDocIds.has(docId)) {
      emitNoteSyncStatus({ hasPendingWrites: pendingNoteWriteIds.size > 0 || offlineJournal.hasOfflineEdits(user.uid), syncError: null });
      return;
    }
    trackSharedNoteWrite(user.uid, docId, deleteDoc(doc(db, 'notes', docId)));
  }, [user]);

  return { notes, loading, generateNoteId, addNote, updateNote, removeNote };
}

export const saveMetadataToProfile = async (userId: string, preacherName?: string, tags?: string[]) => {
  if (!isSyncOnline()) return;
  if (!preacherName?.trim() && (!tags || tags.length === 0)) return;
  
  const ref = doc(db, 'userProfiles', userId);
  const snap = await getDoc(ref);
  
  if (snap.exists()) {
    const data = snap.data();
    const knownPreachers: string[] = Array.isArray(data.knownPreachers) ? data.knownPreachers : [];
    const knownTags: string[] = Array.isArray(data.knownTags) ? data.knownTags : [];
    
    let needsUpdate = false;
    const updates: any = {};
    
    if (preacherName && preacherName.trim() && !knownPreachers.includes(preacherName) && knownPreachers.length < 200) {
      updates.knownPreachers = [...knownPreachers, preacherName];
      needsUpdate = true;
    }
    
    if (tags && tags.length > 0 && knownTags.length < 200) {
      const newTags = tags.filter(t => !knownTags.includes(t)).slice(0, 200 - knownTags.length);
      if (newTags.length > 0) {
        updates.knownTags = [...knownTags, ...newTags];
        needsUpdate = true;
      }
    }
    
    if (needsUpdate) {
      await updateDoc(ref, updates);
    }
  } else {
    // create profile initially if missing
    await setDoc(ref, {
      userId,
      displayName: "User",
      knownPreachers: preacherName && preacherName.trim() ? [preacherName] : [],
      knownTags: (tags || []).slice(0, 200),
      themePreference: "auto"
    });
  }
};

export const fetchUserProfile = async (userId: string): Promise<UserProfile | null> => {
  const snap = await getDoc(doc(db, 'userProfiles', userId));
  return snap.exists() ? (snap.data() as UserProfile) : null;
};

export function resolveDisplayName(
  user: { email?: string | null; displayName?: string | null } | null,
  profile?: Partial<UserProfile> | null,
): string {
  const profileName = profile?.displayName?.trim();
  if (
    profileName &&
    profileName.toLowerCase() !== 'user' &&
    profileName.toLowerCase() !== 'church member'
  ) {
    return profileName;
  }
  const authName = user?.displayName?.trim();
  if (authName && authName.toLowerCase() !== 'user') {
    return authName;
  }
  const email = user?.email?.trim();
  if (email && email.includes('@')) {
    const local = email.split('@')[0];
    const formatted = local
      .split(/[._+-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(' ');
    if (formatted) return formatted;
  }
  return 'Church Member';
}

export function getDefaultAdvancedViews(
  _user?: { email?: string | null; displayName?: string | null } | null,
): boolean {
  void _user;
  return false;
}

const ADVANCED_VIEWS_STORAGE_PREFIX = 'sanctuary_advanced_views_';
const DISPLAY_NAME_STORAGE_PREFIX = 'sanctuary_display_name_';

function readStoredAdvancedViews(uid: string): boolean | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${ADVANCED_VIEWS_STORAGE_PREFIX}${uid}`);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

function writeStoredAdvancedViews(uid: string, value: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${ADVANCED_VIEWS_STORAGE_PREFIX}${uid}`, String(value));
  } catch {
    // Ignore storage errors
  }
}

function readStoredDisplayName(uid: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${DISPLAY_NAME_STORAGE_PREFIX}${uid}`)?.trim();
    if (!raw || raw.toLowerCase() === 'user' || raw.toLowerCase() === 'church member') {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function writeStoredDisplayName(uid: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = value.trim();
    if (trimmed && trimmed.toLowerCase() !== 'user' && trimmed.toLowerCase() !== 'church member') {
      window.localStorage.setItem(`${DISPLAY_NAME_STORAGE_PREFIX}${uid}`, trimmed);
    }
  } catch {
    // Ignore storage errors
  }
}

export function useUserProfile() {
  const { user } = useAuth();
  const [profileState, setProfileState] = useState<{
    uid: string | null;
    profile: UserProfile | null;
    loading: boolean;
  }>({ uid: user?.uid ?? null, profile: null, loading: Boolean(user) });
  const [localAdvancedState, setLocalAdvancedState] = useState<{
    uid: string | null;
    value: boolean | null;
  }>(() => ({
    uid: user?.uid ?? null,
    value: user ? readStoredAdvancedViews(user.uid) : null,
  }));
  const [localDisplayNameState, setLocalDisplayNameState] = useState<{
    uid: string | null;
    value: string | null;
  }>(() => ({
    uid: user?.uid ?? null,
    value: user ? readStoredDisplayName(user.uid) : null,
  }));

  useEffect(() => {
    if (!user) return;

    const uid = user.uid;
    const ref = doc(db, 'userProfiles', uid);
    const unsubscribe = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          setProfileState({ uid, profile: data, loading: false });
          if (typeof data.advancedViews === 'boolean') {
            writeStoredAdvancedViews(uid, data.advancedViews);
            setLocalAdvancedState({ uid, value: data.advancedViews });
          }
          if (data.displayName?.trim()) {
            writeStoredDisplayName(uid, data.displayName);
            setLocalDisplayNameState({ uid, value: data.displayName.trim() });
          }
        } else {
          setProfileState({ uid, profile: null, loading: false });
        }
      },
      (err) => {
        console.error('Error fetching userProfile:', err);
        setProfileState({ uid, profile: null, loading: false });
      },
    );

    return unsubscribe;
  }, [user]);

  const profile = user && profileState.uid === user.uid ? profileState.profile : null;
  const loading = Boolean(user) && (profileState.uid !== user?.uid || profileState.loading);
  const localAdvancedOverride =
    user && localAdvancedState.uid === user.uid
      ? localAdvancedState.value
      : user
        ? readStoredAdvancedViews(user.uid)
        : null;
  const cachedDisplayName =
    user && localDisplayNameState.uid === user.uid
      ? localDisplayNameState.value
      : user
        ? readStoredDisplayName(user.uid)
        : null;

  const updateUserProfile = useCallback(
    async (updates: Partial<Omit<UserProfile, 'userId'>>) => {
      if (!user) throw new Error('Must be logged in');
      const ref = doc(db, 'userProfiles', user.uid);
      if (typeof updates.advancedViews === 'boolean') {
        writeStoredAdvancedViews(user.uid, updates.advancedViews);
        setLocalAdvancedState({ uid: user.uid, value: updates.advancedViews });
      }
      if (typeof updates.displayName === 'string' && updates.displayName.trim()) {
        writeStoredDisplayName(user.uid, updates.displayName);
        setLocalDisplayNameState({ uid: user.uid, value: updates.displayName.trim() });
      }

      const payload: Record<string, unknown> = {
        userId: user.uid,
        ...updates,
      };
      if (!profile) {
        payload.knownPreachers = updates.knownPreachers ?? [];
        payload.knownTags = updates.knownTags ?? [];
        payload.displayName = updates.displayName ?? resolveDisplayName(user, null);
        payload.themePreference = updates.themePreference ?? 'auto';
      }

      await setDoc(ref, payload, { merge: true });
    },
    [user, profile],
  );

  const effectiveProfileForName =
    profile?.displayName?.trim() && profile.displayName.trim().toLowerCase() !== 'user'
      ? profile
      : cachedDisplayName
        ? { ...profile, displayName: cachedDisplayName }
        : profile;
  const displayName = resolveDisplayName(user, effectiveProfileForName);
  const advancedViews =
    !user
      ? false
      : typeof profile?.advancedViews === 'boolean'
        ? profile.advancedViews
        : localAdvancedOverride !== null
          ? localAdvancedOverride
          : getDefaultAdvancedViews(user);
  const defaultReflectionPublic = profile?.defaultReflectionPublic === true;

  return {
    profile,
    loading,
    displayName,
    advancedViews,
    defaultReflectionPublic,
    updateUserProfile,
  };
}

export function usePlanProgress(planId: string = DEFAULT_PLAN_ID) {
  const { user } = useAuth();
  const plan = getReadingPlan(planId);
  const [progress, setProgress] = useState<PlanProgress | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setProgress(null);
      setLoading(false);
      return;
    }

    const docId = `${user.uid}_${planId}`;
    const ref = doc(db, 'planProgress', docId);

    const unsubscribe = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          const toSafeDate = (field: any) => {
            if (!field) return new Date();
            if (typeof field.toDate === 'function') return field.toDate();
            if (field.seconds) return new Date(field.seconds * 1000);
            return new Date(field);
          };
          const days: number[] = Array.isArray(data.completedDays)
            ? [...data.completedDays].sort((a, b) => a - b)
            : [];
          setProgress({
            docId: snap.id,
            userId: data.userId,
            planId: data.planId,
            startDate: data.startDate || plan.startDate,
            completedDays: days,
            lastCompletedAt: data.lastCompletedAt ? toSafeDate(data.lastCompletedAt) : null,
            updatedAt: toSafeDate(data.updatedAt),
          });
        } else {
          setProgress(null);
        }
        setLoading(false);
      },
      (err) => {
        console.error('Error fetching planProgress:', err);
        setLoading(false);
      },
    );

    return unsubscribe;
  }, [user, planId, plan.startDate]);

  const toggleDayComplete = useCallback(
    async (day: number) => {
      if (!user) throw new Error('Must be logged in');
      const docId = `${user.uid}_${planId}`;
      const ref = doc(db, 'planProgress', docId);
      const isCompleted = progress?.completedDays.includes(day) ?? false;

      if (!progress) {
        await setDoc(ref, {
          userId: user.uid,
          planId,
          startDate: plan.startDate,
          completedDays: [day],
          lastCompletedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return;
      }

      if (isCompleted) {
        await updateDoc(ref, {
          completedDays: arrayRemove(day),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          completedDays: arrayUnion(day),
          lastCompletedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    },
    [user, planId, plan.startDate, progress],
  );

  const updateStartDate = useCallback(
    async (startDate: string) => {
      if (!user) throw new Error('Must be logged in');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
        throw new Error('Invalid start date format');
      }
      const docId = `${user.uid}_${planId}`;
      const ref = doc(db, 'planProgress', docId);

      if (!progress) {
        await setDoc(ref, {
          userId: user.uid,
          planId,
          startDate,
          completedDays: [],
          updatedAt: serverTimestamp(),
        });
        return;
      }

      await updateDoc(ref, {
        startDate,
        updatedAt: serverTimestamp(),
      });
    },
    [user, planId, progress],
  );

  return {
    progress,
    startDate: progress?.startDate || plan.startDate,
    completedDays: progress?.completedDays || [],
    loading,
    toggleDayComplete,
    updateStartDate,
  };
}
