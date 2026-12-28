import { useState, useEffect, useCallback, useContext, useMemo, useRef, useSyncExternalStore } from 'react';
import { db } from './firebase';
import {
  collection, doc, setDoc, getDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, onSnapshot, serverTimestamp,
  increment, arrayUnion, arrayRemove,
} from 'firebase/firestore';
import { useAuth } from '../components/auth/AuthProvider';
import type { Note, PlanProgress, UserProfile } from './types';
import { DEFAULT_PLAN_ID, getReadingPlan } from './readingPlan';
import {
  getPendingWritesRevision,
  mergeNotesWithPendingWrites,
  subscribePendingWrites,
} from './draftStorage';
import {
  clearNoteLocalSyncState,
  enqueueNoteWrite,
  reconcileSnapshotPendingState,
  setActiveSyncUser,
  useSyncStatus,
} from './writeQueue';
import { isOnline, useOnlineStatus } from './networkStatus';
import { getPerfNow, recordTrace } from './perfTrace';
import {
  AppDataContext,
  type NotesHookResult,
  type NoteWriteOptions,
  type PlanProgressHookResult,
  type UserProfileHookResult,
} from './appDataContext';

export type { NoteWriteOptions, NotesHookResult, UserProfileHookResult, PlanProgressHookResult };

type TimestampLike = { toDate?: () => Date; seconds?: number } | Date | string | number | null | undefined;
type SnapshotDocLike = {
  id: string;
  data: () => Record<string, unknown>;
  metadata?: { hasPendingWrites?: boolean };
};

const toSafeDate = (field: TimestampLike): Date => {
  if (!field) return new Date();
  if (typeof field === 'object' && 'toDate' in field && typeof field.toDate === 'function') {
    return field.toDate();
  }
  if (typeof field === 'object' && 'seconds' in field && typeof field.seconds === 'number') {
    return new Date(field.seconds * 1000);
  }
  return new Date(field as Date | string | number);
};

// Convert Firestore timestamps to Dates
export const mapNote = (docSnap: SnapshotDocLike): Note => {
  const data = docSnap.data();

  return {
    ...data,
    docId: docSnap.id,
    sermonDate: toSafeDate(data.sermonDate as TimestampLike),
    updatedAt: toSafeDate(data.updatedAt as TimestampLike),
  } as Note;
};

export function usePublicNotes() {
  const { user } = useAuth();
  const online = useOnlineStatus();
  const appData = useContext(AppDataContext);
  const paused = !online || Boolean(appData?.sermonCaptureActive);
  const [state, setState] = useState<{ uid: string | null; notes: Note[]; loaded: boolean }>({
    uid: user?.uid ?? null,
    notes: [],
    loaded: false,
  });

  useEffect(() => {
    if (!user || paused) {
      return;
    }

    const uid = user.uid;
    const q = query(
      collection(db, 'notes'),
      where('isPublic', '==', true),
      orderBy('sermonDate', 'desc'),
      limit(100),
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      setState({ uid, notes: snapshot.docs.map(mapNote), loaded: true });
    }, (err) => {
      console.error('Error fetching public notes:', err);
      setState((prev) => ({ uid, notes: prev.uid === uid ? prev.notes : [], loaded: true }));
    });

    return unsubscribe;
  }, [user, paused]);

  const publicNotes = user && state.uid === user.uid ? state.notes : [];
  const loading = Boolean(user) && !paused && !(state.uid === user?.uid && state.loaded);

  const likeNote = useCallback(async (docId: string) => {
    if (!user) throw new Error('Must be logged in');
    const ref = doc(db, 'notes', docId);
    await updateDoc(ref, { heartCount: increment(1) });
  }, [user]);

  return { publicNotes, loading, likeNote };
}

interface NotesSubscriptionOptions {
  cachedProfile?: Pick<UserProfile, 'knownPreachers' | 'knownTags'> | null;
}

