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
import { isSyncOnline, registerFirestoreRecoveryListener } from './firestoreNetwork';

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
let notesRecoveryUnsub: (() => void) | null = null;
let notesHasFirstSnapshot = false;
const notesStoreListeners = new Set<() => void>();
const pendingNoteWriteIds = new Set<string>();

export const hasPendingNoteWrite = (docId?: string): boolean =>
  Boolean(docId && pendingNoteWriteIds.has(docId));

function notifyNotesStore(): void {
  notesStoreListeners.forEach((fn) => fn());
}

function attachSharedNotesListener(uid: string): void {
  if (notesUnsubscribe) { notesUnsubscribe(); notesUnsubscribe = null; }
  const q = query(collection(db, 'notes'), where('userId', '==', uid), orderBy('sermonDate', 'desc'));
  notesUnsubscribe = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
    if (activeNotesUid !== uid) return;
    const pending = Boolean(snapshot.metadata?.hasPendingWrites || snapshot.docs.some((d) => d.metadata?.hasPendingWrites));
    if (!pending) pendingNoteWriteIds.clear();
    else snapshot.docs.forEach((d) => { if (d.metadata?.hasPendingWrites) pendingNoteWriteIds.add(d.id); else if (d.metadata?.hasPendingWrites === false) pendingNoteWriteIds.delete(d.id); });
    emitNoteSyncStatus({ hasPendingWrites: pending });
    const listChanged = snapshot.docs.length !== sharedNotesState.notes.length || snapshot.docs.some((d, i) => d.id !== sharedNotesState.notes[i]?.docId);
    if (notesHasFirstSnapshot && !listChanged && typeof snapshot.docChanges === 'function' && snapshot.docChanges().length === 0) return;
    notesHasFirstSnapshot = true;
    sharedNotesState = { uid, notes: snapshot.docs.map(mapNote), loading: false };
    notifyNotesStore();
  }, (err) => {
    console.error('Error fetching notes:', err);
    if (activeNotesUid !== uid) return;
    notesUnsubscribe = null;
    sharedNotesState = { ...sharedNotesState, loading: false };
    notifyNotesStore();
  });
}

function teardownSharedNotes(): void {
  if (notesUnsubscribe) { notesUnsubscribe(); notesUnsubscribe = null; }
  if (notesRecoveryUnsub) { notesRecoveryUnsub(); notesRecoveryUnsub = null; }
  activeNotesUid = null;
  notesSubscriberCount = 0;
  notesHasFirstSnapshot = false;
  pendingNoteWriteIds.clear();
  sharedNotesState = EMPTY_NOTES_STATE;
}

