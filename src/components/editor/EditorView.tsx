import { useState, useEffect, useRef, useCallback } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, useUserProfile, fetchUserProfile, resolveDisplayName } from '../../lib/hooks';
import {
  fetchBibleText,
  getBibleVersionShortLabel,
  getPreferredBibleVersion,
  normalizeBibleVersion,
  normalizeStoredBibleVersion,
  reportFums,
  type ScriptureResult,
} from '../../lib/bibleApi';
import {
  ScriptureCopyrightFooter,
  ScriptureFallbackBanner,
} from '../common/ScriptureFooter';
import { TipTapEditor } from './TipTapEditor';
import { BIBLE_BOOKS } from '../../lib/bibleBooks';
import { findPlanDayNote } from '../../lib/readingPlan';
import { sanitizeHtml } from '../../lib/sanitize';
import type { Note } from '../../lib/types';
import {
  Save,
  Calendar,
  User,
  Book as BookIcon,
  Hash,
  FolderOpen,
  ChevronUp,
  ChevronDown,
  Trash2,
  RefreshCw,
  ArrowLeft,
  MoreVertical,
  BookOpen,
  CalendarCheck,
  Globe,
  Lock,
  Check,
} from 'lucide-react';

export interface PlanReflectionPrefill {
  planId: string;
  planDay: number;
  title: string;
  sermonDate: string; // YYYY-MM-DD
  seriesTitle: string;
  verses: string[];
  tags: string[];
}

function formatTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`;
}

function formatSavedTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function hasVisibleBodyText(html: string): boolean {
  return html.replace(/<[^>]+>/g, '').trim().length > 0;
}

const AUTOSAVE_DEBOUNCE_MS = 2500;

export function EditorView({
  existingNoteId,
  preferredBibleId: preferredBibleIdProp,
  planPrefill,
  todayReflectionPrefill,
  onSaved,
  onCancel,
  onNoteCreated,
}: {
  existingNoteId?: string;
  preferredBibleId?: string | null;
  planPrefill?: PlanReflectionPrefill;
  todayReflectionPrefill?: PlanReflectionPrefill;
  onSaved?: (savedNoteId?: string) => void;
  onCancel?: () => void;
  onNoteCreated?: (id: string) => void;
}) {
  const { user } = useAuth();
  const { addNote, updateNote, removeNote, notes, generateNoteId } = useNotes();
  const userProfileState = useUserProfile?.();
  const [loadedProfileName, setLoadedProfileName] = useState<string | null>(null);
  const rawHookName = userProfileState?.displayName;
  const resolvedAuthorName =
    rawHookName && rawHookName !== 'Church Member'
      ? rawHookName
      : loadedProfileName || resolveDisplayName(user, null);
  const defaultReflectionPublic = userProfileState?.defaultReflectionPublic ?? false;

  const [loading, setLoading] = useState(!!existingNoteId);
  const [knownPreachers, setKnownPreachers] = useState<string[]>([]);
  const [knownTags, setKnownTags] = useState<string[]>([]);

  // Generate deterministic ID on mount
  const [localNoteId] = useState(() => existingNoteId || generateNoteId());
  const [resolvedExistingId, setResolvedExistingId] = useState<string | undefined>(existingNoteId);
  const persistedNoteIdRef = useRef<string | undefined>(existingNoteId);
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;

  const [isPhoneViewport, setIsPhoneViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsPhoneViewport(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Composer kind for notes:
  // Sermon note is default, unless explicitly launched from Today's "Write today's reflection"
  const [composerKind, setComposerKind] = useState<'sermon' | 'reflection'>(() =>
    !existingNoteId && planPrefill ? 'reflection' : 'sermon',
  );

  const initialPrefill = !existingNoteId && planPrefill ? planPrefill : undefined;
  const prefillVersesString = initialPrefill ? initialPrefill.verses.join(', ') : '';

  // Note state
  const [title, setTitle] = useState(initialPrefill ? initialPrefill.title : '');
  const [preacher, setPreacher] = useState('');
  const [sermonDate, setSermonDate] = useState<string>(() =>
    initialPrefill?.sermonDate ? initialPrefill.sermonDate : formatTodayIso(),
  );
  const [seriesTitle, setSeriesTitle] = useState(initialPrefill ? initialPrefill.seriesTitle : '');
  const [versesText, setVersesText] = useState(prefillVersesString);
  const [tags, setTags] = useState<string[]>(initialPrefill ? initialPrefill.tags : []);
  const [content, setContent] = useState('');
  const isEmailUnverified = user?.emailVerified === false;
  const [verificationSent, setVerificationSent] = useState(false);

  const [isPublic, setIsPublic] = useState<boolean>(() =>
    initialPrefill && !isEmailUnverified ? defaultReflectionPublic : false,
  );
  const [planId, setPlanId] = useState<string | undefined>(initialPrefill?.planId);
  const [planDay, setPlanDay] = useState<number | undefined>(initialPrefill?.planDay);

  const [fetchedVerses, setFetchedVerses] = useState<string | null>(null);
  const [fetchedScripture, setFetchedScripture] = useState<ScriptureResult | null>(null);
  const [isStoredScripture, setIsStoredScripture] = useState(false);
  // Lock prefilled verses so plan reflections do NOT auto-fetch/save scriptureContent (stays on-demand)
  const [scriptureRefLoaded, setScriptureRefLoaded] = useState(prefillVersesString);
  const [isVersesCollapsed, setIsVersesCollapsed] = useState<boolean>(() => {
    const phone = typeof window !== 'undefined' ? window.innerWidth < 640 : false;
    if (typeof window !== 'undefined' && user?.uid) {
      try {
        const stored = window.localStorage.getItem(
          `sanctuary_editor_scripture_collapsed_${user.uid}`,
        );
        if (stored === 'true') return true;
        if (stored === 'false') return false;
      } catch {
        // Ignore storage errors
      }
    }
    // Default collapsed on mobile (<640px) so writing area stays >=50% on open, and for prefilled reflections
    return phone || Boolean(initialPrefill);
  });
  const preferredVersion = preferredBibleIdProp
    ? normalizeBibleVersion(preferredBibleIdProp)
    : getPreferredBibleVersion();
  const [currentBibleId, setCurrentBibleId] = useState<string>(() => preferredVersion);

  // UI state
  const [isSaving, setIsSaving] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [hasSavedOnce, setHasSavedOnce] = useState(Boolean(existingNoteId));
  const [hasStartedTyping, setHasStartedTyping] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // Default state on phones (<640px): collapsed with slim bar so writing area is >=50% on open
  const [isHeaderCollapsed, setIsHeaderCollapsed] = useState<boolean>(() => {
    const phone = typeof window !== 'undefined' ? window.innerWidth < 640 : false;
    return phone;
  });
  const [isHeaderFocused, setIsHeaderFocused] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDirty = useRef(false);
  const userEditedRef = useRef(false);
  const suppressDirtyCountRef = useRef(0);
  const isInitialLoad = useRef(true);
  const skipAutoSaveOnUnmount = useRef(false);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!isMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isMenuOpen]);

  // Track genuine user changes for auto-save (never mark dirty on programmatic prefill / hydration)
  useEffect(() => {
    if (loading) return;
    if (isInitialLoad.current) {
      isInitialLoad.current = false;
      return;
    }
    if (suppressDirtyCountRef.current > 0) {
      suppressDirtyCountRef.current -= 1;
      return;
    }
    if (!userEditedRef.current) return;
    isDirty.current = true;
  }, [title, preacher, sermonDate, seriesTitle, versesText, tags, content, isPublic, loading, fetchedVerses]);

  const markUserEdited = () => {
    userEditedRef.current = true;
    isDirty.current = true;
  };

  const buildNotePayload = useCallback(
    (state: {
      title: string;
      preacher: string;
      sermonDate: string;
      seriesTitle: string;
      isPublic: boolean;
      content: string;
      verses: string[];
      tags: string[];
      fetchedVerses: string | null;
      bibleVersion: string | null;
      planId?: string;
      planDay?: number;
      authorName?: string;
    }) => ({
      title: state.title,
      ...(state.authorName && state.authorName !== 'Church Member'
        ? { authorName: state.authorName }
        : {}),
      preacher: state.preacher,
      sermonDate: new Date(
        Number(state.sermonDate.split('-')[0]),
        Number(state.sermonDate.split('-')[1]) - 1,
        Number(state.sermonDate.split('-')[2]),
        12,
        0,
        0,
      ),
      seriesTitle: state.seriesTitle,
      isPublic: state.isPublic,
      content: state.content,
      verses: state.verses,
      scriptureContent:
        state.fetchedVerses &&
        state.fetchedVerses !== 'Loading...' &&
        !state.fetchedVerses.startsWith('<i>Failed') &&
        normalizeBibleVersion(state.bibleVersion) !== 'ESV'
          ? state.fetchedVerses
          : null,
      bibleVersion: state.bibleVersion ? normalizeBibleVersion(state.bibleVersion) : null,
      tags: state.tags,
      imageUrls: [],
      ...(state.planId ? { planId: state.planId } : {}),
      ...(state.planDay != null ? { planDay: state.planDay } : {}),
    }),
    [],
  );

  // Refs for auto-save (to avoid stale closures on unmount)
  const lastState = useRef({
    title,
    preacher,
    sermonDate,
    seriesTitle,
    isPublic,
    content,
    verses: versesText
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
    tags,
    localNoteId,
    fetchedVerses,
    bibleVersion: currentBibleId || null,
    planId,
    planDay,
    isReflection: composerKind === 'reflection',
    authorName: resolvedAuthorName,
  });

  useEffect(() => {
    lastState.current = {
      title,
      preacher,
      sermonDate,
      seriesTitle,
      isPublic,
      content,
      verses: versesText
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
      tags,
      localNoteId,
      fetchedVerses,
      bibleVersion: currentBibleId || null,
      planId,
      planDay,
      isReflection: composerKind === 'reflection',
      authorName: resolvedAuthorName,
    };
  }, [
    title,
    preacher,
    sermonDate,
    seriesTitle,
    isPublic,
    content,
    versesText,
    tags,
    localNoteId,
    fetchedVerses,
    currentBibleId,
    planId,
    planDay,
    composerKind,
    resolvedAuthorName,
  ]);

  const canAutosaveSnapshot = useCallback((snapshot: typeof lastState.current) => {
    if (!isDirty.current || !userEditedRef.current) return false;
    if (!snapshot.title.trim()) return false;
    const isUnsavedReflection =
      !persistedNoteIdRef.current && (snapshot.isReflection || Boolean(snapshot.planId));
    if (isUnsavedReflection && !hasVisibleBodyText(snapshot.content)) {
      return false;
    }
    return true;
  }, []);

  // Debounced live autosave while editing (never autosaves blank/untouched reflections)
  useEffect(() => {
    if (loading || isSaving) return;
    if (!canAutosaveSnapshot(lastState.current)) return;

    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
    }

    autosaveTimerRef.current = setTimeout(async () => {
      const snapshot = lastState.current;
      if (!canAutosaveSnapshot(snapshot)) return;
      setIsAutoSaving(true);
      try {
        const payload = buildNotePayload(snapshot);
        // 1:1 plan reflection guard: reuse existing day note if present, never duplicate
        if (!persistedNoteIdRef.current && snapshot.planId && snapshot.planDay != null) {
          const existingDay = findPlanDayNote(notesRef.current, snapshot.planId, snapshot.planDay);
          if (existingDay?.docId) {
            persistedNoteIdRef.current = existingDay.docId;
            setResolvedExistingId(existingDay.docId);
          }
        }
        if (persistedNoteIdRef.current) {
          await updateNote(persistedNoteIdRef.current, payload);
        } else {
          persistedNoteIdRef.current = snapshot.localNoteId;
          setResolvedExistingId(snapshot.localNoteId);
          await addNote(payload, snapshot.localNoteId);
          onNoteCreated?.(snapshot.localNoteId);
        }
        isDirty.current = false;
        setHasSavedOnce(true);
        setLastSavedAt(new Date());
      } catch (err) {
        console.error('Autosave failed:', err);
      } finally {
        setIsAutoSaving(false);
      }
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [
    title,
    preacher,
    sermonDate,
    seriesTitle,
    versesText,
    tags,
    content,
    isPublic,
    fetchedVerses,
    loading,
    isSaving,
    addNote,
    updateNote,
    onNoteCreated,
    buildNotePayload,
    canAutosaveSnapshot,
  ]);

  // Load known preachers/tags and displayName from user profile
  useEffect(() => {
    if (user) {
      fetchUserProfile(user.uid).then((profile) => {
        if (profile) {
          setKnownPreachers(profile.knownPreachers || []);
          setKnownTags(profile.knownTags || []);
          const resolved = resolveDisplayName(user, profile);
          if (resolved !== 'Church Member') {
            setLoadedProfileName(resolved);
          }
        }
      });
    }
  }, [user]);

  const hydrateFromExistingNote = useCallback((note: Note) => {
    suppressDirtyCountRef.current += 1;
    userEditedRef.current = false;
    isDirty.current = false;
    persistedNoteIdRef.current = note.docId;
    setResolvedExistingId(note.docId);
    setHasSavedOnce(true);
    setTitle(note.title);
    setPreacher(note.preacher);
    setSermonDate(
      `${note.sermonDate.getFullYear()}-${String(note.sermonDate.getMonth() + 1).padStart(
        2,
        '0',
      )}-${String(note.sermonDate.getDate()).padStart(2, '0')}`,
    );
    setSeriesTitle(note.seriesTitle || '');
    setVersesText(note.verses.join(', '));
    setTags(note.tags);
    setContent(note.content);
    setIsPublic(note.isPublic);
    setPlanId(note.planId);
    setPlanDay(note.planDay);
    setLastSavedAt(note.updatedAt);
    if (note.planId) {
      setComposerKind('reflection');
    }

    // Lock the initial loaded reference so we don't auto-fetch old notes
    setScriptureRefLoaded(note.verses.join(', '));
    setFetchedScripture(null);
    if (note.scriptureContent) {
      setFetchedVerses(note.scriptureContent);
      setIsStoredScripture(true);
      setCurrentBibleId(normalizeStoredBibleVersion(note.bibleVersion));
    } else if (note.verses.length > 0) {
      setFetchedVerses(null);
      setIsStoredScripture(false);
    }
  }, []);

  useEffect(() => {
    if (existingNoteId && notes.length > 0) {
      const note = notes.find((n) => n.docId === existingNoteId);
      if (note) {
        hydrateFromExistingNote(note);
      }
      setLoading(false);
    } else if (!existingNoteId) {
      // 1:1 plan reflection check if launched directly with planPrefill and an existing day reflection exists
      if (planPrefill && !persistedNoteIdRef.current && !userEditedRef.current && notes.length > 0) {
        const existingDay = findPlanDayNote(notes, planPrefill.planId, planPrefill.planDay);
        if (existingDay?.docId) {
          hydrateFromExistingNote(existingDay);
        }
      }
      setLoading(false);
    }
  }, [existingNoteId, planPrefill, notes, hydrateFromExistingNote]);

  // Switch between Sermon Note and Daily Reflection for new notes
  const activeReflectionPrefill = planPrefill || todayReflectionPrefill;

  const handleSelectComposerKind = (kind: 'sermon' | 'reflection') => {
    if (kind === composerKind) return;
    setComposerKind(kind);

    if (kind === 'reflection' && activeReflectionPrefill) {
      // 1:1 per day: reuse existing reflection if already created, never duplicate
      const existingDay = findPlanDayNote(
        notes,
        activeReflectionPrefill.planId,
        activeReflectionPrefill.planDay,
      );
      if (existingDay?.docId) {
        hydrateFromExistingNote(existingDay);
        if (isPhoneViewport) {
          setIsHeaderCollapsed(true);
        }
        return;
      }

      suppressDirtyCountRef.current += 1;
      userEditedRef.current = false;
      isDirty.current = false;
      const versesJoined = activeReflectionPrefill.verses.join(', ');
      setTitle(activeReflectionPrefill.title);
      setPreacher('');
      setSermonDate(activeReflectionPrefill.sermonDate);
      setSeriesTitle(activeReflectionPrefill.seriesTitle);
      setVersesText(versesJoined);
      setScriptureRefLoaded(versesJoined);
      setIsVersesCollapsed(true);
      setFetchedVerses(null);
      setTags(activeReflectionPrefill.tags);
      setPlanId(activeReflectionPrefill.planId);
      setPlanDay(activeReflectionPrefill.planDay);
      setIsPublic(defaultReflectionPublic);
      // On phones, collapse metadata after Reflection is chosen (all details are prefilled)
      if (isPhoneViewport) {
        setIsHeaderCollapsed(true);
      }
    } else if (kind === 'sermon') {
      suppressDirtyCountRef.current += 1;
      userEditedRef.current = false;
      isDirty.current = false;
      persistedNoteIdRef.current = existingNoteId;
      setResolvedExistingId(existingNoteId);
      setHasSavedOnce(Boolean(existingNoteId));
      setLastSavedAt(null);
      setTitle('');
      setPreacher('');
      setSermonDate(formatTodayIso());
      setSeriesTitle('');
      setVersesText('');
      setScriptureRefLoaded('');
      setFetchedVerses(null);
      setFetchedScripture(null);
      setIsStoredScripture(false);
      setTags([]);
      setPlanId(undefined);
      setPlanDay(undefined);
      setIsPublic(false);
    }
  };

  // Verse auto-tagging
  useEffect(() => {
    const extractedTags = new Set(tags);
    BIBLE_BOOKS.forEach((book) => {
      const regex = new RegExp(`\\b${book}\\b`, 'i');
      if (regex.test(versesText)) {
        extractedTags.add(book.toLowerCase().replace(/\s+/g, ''));
      }
    });
    if (extractedTags.size > tags.length) {
      setTags(Array.from(extractedTags));
    }
  }, [versesText]);

  // Debounced Verse Fetching for Editor
  const handleManualFetch = async () => {
    const versesArr = versesText
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (versesArr.length === 0) return;
    setFetchedVerses('Loading...');
    setFetchedScripture(null);
    setIsStoredScripture(false);
    const result = await fetchBibleText(versesArr.join('; '));
    if (result) {
      setFetchedScripture(result);
      setFetchedVerses(result.html);
      setCurrentBibleId(result.version);
    } else {
      setFetchedScripture(null);
      setFetchedVerses('<i>Failed to load scripture right now.</i>');
      setCurrentBibleId(getPreferredBibleVersion());
    }
    setScriptureRefLoaded('');
  };

  useEffect(() => {
    if (loading) return;
    const versesArr = versesText
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (versesArr.length === 0) {
      setFetchedVerses(null);
      setFetchedScripture(null);
      setIsStoredScripture(false);
      return;
    }

    if (versesText === scriptureRefLoaded) {
      return;
    }

    const timer = setTimeout(() => {
      fetchBibleText(versesArr.join('; ')).then((result) => {
        setIsStoredScripture(false);
        if (result) {
          setFetchedScripture(result);
          setFetchedVerses(result.html);
          setCurrentBibleId(result.version);
        } else {
          setFetchedScripture(null);
          setFetchedVerses('<i>Failed to load scripture right now.</i>');
          setCurrentBibleId(getPreferredBibleVersion());
        }
      });
    }, 1000);
    return () => clearTimeout(timer);
  }, [versesText, scriptureRefLoaded, loading]);

  // Scroll handler for distraction free
  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (e.currentTarget.scrollTop > 100 && !isHeaderCollapsed && !isHeaderFocused) {
      setIsHeaderCollapsed(true);
    }
  };

  // Auto-save on unmount (never autosaves blank/untouched reflections)
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
      }
      if (skipAutoSaveOnUnmount.current) return;
      const state = lastState.current;
      if (!canAutosaveSnapshot(state)) return;

      const payload = buildNotePayload({
        ...state,
        bibleVersion: getPreferredBibleVersion(),
      });

      let targetId = persistedNoteIdRef.current;
      if (!targetId && state.planId && state.planDay != null) {
        targetId = findPlanDayNote(notesRef.current, state.planId, state.planDay)?.docId;
      }

      if (targetId) {
        updateNote(targetId, payload).catch(console.error);
      } else {
        addNote(payload, state.localNoteId)
          .then((ref) => {
            if (onNoteCreated) onNoteCreated(ref.id);
          })
          .catch(console.error);
      }
    };
  }, [addNote, updateNote, onNoteCreated, buildNotePayload, canAutosaveSnapshot]);

  const handleDelete = async () => {
    const targetId = existingNoteId || persistedNoteIdRef.current;
    if (!targetId) return;
    setIsMenuOpen(false);
    if (window.confirm('Are you sure you want to delete this note?')) {
      skipAutoSaveOnUnmount.current = true;
      isDirty.current = false;
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
      await removeNote(targetId);
      if (onSaved) onSaved();
    }
  };

  const handleSave = async () => {
    if (!title.trim()) {
      alert('Title is required');
      return;
    }
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setIsSaving(true);
    try {
      let effectiveAuthorName = resolvedAuthorName;
      if (user && (!effectiveAuthorName || effectiveAuthorName === 'Church Member')) {
        try {
          const freshProfile = await fetchUserProfile(user.uid);
          effectiveAuthorName = resolveDisplayName(user, freshProfile);
        } catch {
          // Keep current fallback if offline
        }
      }

      const noteData = buildNotePayload({
        title,
        authorName: effectiveAuthorName,
        preacher,
        sermonDate,
        seriesTitle,
        verses: versesText
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        tags,
        content,
        isPublic,
        fetchedVerses,
        bibleVersion: currentBibleId || null,
        planId,
        planDay,
      });

      // 1:1 plan reflection guard before creating a new note
      if (!persistedNoteIdRef.current && planId && planDay != null) {
        const existingDay = findPlanDayNote(notesRef.current, planId, planDay);
        if (existingDay?.docId) {
          persistedNoteIdRef.current = existingDay.docId;
          setResolvedExistingId(existingDay.docId);
        }
      }

      const savedId = persistedNoteIdRef.current || localNoteId;
      if (persistedNoteIdRef.current) {
        await updateNote(persistedNoteIdRef.current, noteData);
      } else {
        persistedNoteIdRef.current = localNoteId;
        setResolvedExistingId(localNoteId);
        if (onNoteCreated) onNoteCreated(localNoteId);
        await addNote(noteData, localNoteId);
      }

      setHasSavedOnce(true);
      setLastSavedAt(new Date());
      isDirty.current = false;
      userEditedRef.current = false;
      if (onSaved) onSaved(savedId);
    } catch (err) {
      console.error(err);
      alert('Failed to save');
    } finally {
      setIsSaving(false);
    }
  };

  const handleBack = () => {
    if (onCancel) onCancel();
    else if (onSaved) onSaved(existingNoteId);
  };

  const handleContentChange = (html: string) => {
    markUserEdited();
    setContent(html);
    if (!hasStartedTyping && hasVisibleBodyText(html)) {
      setHasStartedTyping(true);
    }
  };

  const handleToggleScripture = () => {
    setIsVersesCollapsed((prev) => {
      const next = !prev;
      if (!next && fetchedScripture?.fumsToken) {
        reportFums(fetchedScripture.fumsToken);
      }
      if (typeof window !== 'undefined' && user?.uid) {
        try {
          window.localStorage.setItem(
            `sanctuary_editor_scripture_collapsed_${user.uid}`,
            String(next),
          );
        } catch {
          // Ignore storage errors
        }
      }
      return next;
    });
  };

  const handleEditorFocusChange = (focused: boolean) => {
    if (!focused) return;
    if (!hasStartedTyping && hasVisibleBodyText(content)) {
      setHasStartedTyping(true);
    }
    // On phones, once title or passage is filled and user taps into writing body, collapse details automatically
    if (isPhoneViewport && !isHeaderCollapsed && (title.trim() || versesText.trim())) {
      setIsHeaderCollapsed(true);
    }
  };

  const modeLabel = composerKind === 'reflection' ? 'Reflection' : 'Sermon note';
  const showTypeSwitcher = !existingNoteId && Boolean(activeReflectionPrefill);
  const useCompactTypeRow = hasSavedOnce || hasStartedTyping;
  const isNewReflection = !existingNoteId && composerKind === 'reflection';

  return (
    <div
      className="flex flex-col flex-1 min-h-0 bg-background overflow-y-auto"
      onScroll={handleScroll}
      ref={scrollRef}
    >
      {/* Sticky Top Action Bar: ALWAYS visible — [←] [Sermon note ▾ / Hide details ▴] [Autosave] [Save] [⋮] */}
      <div
        data-testid="editor-sticky-bar"
        className="sticky top-0 z-30 shrink-0 w-full border-b border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm"
      >
        <div className="max-w-3xl mx-auto px-3 sm:px-4 h-12 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={handleBack}
              aria-label="Back"
              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>

            <button
              type="button"
              data-testid="details-toggle-btn"
              onClick={() => setIsHeaderCollapsed((c) => !c)}
              aria-expanded={!isHeaderCollapsed}
              aria-label={isHeaderCollapsed ? `${modeLabel} — Show details` : 'Hide details'}
              title={isHeaderCollapsed ? 'Show details' : 'Hide details'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-muted/70 hover:bg-muted text-xs font-semibold text-foreground transition-colors min-w-0 truncate"
            >
              {isHeaderCollapsed ? (
                <>
                  <span className="truncate">{modeLabel}</span>
                  <span className="hidden sm:inline text-muted-foreground font-normal">
                    · Show details
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                </>
              ) : (
                <>
                  <span>Hide details</span>
                  <ChevronUp className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span
              data-testid="last-saved-indicator"
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground font-medium"
            >
              {isSaving || isAutoSaving ? (
                <span>Saving…</span>
              ) : lastSavedAt ? (
                <>
                  <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                  <span className="sm:hidden">Saved</span>
                  <span className="hidden sm:inline">Saved {formatSavedTime(lastSavedAt)}</span>
                </>
              ) : (
                <span className="hidden xs:inline sm:inline">Draft</span>
              )}
            </span>

            <button
              type="button"
              data-testid="sticky-save-btn"
              onClick={handleSave}
              disabled={isSaving}
              aria-label="Save notes"
              className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 bg-primary text-primary-foreground rounded-lg shadow-sm text-xs sm:text-sm font-semibold hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSaving ? 'Saving...' : 'Save'}</span>
            </button>

            {/* Overflow menu with Delete — ONLY on existing saved notes, never on new unsaved notes */}
            {Boolean(existingNoteId || resolvedExistingId) && (
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  aria-label="Note options"
                  aria-expanded={isMenuOpen}
                  onClick={() => setIsMenuOpen((v) => !v)}
                  className="p-1.5 rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>

                {isMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-1.5 w-44 bg-card border border-border rounded-xl shadow-lg py-1 z-40"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDelete}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" /> Delete note
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Details Panel (includes Type Toggle + Metadata so collapsing leaves ONLY the single slim sticky bar) */}
      <div
        data-testid="editor-metadata-panel"
        data-collapsed={String(isHeaderCollapsed)}
        onFocus={() => setIsHeaderFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsHeaderFocused(false);
          }
        }}
        className={`transition-all duration-200 ease-in-out shrink-0 overflow-hidden ${
          isHeaderCollapsed
            ? 'max-h-0 opacity-0 pointer-events-none'
            : 'max-h-[520px] opacity-100'
        }`}
      >
        <div className="max-w-3xl mx-auto px-3 sm:px-4 pt-3 pb-1 space-y-2.5">
          {/* Sermon / Reflection Type Switcher: big cards on fresh creation -> slim ~36px segmented row once typing starts or after first save */}
          {showTypeSwitcher && activeReflectionPrefill && (
            <div data-testid="new-note-type-chooser">
              {useCompactTypeRow ? (
                <div
                  data-testid="compact-type-toggle"
                  role="group"
                  aria-label="Note type"
                  className="grid grid-cols-2 h-9 p-0.5 rounded-lg bg-muted border border-border"
                >
                  <button
                    type="button"
                    onClick={() => handleSelectComposerKind('sermon')}
                    aria-pressed={composerKind === 'sermon'}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors ${
                      composerKind === 'sermon'
                        ? 'bg-background text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5 text-primary" /> Sermon note
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectComposerKind('reflection')}
                    aria-pressed={composerKind === 'reflection'}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors ${
                      composerKind === 'reflection'
                        ? 'bg-background text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <CalendarCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" /> Reflection
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectComposerKind('sermon')}
                    aria-pressed={composerKind === 'sermon'}
                    className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-left transition-all ${
                      composerKind === 'sermon'
                        ? 'bg-primary/10 border-primary ring-1 ring-primary shadow-sm'
                        : 'bg-card border-border hover:bg-muted/50'
                    }`}
                  >
                    <div className="w-7 h-7 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                      <BookOpen className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-foreground leading-tight">
                        Sermon note
                      </p>
                      <p className="text-[10px] text-muted-foreground truncate">
                        Preacher, series &amp; passage
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectComposerKind('reflection')}
                    aria-pressed={composerKind === 'reflection'}
                    className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-left transition-all ${
                      composerKind === 'reflection'
                        ? 'bg-primary/10 border-primary ring-1 ring-primary shadow-sm'
                        : 'bg-card border-border hover:bg-muted/50'
                    }`}
                  >
                    <div className="w-7 h-7 rounded-lg bg-teal-500/15 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                      <CalendarCheck className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-foreground leading-tight">
                        Reflection
                      </p>
                      <p className="text-[10px] text-muted-foreground truncate">
                        Day {activeReflectionPrefill.planDay} ·{' '}
                        {activeReflectionPrefill.verses.join(', ') || 'Today’s reading'}
                      </p>
                    </div>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Metadata Card */}
          <div className="space-y-2.5 bg-card p-3 sm:p-4 rounded-xl border border-border shadow-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
              {/* Hide Preacher / Series / Passage inputs when writing a new Reading Plan Reflection */}
              {!isNewReflection && (
                <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                  <div className="p-1.5 bg-muted rounded-l-lg">
                    <User className="w-3.5 h-3.5 text-muted-foreground" />
                  </div>
                  <input
                    type="text"
                    list="preachers-list"
                    placeholder="Preacher"
                    value={preacher}
                    onChange={(e) => {
                      markUserEdited();
                      setPreacher(e.target.value);
                    }}
                    className="bg-transparent border-none outline-none focus:ring-0 py-1 px-1 text-sm w-full min-w-0"
                  />
                  <datalist id="preachers-list">
                    {knownPreachers.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                </div>
              )}

              <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                <div className="p-1.5 bg-muted rounded-l-lg">
                  <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
                </div>
                <input
                  type="date"
                  value={sermonDate}
                  onChange={(e) => {
                    markUserEdited();
                    setSermonDate(e.target.value);
                  }}
                  className="bg-transparent border-none outline-none focus:ring-0 py-1 px-1 text-sm w-full min-w-0"
                />
              </div>

              {!isNewReflection ? (
                <>
                  <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                    <div className="p-1.5 bg-muted rounded-l-lg">
                      <FolderOpen className="w-3.5 h-3.5 text-muted-foreground" />
                    </div>
                    <input
                      type="text"
                      placeholder="Series"
                      value={seriesTitle}
                      onChange={(e) => {
                        markUserEdited();
                        setSeriesTitle(e.target.value);
                      }}
                      className="bg-transparent border-none outline-none focus:ring-0 py-1 px-1 text-sm w-full min-w-0"
                    />
                  </div>

                  <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                    <div className="p-1.5 bg-muted rounded-l-lg">
                      <BookIcon className="w-3.5 h-3.5 text-muted-foreground" />
                    </div>
                    <input
                      type="text"
                      list="bible-books-list"
                      placeholder="Verses (e.g. John 3:16)"
                      value={versesText}
                      onChange={(e) => {
                        markUserEdited();
                        setVersesText(e.target.value);
                      }}
                      className="bg-transparent border-none outline-none focus:ring-0 py-1 px-1 text-sm w-full min-w-0"
                    />
                    <datalist id="bible-books-list">
                      {BIBLE_BOOKS.map((b) => (
                        <option key={b} value={b} />
                      ))}
                    </datalist>
                    <button
                      type="button"
                      className="p-1 hover:bg-muted-foreground/10 rounded transition-colors shrink-0"
                      title="Fetch Scripture"
                      onClick={handleManualFetch}
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-muted-foreground hover:text-primary" />
                    </button>
                  </div>
                </>
              ) : (
                versesText && (
                  <div
                    data-testid="reflection-readings-summary"
                    className="inline-flex items-center gap-2 bg-teal-500/10 text-teal-700 dark:text-teal-300 border border-teal-500/25 rounded-lg px-3 py-1.5 text-xs font-semibold"
                  >
                    <BookIcon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{versesText}</span>
                  </div>
                )
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-border/70">
              <div className="flex items-center gap-1.5 flex-wrap min-h-[1.5rem] flex-1 min-w-[160px]">
                <Hash className="w-3.5 h-3.5 text-muted-foreground" />
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 bg-primary/10 text-primary rounded-full text-[11px] flex items-center gap-1 group"
                  >
                    #{tag}
                    <button
                      type="button"
                      onClick={() => {
                        markUserEdited();
                        setTags(tags.filter((t) => t !== tag));
                      }}
                      className="opacity-60 hover:opacity-100"
                    >
                      &times;
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  list="tags-list"
                  placeholder="Add tag..."
                  className="bg-transparent text-xs border-none outline-none min-w-[80px] flex-1"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const val = e.currentTarget.value.trim().replace(/^#/, '');
                      if (val && !tags.includes(val)) {
                        markUserEdited();
                        setTags([...tags, val]);
                        e.currentTarget.value = '';
                      }
                    }
                  }}
                />
                <datalist id="tags-list">
                  {knownTags
                    .filter((t) => !tags.includes(t))
                    .map((t) => (
                      <option key={t} value={t} />
                    ))}
                </datalist>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label
                  title={
                    isEmailUnverified
                      ? 'Verify your email to share notes with the group'
                      : isPublic
                        ? 'Shared with group — visible in Community'
                        : 'Private — only visible to you'
                  }
                  className={`flex items-center gap-1.5 text-xs font-medium shrink-0 ${
                    isEmailUnverified
                      ? 'text-muted-foreground cursor-not-allowed opacity-75'
                      : 'text-foreground cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isEmailUnverified ? false : isPublic}
                    disabled={isEmailUnverified}
                    onChange={(e) => {
                      if (isEmailUnverified) return;
                      markUserEdited();
                      setIsPublic(e.target.checked);
                    }}
                    className="rounded border-border text-primary focus:ring-primary w-3.5 h-3.5 disabled:opacity-50"
                  />
                  {isPublic && !isEmailUnverified ? (
                    <Globe className="w-3.5 h-3.5 text-primary" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-muted-foreground" />
                  )}
                  <span>Share with group</span>
                </label>
                {isEmailUnverified && user && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await sendEmailVerification(user);
                        setVerificationSent(true);
                      } catch {
                        // Ignore resend errors
                      }
                    }}
                    className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:underline"
                  >
                    {verificationSent ? 'Verification sent' : 'Verify email to share'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Title + Writing Canvas — always visible on first screen (>=50% SE viewport) */}
      <div className="max-w-3xl w-full mx-auto flex-1 min-h-[55vh] relative z-10 pt-2.5 pb-24 px-3 sm:px-4">
        <input
          type="text"
          placeholder={isNewReflection ? 'Reflection Title *' : 'Sermon Title *'}
          value={title}
          onChange={(e) => {
            markUserEdited();
            setTitle(e.target.value);
          }}
          className="w-full text-xl sm:text-2xl font-bold bg-transparent border-b border-border/70 pb-2 mb-2.5 outline-none placeholder:text-muted-foreground focus:border-primary transition-colors"
        />

        {fetchedVerses && (
          <div className="mb-3 bg-card border border-border rounded-xl shadow-sm overflow-hidden animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center justify-between bg-muted/40 border-b border-transparent">
              <button
                type="button"
                data-testid="scripture-ref-toggle"
                aria-expanded={!isVersesCollapsed}
                onClick={handleToggleScripture}
                className="flex-1 flex items-center justify-between p-2.5 sm:p-3 hover:bg-muted text-xs sm:text-sm font-semibold transition-colors text-left"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <BookIcon className="w-4 h-4 text-primary" />
                  <span>
                    Scripture Reference (
                    {getBibleVersionShortLabel(fetchedScripture?.version || currentBibleId)}
                    )
                  </span>
                  {isStoredScripture && (
                    <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                      saved
                    </span>
                  )}
                </div>
                {isVersesCollapsed ? (
                  <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
                ) : (
                  <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0" />
                )}
              </button>
              {isStoredScripture &&
                getBibleVersionShortLabel(currentBibleId) !== preferredVersion &&
                versesText.trim() && (
                  <button
                    type="button"
                    onClick={handleManualFetch}
                    className="mr-2.5 px-2.5 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 text-[11px] font-semibold transition-colors shrink-0"
                  >
                    Load {preferredVersion}
                  </button>
                )}
            </div>
            {!isVersesCollapsed && (
              <div className="p-4 bg-background/50 border-t border-border max-h-[40vh] overflow-y-auto">
                <ScriptureFallbackBanner
                  fallback={fetchedScripture?.fallback}
                  fallbackReason={fetchedScripture?.fallbackReason}
                />
                <div
                  className="prose dark:prose-invert prose-sm max-w-none text-muted-foreground"
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(fetchedVerses) }}
                />
                {fetchedScripture && (
                  <ScriptureCopyrightFooter scripture={fetchedScripture} compact />
                )}
              </div>
            )}
          </div>
        )}

        <TipTapEditor
          content={content}
          onChange={handleContentChange}
          onFocusChange={handleEditorFocusChange}
        />
      </div>
    </div>
  );
}