export function useNotesSubscription(options?: NotesSubscriptionOptions): NotesHookResult {
  const { user } = useAuth();
  const [notesState, setNotesState] = useState<{
    uid: string | null;
    notes: Note[];
    loaded: boolean;
  }>({ uid: user?.uid ?? null, notes: [], loaded: false });
  const syncStatus = useSyncStatus(user?.uid ?? null);
  const pendingRevision = useSyncExternalStore(
    subscribePendingWrites,
    getPendingWritesRevision,
    () => 0,
  );

  // Track metadata already synced to profile during this session so we never spam profile writes
  const sessionSyncedMetadataRef = useRef<{
    uid: string | null;
    preachers: Set<string>;
    tags: Set<string>;
  }>({ uid: null, preachers: new Set(), tags: new Set() });

  const cachedProfileRef = useRef(options?.cachedProfile ?? null);
  useEffect(() => {
    cachedProfileRef.current = options?.cachedProfile ?? null;
  }, [options?.cachedProfile]);

  useEffect(() => {
    setActiveSyncUser(user?.uid ?? null);
    if (sessionSyncedMetadataRef.current.uid !== (user?.uid ?? null)) {
      sessionSyncedMetadataRef.current = {
        uid: user?.uid ?? null,
        preachers: new Set(),
        tags: new Set(),
      };
    }
  }, [user?.uid]);

  useEffect(() => {
    if (!user) {
      return;
    }

    const uid = user.uid;
    recordTrace('auth.ready', { meta: { signedIn: true } });
    const subscribedAt = getPerfNow();
    let isFirstSnapshot = true;
    const q = query(
      collection(db, 'notes'),
      where('userId', '==', uid),
      orderBy('sermonDate', 'desc'),
    );

    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snapshot) => {
        const t0 = getPerfNow();
        const fetchedNotes = snapshot.docs.map(mapNote);
        setNotesState({ uid, notes: fetchedNotes, loaded: true });

        let pendingCount = 0;
        const docStates = snapshot.docs.map((docSnap: SnapshotDocLike) => {
          const hasPendingWrites = Boolean(docSnap.metadata?.hasPendingWrites);
          if (hasPendingWrites) pendingCount += 1;
          return {
            docId: docSnap.id,
            hasPendingWrites,
          };
        });
        reconcileSnapshotPendingState(uid, docStates);
        recordTrace('notes.snapshot', {
          durationMs: getPerfNow() - t0,
          meta: {
            first: isFirstSnapshot,
            sinceSubMs: isFirstSnapshot ? getPerfNow() - subscribedAt : undefined,
            count: fetchedNotes.length,
            pendingCount,
          },
        });
        isFirstSnapshot = false;
      },
      (err) => {
        console.error('Error fetching notes:', err);
        setNotesState((prev) => ({ uid, notes: prev.uid === uid ? prev.notes : [], loaded: true }));
      },
    );

    return unsubscribe;
  }, [user]);

  const firestoreNotes = useMemo(
    () => (user && notesState.uid === user.uid ? notesState.notes : []),
    [user, notesState],
  );
  const loading = Boolean(user) && !(notesState.uid === user?.uid && notesState.loaded);

  const notes = useMemo(() => {
    void pendingRevision;
    return mergeNotesWithPendingWrites(user?.uid, firestoreNotes);
  }, [user?.uid, firestoreNotes, pendingRevision]);

  const generateNoteId = useCallback(() => doc(collection(db, 'notes')).id, []);

  const maybeSyncMetadata = useCallback(
    (userId: string, preacherName?: string, tags?: string[], writeOptions?: NoteWriteOptions) => {
      // Never touch profile on autosave or while offline
      if (writeOptions?.isAutosave || !isOnline()) return;

      const trimmedPreacher = preacherName?.trim();
      const rawTags = tags && tags.length > 0 ? tags : [];
      if (!trimmedPreacher && rawTags.length === 0) return;

      const session = sessionSyncedMetadataRef.current;
      const cached = cachedProfileRef.current;
      const knownPreachers = new Set<string>([
        ...(cached?.knownPreachers ?? []),
        ...session.preachers,
      ]);
      const knownTags = new Set<string>([
        ...(cached?.knownTags ?? []),
        ...session.tags,
      ]);

      const preacherToSync =
        trimmedPreacher && !knownPreachers.has(trimmedPreacher) ? trimmedPreacher : undefined;
      const tagsToSync = rawTags.filter((t) => !knownTags.has(t));

      if (!preacherToSync && tagsToSync.length === 0) {
        return;
      }

      if (preacherToSync) session.preachers.add(preacherToSync);
      for (const t of tagsToSync) session.tags.add(t);

      saveMetadataToProfile(userId, preacherToSync, tagsToSync, cached).catch(console.error);
    },
    [],
  );

  const addNote = useCallback(
    async (
      note: Omit<Note, 'docId' | 'userId' | 'updatedAt' | 'heartCount'>,
      explicitDocId?: string,
      writeOptions?: NoteWriteOptions,
    ) => {
      if (!user) throw new Error('Must be logged in');

      maybeSyncMetadata(user.uid, note.preacher, note.tags, writeOptions);

      const newDocId = explicitDocId || doc(collection(db, 'notes')).id;
      const { ref } = enqueueNoteWrite(user.uid, newDocId, 'add', note);
      return ref;
    },
    [user, maybeSyncMetadata],
  );

  const updateNote = useCallback(
    async (docId: string, updates: Partial<Note>, writeOptions?: NoteWriteOptions) => {
      if (!user) throw new Error('Must be logged in');

      maybeSyncMetadata(user.uid, updates.preacher, updates.tags, writeOptions);

      enqueueNoteWrite(user.uid, docId, 'update', updates);
    },
    [user, maybeSyncMetadata],
  );

  const removeNote = useCallback(
    async (docId: string) => {
      if (!user) throw new Error('Must be logged in');
      clearNoteLocalSyncState(user.uid, docId);
      if (!isOnline()) {
        // Queue delete without blocking UI when offline
        void deleteDoc(doc(db, 'notes', docId)).catch(console.error);
        return;
      }
      return await deleteDoc(doc(db, 'notes', docId));
    },
    [user],
  );

  return useMemo(
    () => ({
      notes,
      loading,
      pendingNoteIds: syncStatus.pendingNoteIds,
      generateNoteId,
      addNote,
      updateNote,
      removeNote,
    }),
    [notes, loading, syncStatus.pendingNoteIds, generateNoteId, addNote, updateNote, removeNote],
  );
}