function retainSharedNotes(uid: string): () => void {
  if (activeNotesUid !== uid) {
    teardownSharedNotes();
    activeNotesUid = uid;
    sharedNotesState = { uid, notes: [], loading: true };
    notifyNotesStore();
  }
  notesSubscriberCount += 1;
  if (!notesRecoveryUnsub && typeof registerFirestoreRecoveryListener === 'function') {
    notesRecoveryUnsub = registerFirestoreRecoveryListener(() => { if (activeNotesUid === uid && notesSubscriberCount > 0) attachSharedNotesListener(uid); });
  }
  if (!notesUnsubscribe) attachSharedNotesListener(uid);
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

  const trackNoteWrite = useCallback((docId: string, writePromise: Promise<unknown>, expectInList = false) => {
    pendingNoteWriteIds.add(docId);
    emitNoteSyncStatus({ hasPendingWrites: true, syncError: null });
    void Promise.resolve(writePromise).then(
      () => {
        pendingNoteWriteIds.delete(docId);
        emitNoteSyncStatus({ hasPendingWrites: pendingNoteWriteIds.size > 0, syncError: null });
        if (
          activeNotesUid &&
          notesSubscriberCount > 0 &&
          (!notesUnsubscribe || (expectInList && notesHasFirstSnapshot && !sharedNotesState.notes.some((n) => n.docId === docId)))
        ) {
          attachSharedNotesListener(activeNotesUid);
        }
      },
      (err) => {
        console.error('Note sync error:', err);
        if (!isOfflineLikeWriteError(err)) {
          pendingNoteWriteIds.delete(docId);
          emitNoteSyncStatus({ hasPendingWrites: pendingNoteWriteIds.size > 0, syncError: formatWriteError(err) });
        }
      },
    );
  }, []);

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

    // Never queue profile metadata reads/writes while offline so note mutations are never blocked
    if (isSyncOnline() && (note.preacher || (note.tags && note.tags.length > 0))) {
      saveMetadataToProfile(user.uid, note.preacher, note.tags).catch(console.error);
    }

    trackNoteWrite(newDocId, setDoc(ref, {
      ...note,
      userId: user.uid,
      heartCount: 0,
      updatedAt: serverTimestamp(),
      sermonDate: Timestamp.fromDate(note.sermonDate)
    }, { merge: true }), true);

    return ref;
  }, [user, trackNoteWrite]);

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

    if (isSyncOnline() && (updates.preacher || (updates.tags && updates.tags.length > 0))) {
      saveMetadataToProfile(user.uid, updates.preacher, updates.tags).catch(console.error);
    }

    const payload: any = { ...updates, updatedAt: serverTimestamp() };
    if (updates.sermonDate) {
      payload.sermonDate = Timestamp.fromDate(updates.sermonDate as Date);
    }

    trackNoteWrite(docId, setDoc(ref, payload, { merge: true }));
  }, [user, trackNoteWrite]);

  const removeNote = useCallback(async (docId: string) => {
    if (!user) throw new Error("Must be logged in");
    return await deleteDoc(doc(db, 'notes', docId));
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

interface SharedProfileState { uid: string | null; profile: UserProfile | null; loading: boolean; localAdvanced: boolean | null; localDisplayName: string | null }
const EMPTY_PROFILE_STATE: SharedProfileState = { uid: null, profile: null, loading: false, localAdvanced: null, localDisplayName: null };
let sharedProfileState: SharedProfileState = EMPTY_PROFILE_STATE, activeProfileUid: string | null = null, profileSubscriberCount = 0;
let profileUnsubscribe: (() => void) | null = null, profileRecoveryUnsub: (() => void) | null = null;
const profileStoreListeners = new Set<() => void>();
const notifyProfileStore = () => profileStoreListeners.forEach((fn) => fn());

function attachSharedProfileListener(uid: string): void {
  if (profileUnsubscribe) { profileUnsubscribe(); profileUnsubscribe = null; }
  profileUnsubscribe = onSnapshot(doc(db, 'userProfiles', uid), (snap) => {
    if (activeProfileUid !== uid) return;
    if (snap.exists()) {
      const data = snap.data() as UserProfile;
      if (typeof data.advancedViews === 'boolean') writeStoredAdvancedViews(uid, data.advancedViews);
      if (data.displayName?.trim()) writeStoredDisplayName(uid, data.displayName);
      sharedProfileState = { uid, profile: data, loading: false, localAdvanced: typeof data.advancedViews === 'boolean' ? data.advancedViews : sharedProfileState.localAdvanced, localDisplayName: data.displayName?.trim() || sharedProfileState.localDisplayName };
    } else {
      sharedProfileState = { ...sharedProfileState, uid, profile: null, loading: false };
    }
    notifyProfileStore();
  }, (err) => {
    console.error('Error fetching userProfile:', err);
    if (activeProfileUid !== uid) return;
    profileUnsubscribe = null;
    sharedProfileState = { ...sharedProfileState, uid, loading: false };
    notifyProfileStore();
  });
}

function teardownSharedProfile(): void {
  if (profileUnsubscribe) { profileUnsubscribe(); profileUnsubscribe = null; }
  if (profileRecoveryUnsub) { profileRecoveryUnsub(); profileRecoveryUnsub = null; }
  activeProfileUid = null; profileSubscriberCount = 0; sharedProfileState = EMPTY_PROFILE_STATE;
}

function retainSharedProfile(uid: string): () => void {
  if (activeProfileUid !== uid) {
    teardownSharedProfile();
    activeProfileUid = uid;
    sharedProfileState = { uid, profile: null, loading: true, localAdvanced: readStoredAdvancedViews(uid), localDisplayName: readStoredDisplayName(uid) };
    notifyProfileStore();
  }
  profileSubscriberCount += 1;
  if (!profileRecoveryUnsub && typeof registerFirestoreRecoveryListener === 'function') {
    profileRecoveryUnsub = registerFirestoreRecoveryListener(() => { if (activeProfileUid === uid && profileSubscriberCount > 0) attachSharedProfileListener(uid); });
  }
  if (!profileUnsubscribe) attachSharedProfileListener(uid);
  return () => { if (activeProfileUid === uid) { profileSubscriberCount = Math.max(0, profileSubscriberCount - 1); if (profileSubscriberCount === 0) teardownSharedProfile(); } };
}

export function useUserProfile() {
  const { user } = useAuth();
  const snapshot = useSyncExternalStore(
    (cb) => { profileStoreListeners.add(cb); return () => profileStoreListeners.delete(cb); },
    () => sharedProfileState,
    () => sharedProfileState,
  );

  useEffect(() => {
    if (!user) {
      teardownSharedProfile();
      notifyProfileStore();
      return;
    }
    return retainSharedProfile(user.uid);
  }, [user]);

  const profile = user && snapshot.uid === user.uid ? snapshot.profile : null;
  const loading = Boolean(user) && (snapshot.uid !== user?.uid || snapshot.loading);
  const localAdvancedOverride = user && snapshot.uid === user.uid ? snapshot.localAdvanced : user ? readStoredAdvancedViews(user.uid) : null;
  const cachedDisplayName = user && snapshot.uid === user.uid ? snapshot.localDisplayName : user ? readStoredDisplayName(user.uid) : null;

  const updateUserProfile = useCallback(
    async (updates: Partial<Omit<UserProfile, 'userId'>>) => {
      if (!user) throw new Error('Must be logged in');
      const ref = doc(db, 'userProfiles', user.uid);
      if (typeof updates.advancedViews === 'boolean') writeStoredAdvancedViews(user.uid, updates.advancedViews);
      if (typeof updates.displayName === 'string' && updates.displayName.trim()) writeStoredDisplayName(user.uid, updates.displayName);

      const payload: Record<string, unknown> = { userId: user.uid, ...updates };
      if (!profile) {
        payload.knownPreachers = updates.knownPreachers ?? [];
        payload.knownTags = updates.knownTags ?? [];
        payload.displayName = updates.displayName ?? resolveDisplayName(user, null);
        payload.themePreference = updates.themePreference ?? 'auto';
      }
      if (activeProfileUid === user.uid) {
        const mergedProfile = { ...(sharedProfileState.profile ?? {}), ...payload } as UserProfile;
        sharedProfileState = {
          uid: user.uid,
          profile: mergedProfile,
          loading: false,
          localAdvanced: typeof updates.advancedViews === 'boolean' ? updates.advancedViews : sharedProfileState.localAdvanced,
          localDisplayName: typeof updates.displayName === 'string' && updates.displayName.trim() ? updates.displayName.trim() : sharedProfileState.localDisplayName,
        };
        notifyProfileStore();
      }
      await setDoc(ref, payload, { merge: true });
      if (activeProfileUid === user.uid && profileSubscriberCount > 0 && !profileUnsubscribe) {
        attachSharedProfileListener(user.uid);
      }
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