/**
 * Shared notes hook: reuses the single App-level subscription inside AppDataProvider
 * (zero duplicate listeners when EditorView or other views mount), falling back to a
 * standalone subscription in isolated tests.
 */
export function useNotes(): NotesHookResult {
  const shared = useContext(AppDataContext);
  if (shared) {
    return shared.notes;
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useNotesSubscription();
}

export const saveMetadataToProfile = async (
  userId: string,
  preacherName?: string,
  tags?: string[],
  cachedProfile?: Pick<UserProfile, 'knownPreachers' | 'knownTags'> | null,
) => {
  if (!preacherName?.trim() && (!tags || tags.length === 0)) return;
  // Never perform profile reads/writes while offline
  if (!isOnline()) return;

  const ref = doc(db, 'userProfiles', userId);
  const trimmedPreacher = preacherName?.trim();

  // Fast path: use cached profile data when available (zero getDoc on the save path)
  if (cachedProfile) {
    const knownPreachers = cachedProfile.knownPreachers || [];
    const knownTags = cachedProfile.knownTags || [];
    const updates: Record<string, unknown> = {};
    let needsUpdate = false;

    if (trimmedPreacher && !knownPreachers.includes(trimmedPreacher)) {
      updates.knownPreachers = [...knownPreachers, trimmedPreacher];
      needsUpdate = true;
    }

    if (tags && tags.length > 0) {
      const newTags = tags.filter((t) => !knownTags.includes(t));
      if (newTags.length > 0) {
        updates.knownTags = [...knownTags, ...newTags];
        needsUpdate = true;
      }
    }

    if (needsUpdate) {
      await setDoc(ref, { userId, ...updates }, { merge: true });
    }
    return;
  }

  const snap = await getDoc(ref);

  if (snap.exists()) {
    const data = snap.data();
    const knownPreachers = data.knownPreachers || [];
    const knownTags = data.knownTags || [];

    let needsUpdate = false;
    const updates: Record<string, unknown> = {};

    if (trimmedPreacher && !knownPreachers.includes(trimmedPreacher)) {
      updates.knownPreachers = [...knownPreachers, trimmedPreacher];
      needsUpdate = true;
    }

    if (tags && tags.length > 0) {
      const newTags = tags.filter((t) => !knownTags.includes(t));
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
      displayName: 'User',
      knownPreachers: trimmedPreacher ? [trimmedPreacher] : [],
      knownTags: tags || [],
      themePreference: 'auto',
    });
  }
};

export const fetchUserProfile = async (userId: string): Promise<UserProfile | null> => {
  if (!isOnline()) return null;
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
const KNOWN_PREACHERS_STORAGE_PREFIX = 'sanctuary_known_preachers_';
const KNOWN_TAGS_STORAGE_PREFIX = 'sanctuary_known_tags_';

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

function readStoredStringList(prefix: string, uid: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(`${prefix}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeStoredStringList(prefix: string, uid: string, list: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${prefix}${uid}`, JSON.stringify(list));
  } catch {
    // Ignore storage errors
  }
}

interface ListenerControlOptions {
  paused?: boolean;
}

export function useUserProfileSubscription(
  options?: ListenerControlOptions,
): UserProfileHookResult {
  const { user } = useAuth();
  const online = useOnlineStatus();
  const paused = Boolean(options?.paused) || !online;

  const [profileState, setProfileState] = useState<{
    uid: string | null;
    profile: UserProfile | null;
    loading: boolean;
  }>({ uid: user?.uid ?? null, profile: null, loading: Boolean(user) && !paused });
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
  const [localMetadataState, setLocalMetadataState] = useState<{
    uid: string | null;
    preachers: string[];
    tags: string[];
  }>(() => ({
    uid: user?.uid ?? null,
    preachers: user ? readStoredStringList(KNOWN_PREACHERS_STORAGE_PREFIX, user.uid) : [],
    tags: user ? readStoredStringList(KNOWN_TAGS_STORAGE_PREFIX, user.uid) : [],
  }));

  useEffect(() => {
    if (!user || paused) return;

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
          if (Array.isArray(data.knownPreachers) || Array.isArray(data.knownTags)) {
            const preachers = Array.isArray(data.knownPreachers) ? data.knownPreachers : [];
            const tags = Array.isArray(data.knownTags) ? data.knownTags : [];
            writeStoredStringList(KNOWN_PREACHERS_STORAGE_PREFIX, uid, preachers);
            writeStoredStringList(KNOWN_TAGS_STORAGE_PREFIX, uid, tags);
            setLocalMetadataState({ uid, preachers, tags });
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
  }, [user, paused]);

  const profile = user && profileState.uid === user.uid ? profileState.profile : null;
  const loading = Boolean(user) && !paused && (profileState.uid !== user?.uid || profileState.loading);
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
  const knownPreachers = useMemo(() => {
    if (profile?.knownPreachers) return profile.knownPreachers;
    if (user && localMetadataState.uid === user.uid) return localMetadataState.preachers;
    return user ? readStoredStringList(KNOWN_PREACHERS_STORAGE_PREFIX, user.uid) : [];
  }, [profile, user, localMetadataState]);
  const knownTags = useMemo(() => {
    if (profile?.knownTags) return profile.knownTags;
    if (user && localMetadataState.uid === user.uid) return localMetadataState.tags;
    return user ? readStoredStringList(KNOWN_TAGS_STORAGE_PREFIX, user.uid) : [];
  }, [profile, user, localMetadataState]);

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
      if (Array.isArray(updates.knownPreachers)) {
        writeStoredStringList(KNOWN_PREACHERS_STORAGE_PREFIX, user.uid, updates.knownPreachers);
      }
      if (Array.isArray(updates.knownTags)) {
        writeStoredStringList(KNOWN_TAGS_STORAGE_PREFIX, user.uid, updates.knownTags);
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

  return useMemo(
    () => ({
      profile,
      loading,
      displayName,
      knownPreachers,
      knownTags,
      advancedViews,
      defaultReflectionPublic,
      updateUserProfile,
    }),
    [
      profile,
      loading,
      displayName,
      knownPreachers,
      knownTags,
      advancedViews,
      defaultReflectionPublic,
      updateUserProfile,
    ],
  );
}

export function useUserProfile(): UserProfileHookResult {
  const shared = useContext(AppDataContext);
  if (shared) {
    return shared.profile;
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useUserProfileSubscription();
}

export function usePlanProgressSubscription(
  planId: string = DEFAULT_PLAN_ID,
  options?: ListenerControlOptions,
): PlanProgressHookResult {
  const { user } = useAuth();
  const online = useOnlineStatus();
  const paused = Boolean(options?.paused) || !online;
  const plan = getReadingPlan(planId);
  const [progressState, setProgressState] = useState<{
    key: string;
    progress: PlanProgress | null;
    loaded: boolean;
  }>({ key: `${user?.uid ?? ''}_${planId}`, progress: null, loaded: false });

  useEffect(() => {
    if (!user || paused) {
      return;
    }

    const docId = `${user.uid}_${planId}`;
    const ref = doc(db, 'planProgress', docId);

    const unsubscribe = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          const days: number[] = Array.isArray(data.completedDays)
            ? [...data.completedDays].sort((a, b) => a - b)
            : [];
          setProgressState({
            key: docId,
            progress: {
              docId: snap.id,
              userId: data.userId,
              planId: data.planId,
              startDate: data.startDate || plan.startDate,
              completedDays: days,
              lastCompletedAt: data.lastCompletedAt
                ? toSafeDate(data.lastCompletedAt as TimestampLike)
                : null,
              updatedAt: toSafeDate(data.updatedAt as TimestampLike),
            },
            loaded: true,
          });
        } else {
          setProgressState({ key: docId, progress: null, loaded: true });
        }
      },
      (err) => {
        console.error('Error fetching planProgress:', err);
        setProgressState((prev) => ({
          key: docId,
          progress: prev.key === docId ? prev.progress : null,
          loaded: true,
        }));
      },
    );

    return unsubscribe;
  }, [user, planId, plan.startDate, paused]);

  const currentKey = user ? `${user.uid}_${planId}` : '';
  const progress = user && progressState.key === currentKey ? progressState.progress : null;
  const loading = Boolean(user) && !paused && !(progressState.key === currentKey && progressState.loaded);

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

  return useMemo(
    () => ({
      progress,
      startDate: progress?.startDate || plan.startDate,
      completedDays: progress?.completedDays || [],
      loading,
      toggleDayComplete,
      updateStartDate,
    }),
    [progress, plan.startDate, loading, toggleDayComplete, updateStartDate],
  );
}

export function usePlanProgress(planId: string = DEFAULT_PLAN_ID): PlanProgressHookResult {
  const shared = useContext(AppDataContext);
  if (shared && planId === DEFAULT_PLAN_ID) {
    return shared.planProgress;
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return usePlanProgressSubscription(planId);
}
