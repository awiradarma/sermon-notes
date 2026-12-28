import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, useUserProfile, resolveDisplayName } from '../../lib/hooks';
import {
  clearActiveNewDraftPointer,
  clearEditorDraft,
  doesDraftDifferFromNote,
  loadActiveNewDraft,
  loadEditorDraft,
  saveEditorDraft,
  type EditorDraft,
} from '../../lib/draftStorage';
import { useOnlineStatus } from '../../lib/networkStatus';
import {
  clearNoteOpenTapMark,
  getMsSinceNoteOpenTap,
  getPerfNow,
  recordTrace,
} from '../../lib/perfTrace';
import { useNoteSyncStatus } from '../../lib/writeQueue';
import {
  isSameViewportMetrics,
  readClampedViewportMetrics,
  type ViewportMetrics,
} from '../../lib/viewport';
import {
  fetchBibleText,
  getBibleVersionShortLabel,
  getCachedScripture,
  getPreferredBibleVersion,
  normalizeBibleVersion,
  normalizeScriptureCacheKey,
  normalizeStoredBibleVersion,
  reportFums,
  setCachedScripture,
  type BibleVersionCode,
  type ScriptureResult,
} from '../../lib/bibleApi';
import {
  ScriptureCopyrightFooter,
  ScriptureFallbackBanner,
} from '../common/ScriptureFooter';
import { SyncDetailSheet } from '../common/SyncDetailSheet';
import {
  TipTapEditor,
  type EditorViewportSnapshot,
  type TipTapEditorHandle,
} from './TipTapEditor';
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
  X,
  Loader2,
  AlertCircle,
  CloudOff,
  Smartphone,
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

function formatShortIsoDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  const localDate = new Date(y, m - 1, d, 12, 0, 0);
  if (Number.isNaN(localDate.getTime())) return iso;
  return localDate.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const BIBLE_BOOK_PATTERNS = BIBLE_BOOKS.map((book) => ({
  tag: book.toLowerCase().replace(/\s+/g, ''),
  regex: new RegExp(`\\b${book}\\b`, 'i'),
}));

const BIBLE_BOOK_DATALIST_OPTIONS = BIBLE_BOOKS.map((b) => <option key={b} value={b} />);

function hasVisibleBodyText(html: string): boolean {
  return html.replace(/<[^>]+>/g, '').trim().length > 0;
}

function parseVerseReferences(raw: string): string[] {
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function isPhoneWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 640 || (window.innerWidth < 900 && window.innerHeight < 500);
}

function readViewportMetrics(): ViewportMetrics {
  return readClampedViewportMetrics();
}

type ScriptureStatus = 'idle' | 'loading' | 'loaded' | 'error' | 'offline';

export const LOCAL_DRAFT_DEBOUNCE_MS = 1500;
export const ONLINE_AUTOSAVE_DEBOUNCE_MS = 15_000;
export const EDITOR_WATCHDOG_MS = 1500;

export function EditorView({
  existingNoteId,
  preferredBibleId: preferredBibleIdProp,
  planPrefill,
  todayReflectionPrefill,
  onFocusModeChange,
  onDirtyChange,
  onSaved,
  onCancel,
  onNoteCreated,
}: {
  existingNoteId?: string;
  preferredBibleId?: string | null;
  planPrefill?: PlanReflectionPrefill;
  todayReflectionPrefill?: PlanReflectionPrefill;
  onFocusModeChange?: (active: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (savedNoteId?: string) => void;
  onCancel?: () => void;
  onNoteCreated?: (id: string) => void;
}) {
  const { user } = useAuth();
  const online = useOnlineStatus();
  const notesHook = useNotes();
  const { addNote, updateNote, removeNote, notes, generateNoteId } = notesHook;
  const userProfileState = useUserProfile?.();
  const rawHookName = userProfileState?.displayName;
  const resolvedAuthorName =
    rawHookName && rawHookName !== 'Church Member'
      ? rawHookName
      : resolveDisplayName(user, userProfileState?.profile ?? null);
  const defaultReflectionPublic = userProfileState?.defaultReflectionPublic ?? false;
  const knownPreachers =
    userProfileState?.knownPreachers ?? userProfileState?.profile?.knownPreachers ?? [];
  const knownTags =
    userProfileState?.knownTags ?? userProfileState?.profile?.knownTags ?? [];

  // Restore any local-first draft (crash/reload/offline recovery) before Firestore hydration
  const [restoredDraft] = useState<EditorDraft | null>(() => {
    if (!user?.uid) return null;
    if (existingNoteId) {
      return loadEditorDraft(user.uid, existingNoteId);
    }
    const activeNew = loadActiveNewDraft(user.uid);
    if (!activeNew) return null;
    if (planPrefill) {
      return activeNew.planId === planPrefill.planId && activeNew.planDay === planPrefill.planDay
        ? activeNew
        : null;
    }
    return activeNew;
  });

  const [loading, setLoading] = useState(Boolean(existingNoteId) && !restoredDraft);

  // Generate deterministic ID on mount (reuse restored draft's noteId if recovering)
  const [localNoteId] = useState(
    () => existingNoteId || restoredDraft?.noteId || generateNoteId(),
  );
  const [resolvedExistingId, setResolvedExistingId] = useState<string | undefined>(existingNoteId);
  const persistedNoteIdRef = useRef<string | undefined>(
    existingNoteId || (restoredDraft?.hasSubmittedSave ? restoredDraft.noteId : undefined),
  );
  const hydratedNoteIdRef = useRef<string | null>(
    existingNoteId && restoredDraft ? existingNoteId : null,
  );
  const createdInSessionRef = useRef(false);
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;

  // Focused per-note sync subscription (never re-renders EditorView on unrelated notes or draft saves)
  const activeNoteId = resolvedExistingId || existingNoteId || localNoteId;
  const noteSyncStatus = useNoteSyncStatus(user?.uid ?? null, activeNoteId);

  // Viewport & phone focus mode metrics (rAF-throttled on scroll/resize, no-op equality guarded)
  const [isPhoneViewport, setIsPhoneViewport] = useState<boolean>(() => isPhoneWindow());
  const [viewportMetrics, setViewportMetrics] = useState<ViewportMetrics>(() =>
    readViewportMetrics(),
  );
  const [isBodyFocused, setIsBodyFocused] = useState(false);
  const isBodyFocusedRef = useRef(isBodyFocused);
  useEffect(() => {
    isBodyFocusedRef.current = isBodyFocused;
  }, [isBodyFocused]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let resumeRafId: number | null = null;
    let viewportRafId: number | null = null;
    let lastPhone = isPhoneWindow();
    let lastMetrics = readViewportMetrics();

    const syncViewport = (fromResume: boolean) => {
      const phone = isPhoneWindow();
      const prevMetrics = lastMetrics;
      const rawVv = window.visualViewport;
      const metrics = readViewportMetrics();
      if (phone !== lastPhone) {
        lastPhone = phone;
        setIsPhoneViewport(phone);
      }
      if (!isSameViewportMetrics(lastMetrics, metrics)) {
        lastMetrics = metrics;
        setViewportMetrics(metrics);
      }

      if (fromResume) {
        recordTrace('resume.event', {
          meta: {
            beforeH: prevMetrics.height,
            afterH: metrics.height,
            beforeTop: prevMetrics.offsetTop,
            afterTop: metrics.offsetTop,
            focusMode: isBodyFocusedRef.current,
            kbOpen: metrics.keyboardOpen,
          },
        });
      }

      // Immediate degenerate-viewport recovery: if raw visualViewport reports height <= 0
      // (truly collapsed viewport that cannot display content) while in phone focus mode,
      // exit focus mode cleanly; stale offsetTop with valid height > 0 is clamped on-screen.
      const degenerateRawViewport = Boolean(
        rawVv && (!Number.isFinite(rawVv.height) || rawVv.height <= 0),
      );
      if (degenerateRawViewport && isBodyFocusedRef.current) {
        returnToFocusModeRef.current = false;
        editorHandleRef.current?.blur();
        setIsBodyFocused(false);
        setWatchdogReason('degenerate_viewport');
        setWatchdogVisible(true);
        recordTrace('watchdog.triggered', {
          meta: {
            view: 'editor',
            reason: 'degenerate_viewport',
            rawH: rawVv?.height ?? 0,
            rawTop: rawVv?.offsetTop ?? 0,
          },
        });
      }

      // On PWA resume (e.g. switching back from Apple Notes), if iOS dismissed the keyboard
      // (visualViewport height ≈ innerHeight) while body focus state stayed true, exit focus mode cleanly.
      if (
        fromResume &&
        phone &&
        isBodyFocusedRef.current &&
        window.visualViewport &&
        !metrics.keyboardOpen
      ) {
        returnToFocusModeRef.current = false;
        editorHandleRef.current?.blur();
        setIsBodyFocused(false);
      }
    };

    let viewportTrailingPending = false;
    const handleResizeOrScroll = () => {
      if (typeof window.requestAnimationFrame === 'function') {
        if (viewportRafId !== null) {
          viewportTrailingPending = true;
          return;
        }
        // Leading-edge sync for 0ms resize responsiveness; coalesce burst events to 1 trailing rAF check
        syncViewport(false);
        viewportRafId = window.requestAnimationFrame(() => {
          viewportRafId = null;
          if (viewportTrailingPending) {
            viewportTrailingPending = false;
            syncViewport(false);
          }
        });
      } else {
        syncViewport(false);
      }
    };
    const handleResume = () => {
      syncViewport(true);
      if (typeof window.requestAnimationFrame === 'function') {
        if (resumeRafId !== null && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(resumeRafId);
        }
        resumeRafId = window.requestAnimationFrame(() => {
          resumeRafId = null;
          syncViewport(true);
        });
      }
    };
    const handleWindowFocus = () => {
      // Only re-clamp viewport metrics on window.focus — NEVER blur the body editor here,
      // because iOS Safari can fire window.focus while focusing contenteditable before
      // visualViewport shrinks (keyboardOpen is still false for ~250ms).
      syncViewport(false);
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleResume();
      }
    };

    syncViewport(false);
    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('orientationchange', handleResizeOrScroll);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.visualViewport?.addEventListener('resize', handleResizeOrScroll);
    window.visualViewport?.addEventListener('scroll', handleResizeOrScroll);
    return () => {
      if (viewportRafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(viewportRafId);
      }
      if (resumeRafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(resumeRafId);
      }
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('orientationchange', handleResizeOrScroll);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.visualViewport?.removeEventListener('resize', handleResizeOrScroll);
      window.visualViewport?.removeEventListener('scroll', handleResizeOrScroll);
    };
  }, []);

  // Composer kind for notes:
  // Sermon note is default, unless explicitly launched from Today's "Write today's reflection"
  const [composerKind, setComposerKind] = useState<'sermon' | 'reflection'>(() => {
    if (restoredDraft?.composerKind) return restoredDraft.composerKind;
    if (restoredDraft?.planId) return 'reflection';
    return !existingNoteId && planPrefill ? 'reflection' : 'sermon';
  });

  const initialPrefill = !existingNoteId && planPrefill ? planPrefill : undefined;
  const prefillVersesString =
    restoredDraft?.versesText ?? (initialPrefill ? initialPrefill.verses.join(', ') : '');

  // Note state (hydrated from local draft first if recovering from reload/crash/offline)
  const [title, setTitle] = useState(
    restoredDraft ? restoredDraft.title : initialPrefill ? initialPrefill.title : '',
  );
  const [preacher, setPreacher] = useState(restoredDraft ? restoredDraft.preacher : '');
  const [sermonDate, setSermonDate] = useState<string>(() =>
    restoredDraft?.sermonDate
      ? restoredDraft.sermonDate
      : initialPrefill?.sermonDate
        ? initialPrefill.sermonDate
        : formatTodayIso(),
  );
  const [seriesTitle, setSeriesTitle] = useState(
    restoredDraft ? restoredDraft.seriesTitle : initialPrefill ? initialPrefill.seriesTitle : '',
  );
  const [versesText, setVersesText] = useState(prefillVersesString);
  const [tags, setTags] = useState<string[]>(
    restoredDraft ? restoredDraft.tags : initialPrefill ? initialPrefill.tags : [],
  );
  // External content prop + explicit hydration version for TipTapEditor
  // (only incremented on genuine hydration/restore/reset, NEVER on typing or toolbar edits)
  const [editorExternalContent, setEditorExternalContent] = useState(
    restoredDraft ? restoredDraft.content : '',
  );
  const [editorContentVersion, setEditorContentVersion] = useState(0);
  const contentRef = useRef<string>(restoredDraft ? restoredDraft.content : '');
  const [isPublic, setIsPublic] = useState<boolean>(() =>
    restoredDraft ? restoredDraft.isPublic : initialPrefill ? defaultReflectionPublic : false,
  );
  const [planId, setPlanId] = useState<string | undefined>(
    restoredDraft ? restoredDraft.planId : initialPrefill?.planId,
  );
  const [planDay, setPlanDay] = useState<number | undefined>(
    restoredDraft ? restoredDraft.planDay : initialPrefill?.planDay,
  );

  // Preferred translation
  const preferredVersion: BibleVersionCode = preferredBibleIdProp
    ? normalizeBibleVersion(preferredBibleIdProp)
    : getPreferredBibleVersion();

  // Scripture display & fetch state (decoupled from persistence/autosave)
  const [fetchedVerses, setFetchedVerses] = useState<string | null>(null);
  const [fetchedScripture, setFetchedScripture] = useState<ScriptureResult | null>(null);
  const [isStoredScripture, setIsStoredScripture] = useState(false);
  const [scriptureStatus, setScriptureStatus] = useState<ScriptureStatus>('idle');
  const [scriptureError, setScriptureError] = useState<string | null>(null);
  const [currentBibleId, setCurrentBibleId] = useState<BibleVersionCode>(() => preferredVersion);

  // Deduplication refs (in-memory session cache itself lives at module level in bibleApi.ts
  // so ESV and non-ESV passages survive EditorView unmount/remount within the same session
  // without ever writing ESV text to persistent storage).
  const lastFetchedKeyRef = useRef<string>('');
  const inFlightKeyRef = useRef<string>('');
  const scriptureFetchSeqRef = useRef<number>(0);
  // Skip debounced auto-fetch only for untouched prefilled/hydrated refs; View/expand always fetches on demand
  const skipDebouncedAutoFetchKeyRef = useRef<string>(
    prefillVersesString
      ? normalizeScriptureCacheKey(
          preferredVersion,
          parseVerseReferences(prefillVersesString).join('; '),
        )
      : '',
  );

  // Desktop inline collapsible Scripture panel preference (never hides the passage affordance)
  const [isVersesCollapsed, setIsVersesCollapsed] = useState<boolean>(() => {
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
    return Boolean(initialPrefill);
  });

  // Phone sheets, sync detail sheet, and blank-screen watchdog recovery state
  const [isScriptureSheetOpen, setIsScriptureSheetOpen] = useState(false);
  const [isDetailsSheetOpen, setIsDetailsSheetOpen] = useState(false);
  const [isSyncDetailOpen, setIsSyncDetailOpen] = useState(false);
  const [watchdogVisible, setWatchdogVisible] = useState(false);
  const [watchdogReason, setWatchdogReason] = useState<string | null>(null);
  const [recoveryRenderTick, setRecoveryRenderTick] = useState(0);
  const hasPaintedEditorRef = useRef(false);
  const focusVersesOnOpenRef = useRef(false);
  const returnToFocusModeRef = useRef(false);
  const savedEditorSnapshotRef = useRef<EditorViewportSnapshot | null>(null);
  const savedOuterScrollTopRef = useRef<number>(0);

  // UI state
  const [isSaving, setIsSaving] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [hasSavedOnce, setHasSavedOnce] = useState(
    Boolean(existingNoteId || restoredDraft?.hasSubmittedSave),
  );
  const [hasLocalDraft, setHasLocalDraft] = useState(Boolean(restoredDraft));
  const [localSyncError, setLocalSyncError] = useState<string | null>(null);
  const [hasStartedTyping, setHasStartedTyping] = useState(
    Boolean(restoredDraft && hasVisibleBodyText(restoredDraft.content)),
  );
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(() =>
    restoredDraft?.savedLocallyAt ? new Date(restoredDraft.savedLocallyAt) : null,
  );
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // Desktop inline collapsible Details panel
  const [isHeaderCollapsed, setIsHeaderCollapsed] = useState<boolean>(() => isPhoneWindow());
  const [isHeaderFocused, setIsHeaderFocused] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const versesInputRef = useRef<HTMLInputElement>(null);
  const editorHandleRef = useRef<TipTapEditorHandle>(null);
  const localDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleDraftCallbackIdRef = useRef<number | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDirty = useRef(Boolean(restoredDraft && !restoredDraft.hasSubmittedSave));
  const userEditedRef = useRef(Boolean(restoredDraft && !restoredDraft.hasSubmittedSave));
  const dirtyNotifiedRef = useRef(false);
  const hasStartedTypingRef = useRef(
    Boolean(restoredDraft && hasVisibleBodyText(restoredDraft.content)),
  );
  const hasLocalDraftRef = useRef(Boolean(restoredDraft));
  const suppressDirtyCountRef = useRef(0);
  const isInitialLoad = useRef(true);
  const skipAutoSaveOnUnmount = useRef(false);
  const loadingRef = useRef(loading);
  const isSavingRef = useRef(isSaving);
  const onlineRef = useRef(online);
  useEffect(() => {
    loadingRef.current = loading;
    isSavingRef.current = isSaving;
    onlineRef.current = online;
    hasLocalDraftRef.current = hasLocalDraft;
    hasStartedTypingRef.current = hasStartedTyping;
  }, [loading, isSaving, online, hasLocalDraft, hasStartedTyping]);

  // Derived passage values (memoized so unrelated state changes do not re-parse references)
  const parsedVerses = useMemo(() => parseVerseReferences(versesText), [versesText]);
  const normalizedVersesQuery = useMemo(() => parsedVerses.join('; '), [parsedVerses]);
  const hasPassage = parsedVerses.length > 0;
  const desiredFetchKey = useMemo(
    () =>
      normalizedVersesQuery
        ? normalizeScriptureCacheKey(preferredVersion, normalizedVersesQuery)
        : '',
    [normalizedVersesQuery, preferredVersion],
  );
  const sanitizedFetchedVerses = useMemo(
    () => (fetchedVerses ? sanitizeHtml(fetchedVerses) : ''),
    [fetchedVerses],
  );

  // Active phone keyboard-open focus mode
  const isPhoneFocusMode =
    isPhoneViewport &&
    !isDetailsSheetOpen &&
    (isBodyFocused || (isScriptureSheetOpen && returnToFocusModeRef.current));

  // Blank-screen watchdog & mount/first-paint instrumentation:
  // Never let the user sit on a white screen >2s (triggers auto-recovery at 1.5s or on degenerate viewport)
  useEffect(() => {
    const mountPerf = getPerfNow();
    recordTrace('editor.mount', {
      meta: {
        isExisting: Boolean(existingNoteId),
        hasDraft: Boolean(restoredDraft),
        loading: loadingRef.current,
        sinceTapMs: getMsSinceNoteOpenTap() ?? null,
      },
    });

    const markFirstPaint = () => {
      if (hasPaintedEditorRef.current || loadingRef.current) return;
      hasPaintedEditorRef.current = true;
      setWatchdogVisible(false);
      setWatchdogReason(null);
      recordTrace('editor.first_paint', {
        durationMs: getPerfNow() - mountPerf,
        meta: {
          sinceTapMs: getMsSinceNoteOpenTap() ?? null,
          contentBytes: contentRef.current.length,
        },
      });
      clearNoteOpenTapMark();
    };

    let rafId: number | null = null;
    let fallbackPaintTimer: ReturnType<typeof setTimeout> | null = null;
    if (!loading) {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(markFirstPaint);
      } else {
        fallbackPaintTimer = setTimeout(markFirstPaint, 0);
      }
    }

    const watchdogTimer = setTimeout(() => {
      const clamped = readViewportMetrics();
      const rawVv = typeof window !== 'undefined' ? window.visualViewport : undefined;
      const degenerateRawViewport = Boolean(
        rawVv && (!Number.isFinite(rawVv.height) || rawVv.height <= 0),
      );
      if (loadingRef.current || !hasPaintedEditorRef.current || degenerateRawViewport) {
        const reason = degenerateRawViewport
          ? 'degenerate_viewport'
          : loadingRef.current
            ? 'stuck_loading'
            : 'no_paint';
        returnToFocusModeRef.current = false;
        setIsBodyFocused(false);
        setViewportMetrics(clamped);
        setLoading(false);
        setWatchdogReason(reason);
        setWatchdogVisible(true);
        setRecoveryRenderTick((t) => t + 1);
        recordTrace('watchdog.triggered', {
          durationMs: EDITOR_WATCHDOG_MS,
          meta: { view: 'editor', reason, clampedH: clamped.height, clampedTop: clamped.offsetTop },
        });
      }
    }, EDITOR_WATCHDOG_MS);

    return () => {
      clearTimeout(watchdogTimer);
      if (fallbackPaintTimer !== null) {
        clearTimeout(fallbackPaintTimer);
      }
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [existingNoteId, restoredDraft, loading, recoveryRenderTick]);

  // Notify parent (App) to hide AppShell header & EmailVerificationBanner in focus mode
  useEffect(() => {
    onFocusModeChange?.(isPhoneFocusMode);
  }, [isPhoneFocusMode, onFocusModeChange]);

  useEffect(() => {
    return () => {
      onFocusModeChange?.(false);
      onDirtyChange?.(false);
    };
  }, [onFocusModeChange, onDirtyChange]);

  // Keep latest sheet/panel visibility in a ref for async fetch completion FUMS reporting
  const isScriptureVisibleRef = useRef(false);
  isScriptureVisibleRef.current = isPhoneViewport
    ? isScriptureSheetOpen
    : !isVersesCollapsed;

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

  // Focus Verses input when requested on Details open
  useEffect(() => {
    if (!focusVersesOnOpenRef.current) return;
    const isOpen = isPhoneViewport ? isDetailsSheetOpen : !isHeaderCollapsed;
    if (!isOpen) return;
    focusVersesOnOpenRef.current = false;
    const focusInput = () => {
      versesInputRef.current?.focus();
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(focusInput);
    } else {
      focusInput();
    }
  }, [isDetailsSheetOpen, isHeaderCollapsed, isPhoneViewport]);

  // Track genuine user changes for auto-save (never mark dirty on scripture display fetches or hydration)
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
  }, [title, preacher, sermonDate, seriesTitle, versesText, tags, isPublic, loading]);

  const markUserEdited = useCallback(() => {
    userEditedRef.current = true;
    isDirty.current = true;
    if (!dirtyNotifiedRef.current) {
      dirtyNotifiedRef.current = true;
      onDirtyChange?.(true);
    }
  }, [onDirtyChange]);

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
      isFallback?: boolean;
      bibleVersion: string | null;
      planId?: string;
      planDay?: number;
      authorName?: string;
    }) => {
      const normalizedVersion = state.bibleVersion
        ? normalizeBibleVersion(state.bibleVersion)
        : null;
      return {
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
          !state.isFallback &&
          normalizedVersion !== 'ESV'
            ? state.fetchedVerses
            : null,
        bibleVersion: normalizedVersion,
        tags: state.tags,
        imageUrls: [],
        ...(state.planId ? { planId: state.planId } : {}),
        ...(state.planDay != null ? { planDay: state.planDay } : {}),
      };
    },
    [],
  );

  // Refs for auto-save & local draft persistence (avoid stale closures on visibilitychange/pagehide/unmount)
  const lastState = useRef({
    title,
    preacher,
    sermonDate,
    seriesTitle,
    versesText,
    isPublic,
    content: contentRef.current,
    verses: parsedVerses,
    tags,
    localNoteId,
    fetchedVerses,
    isFallback: Boolean(fetchedScripture?.fallback),
    bibleVersion: currentBibleId || null,
    planId,
    planDay,
    composerKind,
    isReflection: composerKind === 'reflection',
    authorName: resolvedAuthorName,
  });

  useEffect(() => {
    lastState.current = {
      title,
      preacher,
      sermonDate,
      seriesTitle,
      versesText,
      isPublic,
      content: contentRef.current,
      verses: parsedVerses,
      tags,
      localNoteId,
      fetchedVerses,
      isFallback: Boolean(fetchedScripture?.fallback),
      bibleVersion: currentBibleId || null,
      planId,
      planDay,
      composerKind,
      isReflection: composerKind === 'reflection',
      authorName: resolvedAuthorName,
    };
  }, [
    title,
    preacher,
    sermonDate,
    seriesTitle,
    isPublic,
    versesText,
    parsedVerses,
    tags,
    localNoteId,
    fetchedVerses,
    fetchedScripture,
    currentBibleId,
    planId,
    planDay,
    composerKind,
    resolvedAuthorName,
  ]);

  const isCurrentNotePending = Boolean(
    noteSyncStatus.isPending || notesHook.pendingNoteIds?.has(activeNoteId),
  );
  const isCurrentNotePendingRef = useRef(isCurrentNotePending);
  useEffect(() => {
    isCurrentNotePendingRef.current = isCurrentNotePending;
  }, [isCurrentNotePending]);

  const syncBodyFromEditor = useCallback((): string => {
    const liveHtml = editorHandleRef.current?.getHTML?.();
    if (typeof liveHtml === 'string') {
      contentRef.current = liveHtml;
      lastState.current.content = liveHtml;
    }
    return contentRef.current;
  }, []);

  const cancelScheduledDraftTimers = useCallback(() => {
    if (localDraftTimerRef.current) {
      clearTimeout(localDraftTimerRef.current);
      localDraftTimerRef.current = null;
    }
    if (
      idleDraftCallbackIdRef.current !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      window.cancelIdleCallback(idleDraftCallbackIdRef.current);
      idleDraftCallbackIdRef.current = null;
    }
  }, []);

  const persistLocalDraftNow = useCallback(
    (options?: { submittedSave?: boolean; targetNoteId?: string; silentStatusUpdate?: boolean }): boolean => {
      if (!user?.uid) return false;
      const submittedSave = Boolean(options?.submittedSave);
      // Never resurrect a previously cleared/synced draft when there are no dirty unsaved edits
      if (!submittedSave && (!userEditedRef.current || !isDirty.current)) return false;

      const latestContent = syncBodyFromEditor();
      const snapshot = { ...lastState.current, content: latestContent };
      const noteId = options?.targetNoteId || persistedNoteIdRef.current || snapshot.localNoteId;
      const isStillUnsavedNewNote = !existingNoteId && !persistedNoteIdRef.current && !submittedSave;

      const persistStart = getPerfNow();
      const saved = saveEditorDraft({
        noteId,
        userId: user.uid,
        isNewNote: isStillUnsavedNewNote,
        composerKind: snapshot.composerKind,
        title: snapshot.title,
        preacher: snapshot.preacher,
        sermonDate: snapshot.sermonDate,
        seriesTitle: snapshot.seriesTitle,
        versesText: snapshot.versesText,
        tags: snapshot.tags,
        content: latestContent,
        isPublic: snapshot.isPublic,
        planId: snapshot.planId,
        planDay: snapshot.planDay,
        bibleVersion: snapshot.bibleVersion,
        savedLocallyAt: Date.now(),
        hasSubmittedSave: submittedSave,
      });
      recordTrace('draft.persist', {
        durationMs: getPerfNow() - persistStart,
        meta: {
          bytes: latestContent.length,
          skipped: !saved,
          submitted: submittedSave,
        },
      });
      if (saved && (!options?.silentStatusUpdate || !hasLocalDraftRef.current)) {
        hasLocalDraftRef.current = true;
        setHasLocalDraft(true);
        setLastSavedAt(new Date());
      }
      return saved;
    },
    [user?.uid, existingNoteId, syncBodyFromEditor],
  );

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

  const runOnlineAutosave = useCallback(async () => {
    const latestContent = syncBodyFromEditor();
    const snapshot = { ...lastState.current, content: latestContent };
    if (!canAutosaveSnapshot(snapshot)) return;
    // Always persist the local draft first
    persistLocalDraftNow();
    // Do not queue another Firestore write while offline or while a write for this note is already pending
    if (!onlineRef.current || isCurrentNotePendingRef.current) return;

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
        persistLocalDraftNow({ submittedSave: true, targetNoteId: persistedNoteIdRef.current });
        await updateNote(persistedNoteIdRef.current, payload, { isAutosave: true });
      } else {
        persistedNoteIdRef.current = snapshot.localNoteId;
        createdInSessionRef.current = true;
        setResolvedExistingId(snapshot.localNoteId);
        if (user?.uid) {
          clearActiveNewDraftPointer(user.uid, snapshot.localNoteId);
        }
        persistLocalDraftNow({ submittedSave: true, targetNoteId: snapshot.localNoteId });
        await addNote(payload, snapshot.localNoteId, { isAutosave: true });
        onNoteCreated?.(snapshot.localNoteId);
      }
      isDirty.current = false;
      userEditedRef.current = false;
      dirtyNotifiedRef.current = false;
      onDirtyChange?.(false);
      setHasSavedOnce(true);
      setLocalSyncError(null);
      setLastSavedAt(new Date());
    } catch (err) {
      console.error('Autosave sync queue error (draft preserved locally):', err);
      setLocalSyncError('Saved on this phone — will sync');
    } finally {
      setIsAutoSaving(false);
    }
  }, [
    user?.uid,
    syncBodyFromEditor,
    canAutosaveSnapshot,
    persistLocalDraftNow,
    buildNotePayload,
    updateNote,
    addNote,
    onNoteCreated,
    onDirtyChange,
  ]);

  const scheduleDraftAndAutosave = useCallback(() => {
    if (loadingRef.current || !user?.uid || !userEditedRef.current) return;

    // 1. Debounced local-first draft save (1500ms + idle callback when available; skip-if-unchanged inside saveEditorDraft)
    cancelScheduledDraftTimers();
    localDraftTimerRef.current = setTimeout(() => {
      localDraftTimerRef.current = null;
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        idleDraftCallbackIdRef.current = window.requestIdleCallback(
          () => {
            idleDraftCallbackIdRef.current = null;
            persistLocalDraftNow({ silentStatusUpdate: true });
          },
          { timeout: 1000 },
        );
      } else {
        persistLocalDraftNow({ silentStatusUpdate: true });
      }
    }, LOCAL_DRAFT_DEBOUNCE_MS);

    // 2. Online-only idle Firestore autosave (15s debounce, coalesced, never runs offline)
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (!isSavingRef.current && onlineRef.current) {
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null;
        void runOnlineAutosave();
      }, ONLINE_AUTOSAVE_DEBOUNCE_MS);
    }
  }, [user?.uid, cancelScheduledDraftTimers, persistLocalDraftNow, runOnlineAutosave]);

  const scheduleDraftAndAutosaveRef = useRef(scheduleDraftAndAutosave);
  useEffect(() => {
    scheduleDraftAndAutosaveRef.current = scheduleDraftAndAutosave;
  }, [scheduleDraftAndAutosave]);

  // Schedule local draft & online autosave when metadata fields change (body typing schedules imperatively with 0 re-renders)
  useEffect(() => {
    if (loading || !user?.uid || !userEditedRef.current) return;
    scheduleDraftAndAutosave();
    return () => {
      cancelScheduledDraftTimers();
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
    isPublic,
    planId,
    planDay,
    composerKind,
    loading,
    isSaving,
    online,
    user?.uid,
    scheduleDraftAndAutosave,
    cancelScheduledDraftTimers,
  ]);

  // Flush local draft synchronously on visibilitychange / pagehide so crashes or app switches never lose typing
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const flushNow = () => {
      if (skipAutoSaveOnUnmount.current) return;
      cancelScheduledDraftTimers();
      persistLocalDraftNow();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', flushNow);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', flushNow);
    };
  }, [cancelScheduledDraftTimers, persistLocalDraftNow]);

  const hydrateFromExistingNote = useCallback(
    (note: Note) => {
      suppressDirtyCountRef.current += 1;
      userEditedRef.current = false;
      isDirty.current = false;
      persistedNoteIdRef.current = note.docId;
      hydratedNoteIdRef.current = note.docId ?? null;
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
      const joinedVerses = note.verses.join(', ');
      const normalizedQuery = note.verses
        .map((v) => v.trim())
        .filter(Boolean)
        .join('; ');
      setVersesText(joinedVerses);
      setTags(note.tags);
      contentRef.current = note.content;
      lastState.current.content = note.content;
      setEditorExternalContent(note.content);
      setEditorContentVersion((v) => v + 1);
      const hasBodyText = hasVisibleBodyText(note.content);
      hasStartedTypingRef.current = hasBodyText;
      setHasStartedTyping(hasBodyText);
      recordTrace('editor.hydrate', {
        meta: { contentBytes: note.content.length, versesCount: note.verses.length },
      });
      setIsPublic(note.isPublic);
      setPlanId(note.planId);
      setPlanDay(note.planDay);
      setLastSavedAt(note.updatedAt);
      if (note.planId) {
        setComposerKind('reflection');
      }

      // Reset live fetch state cleanly WITHOUT locking out future fetches for scriptureContent: null
      scriptureFetchSeqRef.current += 1;
      inFlightKeyRef.current = '';
      setFetchedScripture(null);
      setScriptureError(null);

      if (note.scriptureContent) {
        const storedVersion = normalizeStoredBibleVersion(note.bibleVersion);
        setFetchedVerses(note.scriptureContent);
        setIsStoredScripture(true);
        setScriptureStatus('loaded');
        setCurrentBibleId(storedVersion);
        // Avoid redundant auto-fetch for already-stored non-ESV text (user can still click Load <preferred>)
        const hydratedKey = normalizedQuery
          ? normalizeScriptureCacheKey(preferredVersion, normalizedQuery)
          : '';
        lastFetchedKeyRef.current = hydratedKey;
        skipDebouncedAutoFetchKeyRef.current = hydratedKey;
      } else {
        // Hydrating an existing note with scriptureContent: null (e.g. ESV) MUST still allow fetching
        setFetchedVerses(null);
        setIsStoredScripture(false);
        setScriptureStatus('idle');
        setCurrentBibleId(
          note.bibleVersion ? normalizeBibleVersion(note.bibleVersion) : preferredVersion,
        );
        lastFetchedKeyRef.current = '';
        // Allow View/expand to fetch immediately without waiting, and avoid unsolicited fetch when collapsed
        skipDebouncedAutoFetchKeyRef.current = normalizedQuery
          ? normalizeScriptureCacheKey(preferredVersion, normalizedQuery)
          : '';
      }
    },
    [preferredVersion],
  );

  useEffect(() => {
    if (existingNoteId && notes.length > 0) {
      // Never overwrite in-progress session edits when autosave triggers onNoteCreated / snapshot update
      if (
        hydratedNoteIdRef.current === existingNoteId ||
        (createdInSessionRef.current && persistedNoteIdRef.current === existingNoteId)
      ) {
        setLoading(false);
        return;
      }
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
          setIsDetailsSheetOpen(false);
        }
        return;
      }

      suppressDirtyCountRef.current += 1;
      userEditedRef.current = false;
      isDirty.current = false;
      const versesJoined = activeReflectionPrefill.verses.join(', ');
      const normalized = parseVerseReferences(versesJoined).join('; ');
      setTitle(activeReflectionPrefill.title);
      setPreacher('');
      setSermonDate(activeReflectionPrefill.sermonDate);
      setSeriesTitle(activeReflectionPrefill.seriesTitle);
      setVersesText(versesJoined);
      lastFetchedKeyRef.current = '';
      skipDebouncedAutoFetchKeyRef.current = normalized
        ? normalizeScriptureCacheKey(preferredVersion, normalized)
        : '';
      setIsVersesCollapsed(true);
      setFetchedVerses(null);
      setFetchedScripture(null);
      setIsStoredScripture(false);
      setScriptureStatus('idle');
      setScriptureError(null);
      setTags(activeReflectionPrefill.tags);
      setPlanId(activeReflectionPrefill.planId);
      setPlanDay(activeReflectionPrefill.planDay);
      setIsPublic(defaultReflectionPublic);
      if (isPhoneViewport) {
        setIsDetailsSheetOpen(false);
      }
    } else if (kind === 'sermon') {
      suppressDirtyCountRef.current += 1;
      userEditedRef.current = false;
      isDirty.current = false;
      persistedNoteIdRef.current = existingNoteId;
      hydratedNoteIdRef.current = null;
      setResolvedExistingId(existingNoteId);
      setHasSavedOnce(Boolean(existingNoteId));
      setLastSavedAt(null);
      setTitle('');
      setPreacher('');
      setSermonDate(formatTodayIso());
      setSeriesTitle('');
      setVersesText('');
      lastFetchedKeyRef.current = '';
      skipDebouncedAutoFetchKeyRef.current = '';
      setFetchedVerses(null);
      setFetchedScripture(null);
      setIsStoredScripture(false);
      setScriptureStatus('idle');
      setScriptureError(null);
      setTags([]);
      setPlanId(undefined);
      setPlanDay(undefined);
      setIsPublic(false);
    }
  };

  // Verse auto-tagging (uses precompiled patterns and functional setTags)
  useEffect(() => {
    if (!versesText) return;
    setTags((prevTags) => {
      const extracted = new Set(prevTags);
      for (const { tag, regex } of BIBLE_BOOK_PATTERNS) {
        if (regex.test(versesText)) {
          extracted.add(tag);
        }
      }
      return extracted.size > prevTags.length ? Array.from(extracted) : prevTags;
    });
  }, [versesText]);

  // Display-only scripture fetcher (deduplicated via lastFetchedKeyRef + inFlightKeyRef + module-level session cache)
  const fetchScriptureNow = useCallback(
    async (
      query: string,
      version: BibleVersionCode,
      options?: { force?: boolean; reportIfVisible?: boolean },
    ) => {
      const trimmed = query.trim();
      if (!trimmed) return;
      const key = normalizeScriptureCacheKey(version, trimmed);
      const force = options?.force ?? false;

      if (!force) {
        const cached = getCachedScripture(trimmed, version);
        if (cached) {
          lastFetchedKeyRef.current = key;
          setFetchedScripture(cached);
          setFetchedVerses(cached.html);
          setCurrentBibleId(cached.version);
          setIsStoredScripture(false);
          setScriptureStatus('loaded');
          setScriptureError(null);
          if ((options?.reportIfVisible || isScriptureVisibleRef.current) && cached.fumsToken) {
            reportFums(cached.fumsToken);
          }
          return;
        }
        if (inFlightKeyRef.current === key) {
          return;
        }
      }

      // Offline gate: serve in-memory session cache only, no network fetch, never clear currently displayed verses
      if (!online) {
        const cached = getCachedScripture(trimmed, version);
        if (cached) {
          lastFetchedKeyRef.current = key;
          setFetchedScripture(cached);
          setFetchedVerses(cached.html);
          setCurrentBibleId(cached.version);
          setIsStoredScripture(false);
          setScriptureStatus('loaded');
          setScriptureError(null);
          return;
        }
        setScriptureStatus('offline');
        setScriptureError(null);
        return;
      }

      const seq = ++scriptureFetchSeqRef.current;
      inFlightKeyRef.current = key;
      setScriptureStatus('loading');
      setScriptureError(null);
      setIsStoredScripture(false);

      try {
        const fetchOpts =
          preferredBibleIdProp || force
            ? {
                ...(preferredBibleIdProp ? { version } : {}),
                ...(force ? { force: true } : {}),
              }
            : undefined;
        const result = fetchOpts
          ? await fetchBibleText(trimmed, fetchOpts)
          : await fetchBibleText(trimmed);

        if (seq !== scriptureFetchSeqRef.current) return;
        inFlightKeyRef.current = '';

        if (result) {
          if (!result.fallback) {
            setCachedScripture(trimmed, result, version);
          }
          lastFetchedKeyRef.current = key;
          setFetchedScripture(result);
          setFetchedVerses(result.html);
          setCurrentBibleId(result.version);
          setScriptureStatus('loaded');
          setScriptureError(null);
          if ((options?.reportIfVisible || isScriptureVisibleRef.current) && result.fumsToken) {
            reportFums(result.fumsToken);
          }
        } else {
          lastFetchedKeyRef.current = '';
          setFetchedScripture(null);
          setFetchedVerses(null);
          setScriptureStatus('error');
          setScriptureError('Failed to load scripture right now.');
          setCurrentBibleId(version);
        }
      } catch {
        if (seq !== scriptureFetchSeqRef.current) return;
        inFlightKeyRef.current = '';
        lastFetchedKeyRef.current = '';
        setFetchedScripture(null);
        setFetchedVerses(null);
        setScriptureStatus('error');
        setScriptureError('Failed to load scripture right now.');
        setCurrentBibleId(version);
      }
    },
    [preferredBibleIdProp, online],
  );

  const handleManualFetch = () => {
    if (!normalizedVersesQuery) return;
    skipDebouncedAutoFetchKeyRef.current = '';
    if (!isPhoneViewport && isVersesCollapsed) {
      setIsVersesCollapsed(false);
    }
    void fetchScriptureNow(normalizedVersesQuery, preferredVersion, {
      force: true,
      reportIfVisible: true,
    });
  };

  // Debounced scripture fetch when references are entered or changed (strictly gated while offline)
  useEffect(() => {
    if (loading) return;
    if (!normalizedVersesQuery) {
      scriptureFetchSeqRef.current += 1;
      inFlightKeyRef.current = '';
      lastFetchedKeyRef.current = '';
      skipDebouncedAutoFetchKeyRef.current = '';
      setFetchedVerses(null);
      setFetchedScripture(null);
      setIsStoredScripture(false);
      setScriptureStatus('idle');
      setScriptureError(null);
      return;
    }

    // Already fetched (or satisfied by stored scripture) for this reference + version
    if (desiredFetchKey === lastFetchedKeyRef.current) {
      return;
    }

    // Offline: serve module-level session cache only, never auto-fetch or clear displayed verses
    if (!online) {
      const cached = getCachedScripture(normalizedVersesQuery, preferredVersion);
      if (cached) {
        lastFetchedKeyRef.current = desiredFetchKey;
        setFetchedScripture(cached);
        setFetchedVerses(cached.html);
        setCurrentBibleId(cached.version);
        setIsStoredScripture(false);
        setScriptureStatus('loaded');
        setScriptureError(null);
      }
      return;
    }

    // If hydrated/prefilled without stored text, fetch immediately if desktop panel is open;
    // otherwise wait for user View/expand tap (or user edit of versesText)
    if (desiredFetchKey === skipDebouncedAutoFetchKeyRef.current) {
      if (!isPhoneViewport && !isVersesCollapsed && !fetchedVerses && scriptureStatus === 'idle') {
        void fetchScriptureNow(normalizedVersesQuery, preferredVersion, {
          reportIfVisible: true,
        });
      }
      return;
    }

    const timer = setTimeout(() => {
      void fetchScriptureNow(normalizedVersesQuery, preferredVersion, {
        reportIfVisible: isScriptureVisibleRef.current,
      });
    }, 1000);
    return () => clearTimeout(timer);
  }, [
    normalizedVersesQuery,
    desiredFetchKey,
    preferredVersion,
    loading,
    online,
    isPhoneViewport,
    isVersesCollapsed,
    fetchedVerses,
    scriptureStatus,
    fetchScriptureNow,
  ]);

  // Scroll handler for desktop distraction-free collapse
  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (isPhoneViewport) return;
    if (e.currentTarget.scrollTop > 100 && !isHeaderCollapsed && !isHeaderFocused) {
      setIsHeaderCollapsed(true);
    }
  };

  // Auto-save on unmount: persist local draft synchronously and enqueue coalesced write (never blank reflections)
  useEffect(() => {
    return () => {
      cancelScheduledDraftTimers();
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
      }
      if (skipAutoSaveOnUnmount.current) return;
      const latestContent = syncBodyFromEditor();
      const state = { ...lastState.current, content: latestContent };

      if (!canAutosaveSnapshot(state)) {
        // Still preserve genuine dirty untitled / in-progress edits as a local draft (never resurrect clean synced drafts)
        if (userEditedRef.current && isDirty.current) {
          persistLocalDraftNow();
        }
        return;
      }

      const payload = buildNotePayload({
        ...state,
        bibleVersion: state.bibleVersion || getPreferredBibleVersion(),
      });

      let targetId = persistedNoteIdRef.current;
      if (!targetId && state.planId && state.planDay != null) {
        targetId = findPlanDayNote(notesRef.current, state.planId, state.planDay)?.docId;
      }

      const savedId = targetId || state.localNoteId;
      persistLocalDraftNow({ submittedSave: true, targetNoteId: savedId });
      if (user?.uid) {
        clearActiveNewDraftPointer(user.uid, state.localNoteId);
      }

      if (targetId) {
        updateNote(targetId, payload, { isAutosave: true }).catch(console.error);
      } else {
        addNote(payload, state.localNoteId, { isAutosave: true })
          .then((ref) => {
            if (onNoteCreated) onNoteCreated(ref.id);
          })
          .catch(console.error);
      }
    };
  }, [
    user?.uid,
    addNote,
    updateNote,
    onNoteCreated,
    buildNotePayload,
    canAutosaveSnapshot,
    cancelScheduledDraftTimers,
    persistLocalDraftNow,
    syncBodyFromEditor,
  ]);

  const handleDelete = async () => {
    const targetId = existingNoteId || persistedNoteIdRef.current;
    if (!targetId) return;
    setIsMenuOpen(false);
    if (window.confirm('Are you sure you want to delete this note?')) {
      skipAutoSaveOnUnmount.current = true;
      isDirty.current = false;
      userEditedRef.current = false;
      cancelScheduledDraftTimers();
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
      if (user?.uid) {
        clearEditorDraft(user.uid, targetId);
      }
      await removeNote(targetId);
      if (onSaved) onSaved();
    }
  };

  const handleSave = async () => {
    if (!title.trim()) {
      alert('Title is required');
      return;
    }
    cancelScheduledDraftTimers();
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setIsSaving(true);
    setLocalSyncError(null);
    try {
      const latestContent = syncBodyFromEditor();
      // Use already-loaded author name directly; never block save on a profile getDoc
      const noteData = buildNotePayload({
        title,
        authorName: resolvedAuthorName,
        preacher,
        sermonDate,
        seriesTitle,
        verses: parseVerseReferences(versesText),
        tags,
        content: latestContent,
        isPublic,
        fetchedVerses,
        isFallback: Boolean(fetchedScripture?.fallback),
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

      // 1. Always save locally first (independent of Firestore). Never clear draft on Save tap;
      //    it clears only after Firestore snapshot confirms metadata.hasPendingWrites === false.
      persistLocalDraftNow({ submittedSave: true, targetNoteId: savedId });
      if (user?.uid) {
        clearActiveNewDraftPointer(user.uid, localNoteId);
      }

      // 2. Queue the coalesced Firestore write (succeeds locally with no network; never blocks on server ack)
      if (persistedNoteIdRef.current) {
        await updateNote(persistedNoteIdRef.current, noteData);
      } else {
        persistedNoteIdRef.current = localNoteId;
        createdInSessionRef.current = true;
        setResolvedExistingId(localNoteId);
        if (onNoteCreated) onNoteCreated(localNoteId);
        await addNote(noteData, localNoteId);
      }

      setHasSavedOnce(true);
      setLastSavedAt(new Date());
      isDirty.current = false;
      userEditedRef.current = false;
      dirtyNotifiedRef.current = false;
      onDirtyChange?.(false);
      if (onSaved) onSaved(savedId);
    } catch (err) {
      // Local draft is preserved; never show "Failed to save" for offline/sync failure
      console.error('Could not queue cloud sync (note saved on this phone):', err);
      setHasSavedOnce(true);
      setLastSavedAt(new Date());
      setLocalSyncError('Saved on this phone — will sync');
    } finally {
      setIsSaving(false);
    }
  };

  const handleBack = () => {
    if (onCancel) onCancel();
    else if (onSaved) onSaved(existingNoteId);
  };

  // Keystroke hot path: updates refs & schedules debounced draft/autosave with ZERO EditorView re-renders
  const handleContentChange = useCallback(
    (html: string) => {
      markUserEdited();
      contentRef.current = html;
      lastState.current.content = html;
      if (!hasStartedTypingRef.current && hasVisibleBodyText(html)) {
        hasStartedTypingRef.current = true;
        setHasStartedTyping(true);
      }
      scheduleDraftAndAutosaveRef.current();
    },
    [markUserEdited],
  );

  // Pull-based keystroke hot path for real TipTap (skips editor.getHTML() serialization on every keystroke)
  const handleBodyActivity = useCallback(
    (hasText: boolean) => {
      markUserEdited();
      if (!hasStartedTypingRef.current && hasText) {
        hasStartedTypingRef.current = true;
        setHasStartedTyping(true);
      }
      scheduleDraftAndAutosaveRef.current();
    },
    [markUserEdited],
  );

  // Phone Scripture Sheet open/close — preserves selection, caret, and scroll without saving/reloading
  const openScriptureSheet = useCallback(() => {
    savedEditorSnapshotRef.current = editorHandleRef.current?.captureState() ?? null;
    savedOuterScrollTopRef.current = scrollRef.current?.scrollTop ?? 0;
    returnToFocusModeRef.current = isPhoneFocusMode;
    setIsScriptureSheetOpen(true);

    if (!normalizedVersesQuery) return;

    const alreadyLoadedForCurrent =
      Boolean(fetchedVerses) && lastFetchedKeyRef.current === desiredFetchKey;

    if (alreadyLoadedForCurrent) {
      if (fetchedScripture?.fumsToken) {
        reportFums(fetchedScripture.fumsToken);
      }
      return;
    }

    skipDebouncedAutoFetchKeyRef.current = '';
    void fetchScriptureNow(normalizedVersesQuery, preferredVersion, {
      force: scriptureStatus === 'error',
      reportIfVisible: true,
    });
  }, [
    isPhoneFocusMode,
    normalizedVersesQuery,
    fetchedVerses,
    desiredFetchKey,
    fetchedScripture,
    preferredVersion,
    scriptureStatus,
    fetchScriptureNow,
  ]);

  const closeScriptureSheet = useCallback(() => {
    const snapshot = savedEditorSnapshotRef.current;
    const savedOuterScroll = savedOuterScrollTopRef.current;
    const shouldReturnFocus = returnToFocusModeRef.current || Boolean(snapshot?.wasFocused);
    returnToFocusModeRef.current = false;
    setIsScriptureSheetOpen(false);
    if (shouldReturnFocus) {
      setIsBodyFocused(true);
    }

    const restore = () => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = savedOuterScroll;
      }
      if (snapshot) {
        editorHandleRef.current?.restoreState(snapshot);
      }
    };
    restore();
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restore);
    }
  }, []);

  // Desktop inline Scripture panel toggle
  const handleToggleDesktopScripture = () => {
    const nextCollapsed = !isVersesCollapsed;
    setIsVersesCollapsed(nextCollapsed);

    if (typeof window !== 'undefined' && user?.uid) {
      try {
        window.localStorage.setItem(
          `sanctuary_editor_scripture_collapsed_${user.uid}`,
          String(nextCollapsed),
        );
      } catch {
        // Ignore storage errors
      }
    }

    if (!nextCollapsed && hasPassage) {
      const alreadyLoadedForCurrent =
        Boolean(fetchedVerses) && lastFetchedKeyRef.current === desiredFetchKey;
      if (alreadyLoadedForCurrent) {
        if (fetchedScripture?.fumsToken) {
          reportFums(fetchedScripture.fumsToken);
        }
      } else {
        skipDebouncedAutoFetchKeyRef.current = '';
        void fetchScriptureNow(normalizedVersesQuery, preferredVersion, {
          force: scriptureStatus === 'error',
          reportIfVisible: true,
        });
      }
    }
  };

  // Open Details (sheet on phone, inline panel on desktop), optionally focused on Verses
  const openDetails = useCallback(
    (options?: { focusVerses?: boolean }) => {
      if (options?.focusVerses) {
        focusVersesOnOpenRef.current = true;
      }
      if (isPhoneViewport) {
        setIsScriptureSheetOpen(false);
        setIsDetailsSheetOpen(true);
      } else {
        setIsHeaderCollapsed(false);
      }
    },
    [isPhoneViewport],
  );

  // Close active sheets on Escape key
  useEffect(() => {
    if (!isScriptureSheetOpen && !isDetailsSheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isScriptureSheetOpen) closeScriptureSheet();
        else if (isDetailsSheetOpen) setIsDetailsSheetOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isScriptureSheetOpen, isDetailsSheetOpen, closeScriptureSheet]);

  const handleEditorFocusChange = useCallback(
    (focused: boolean) => {
      if (focused) {
        setIsBodyFocused(true);
        if (!hasStartedTypingRef.current && hasVisibleBodyText(contentRef.current)) {
          hasStartedTypingRef.current = true;
          setHasStartedTyping(true);
        }
        if (isPhoneViewport && isDetailsSheetOpen) {
          setIsDetailsSheetOpen(false);
        }
      } else {
        // While the Scripture sheet is open, keep returnToFocusModeRef intact without jarring layout jump
        if (!isScriptureSheetOpen) {
          setIsBodyFocused(false);
        }
      }
    },
    [isPhoneViewport, isDetailsSheetOpen, isScriptureSheetOpen],
  );

  const handleKeyboardDone = useCallback(() => {
    returnToFocusModeRef.current = false;
    setIsBodyFocused(false);
  }, []);

  const tipTapPassageAction = useMemo(
    () =>
      isPhoneFocusMode
        ? {
            label: hasPassage ? 'Passage' : '+ Passage',
            hasPassage,
            onClick: hasPassage
              ? openScriptureSheet
              : () => openDetails({ focusVerses: true }),
          }
        : undefined,
    [isPhoneFocusMode, hasPassage, openScriptureSheet, openDetails],
  );

  const preventFocusLoss = (e: React.MouseEvent) => {
    if (isPhoneFocusMode) {
      e.preventDefault();
    }
  };

  const modeLabel = composerKind === 'reflection' ? 'Reflection' : 'Sermon note';
  const showTypeSwitcher = !existingNoteId && Boolean(activeReflectionPrefill);
  const useCompactTypeRow = hasSavedOnce || hasStartedTyping;
  const isNewReflection = !existingNoteId && composerKind === 'reflection';
  const displayedVersion = getBibleVersionShortLabel(
    fetchedScripture?.version || (isStoredScripture ? currentBibleId : preferredVersion),
  );
  const compactPassageRef = parsedVerses.join(', ');

  // Visual viewport dimensions for focus mode and sheets
  const focusContainerStyle = isPhoneFocusMode
    ? {
        top: `${viewportMetrics.offsetTop}px`,
        height: `${viewportMetrics.height}px`,
      }
    : undefined;

  const scriptureSheetHeightPx = Math.max(240, Math.round(viewportMetrics.height * 0.7));
  const detailsSheetMaxHeightPx = Math.max(280, Math.round(viewportMetrics.height * 0.85));

  // Shared metadata fields renderer (used inside Desktop inline panel AND Phone Details sheet)
  const renderMetadataFields = (forPhoneSheet: boolean) => {
    const inputSizeClass = forPhoneSheet ? 'text-base' : 'text-sm';
    return (
      <div className="space-y-3">
        {forPhoneSheet && (
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">
              Title
            </label>
            <input
              type="text"
              placeholder={isNewReflection ? 'Reflection Title *' : 'Sermon Title *'}
              value={title}
              onChange={(e) => {
                markUserEdited();
                setTitle(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-lg bg-muted/50 border border-border text-base font-semibold text-foreground outline-none focus:border-primary"
            />
          </div>
        )}

        {/* Sermon / Reflection Type Switcher */}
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
                  <CalendarCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />{' '}
                  Reflection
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
        <div
          className={
            forPhoneSheet
              ? 'space-y-3'
              : 'space-y-2.5 bg-card p-3 sm:p-4 rounded-xl border border-border shadow-sm'
          }
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
            {!isNewReflection && (
              <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                <div className="p-2 sm:p-1.5 bg-muted rounded-l-lg">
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
                  className={`bg-transparent border-none outline-none focus:ring-0 py-1.5 sm:py-1 px-1 ${inputSizeClass} w-full min-w-0`}
                />
                <datalist id="preachers-list">
                  {knownPreachers.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>
            )}

            <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
              <div className="p-2 sm:p-1.5 bg-muted rounded-l-lg">
                <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
              </div>
              <input
                type="date"
                value={sermonDate}
                onChange={(e) => {
                  markUserEdited();
                  setSermonDate(e.target.value);
                }}
                className={`bg-transparent border-none outline-none focus:ring-0 py-1.5 sm:py-1 px-1 ${inputSizeClass} w-full min-w-0`}
              />
            </div>

            {!isNewReflection ? (
              <>
                <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                  <div className="p-2 sm:p-1.5 bg-muted rounded-l-lg">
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
                    className={`bg-transparent border-none outline-none focus:ring-0 py-1.5 sm:py-1 px-1 ${inputSizeClass} w-full min-w-0`}
                  />
                </div>

                <div className="flex items-center gap-1.5 bg-muted/50 rounded-lg pr-2 border border-border">
                  <div className="p-2 sm:p-1.5 bg-muted rounded-l-lg">
                    <BookIcon className="w-3.5 h-3.5 text-muted-foreground" />
                  </div>
                  <input
                    ref={versesInputRef}
                    type="text"
                    list="bible-books-list"
                    placeholder="Verses (e.g. John 3:16)"
                    value={versesText}
                    onChange={(e) => {
                      markUserEdited();
                      skipDebouncedAutoFetchKeyRef.current = '';
                      setVersesText(e.target.value);
                    }}
                    className={`bg-transparent border-none outline-none focus:ring-0 py-1.5 sm:py-1 px-1 ${inputSizeClass} w-full min-w-0`}
                  />
                  <datalist id="bible-books-list">{BIBLE_BOOK_DATALIST_OPTIONS}</datalist>
                  <button
                    type="button"
                    className="p-1.5 hover:bg-muted-foreground/10 rounded transition-colors shrink-0"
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

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70">
            <div className="flex items-center gap-1.5 flex-wrap min-h-[1.75rem] flex-1 min-w-[160px]">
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
                className={`bg-transparent ${
                  forPhoneSheet ? 'text-base' : 'text-xs'
                } border-none outline-none min-w-[80px] flex-1`}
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

            <label
              title={
                isPublic
                  ? 'Shared with group — visible in Community'
                  : 'Private — only visible to you'
              }
              className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer font-medium shrink-0 py-1"
            >
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => {
                  markUserEdited();
                  setIsPublic(e.target.checked);
                }}
                className="rounded border-border text-primary focus:ring-primary w-4 h-4 sm:w-3.5 sm:h-3.5"
              />
              {isPublic ? (
                <Globe className="w-3.5 h-3.5 text-primary" />
              ) : (
                <Lock className="w-3.5 h-3.5 text-muted-foreground" />
              )}
              <span>Share with group</span>
            </label>
          </div>
        </div>
      </div>
    );
  };

  // Shared scripture body renderer (used in Phone Scripture Sheet AND Desktop inline panel)
  const renderScriptureBody = () => {
    if (scriptureStatus === 'loading') {
      return (
        <div
          data-testid="scripture-loading"
          className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
        >
          <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" />
          <span>Loading {preferredVersion} scripture…</span>
        </div>
      );
    }

    if (scriptureStatus === 'offline' && !fetchedVerses) {
      return (
        <div
          data-testid="scripture-offline-state"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 text-sm text-muted-foreground"
        >
          <div className="flex items-center gap-2">
            <CloudOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>Offline — scripture will load when you’re back online.</span>
          </div>
          <button
            type="button"
            data-testid="scripture-retry-btn"
            onClick={handleManualFetch}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors shrink-0 min-h-[40px] sm:min-h-0"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      );
    }

    if (scriptureStatus === 'error' && !fetchedVerses) {
      return (
        <div
          role="alert"
          data-testid="scripture-error-state"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 text-sm text-muted-foreground"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-destructive shrink-0" />
            <span>{scriptureError || 'Failed to load scripture right now.'}</span>
          </div>
          <button
            type="button"
            data-testid="scripture-retry-btn"
            onClick={handleManualFetch}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors shrink-0 min-h-[40px] sm:min-h-0"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      );
    }

    if (fetchedVerses) {
      return (
        <div>
          {scriptureStatus === 'offline' && (
            <div
              data-testid="scripture-offline-state"
              className="flex items-center justify-between gap-2 mb-3 px-3 py-2 rounded-lg bg-muted/60 border border-border text-xs text-muted-foreground"
            >
              <div className="flex items-center gap-2">
                <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Offline — scripture will load when you’re back online.</span>
              </div>
              <button
                type="button"
                data-testid="scripture-retry-btn"
                onClick={handleManualFetch}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-card text-[11px] font-semibold text-foreground hover:bg-muted transition-colors shrink-0"
              >
                <RefreshCw className="w-3 h-3" /> Retry
              </button>
            </div>
          )}
          <ScriptureFallbackBanner
            fallback={fetchedScripture?.fallback}
            fallbackReason={fetchedScripture?.fallbackReason}
          />
          <div
            data-testid="scripture-passage-text"
            className="prose dark:prose-invert prose-sm sm:prose-base max-w-none text-foreground/90 leading-relaxed"
            dangerouslySetInnerHTML={{ __html: sanitizedFetchedVerses }}
          />
          {fetchedScripture && <ScriptureCopyrightFooter scripture={fetchedScripture} compact />}
        </div>
      );
    }

    return (
      <div className="py-4 text-sm text-muted-foreground flex items-center justify-between gap-3">
        <span>Passage not loaded yet.</span>
        <button
          type="button"
          data-testid="scripture-retry-btn"
          onClick={handleManualFetch}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20 min-h-[40px] sm:min-h-0"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Load {preferredVersion}
        </button>
      </div>
    );
  };

  // Clear note identity & draft-vs-synced awareness (Part B: always obvious, never auto-deletes)
  const syncedExistingNote = useMemo(
    () => (existingNoteId ? notes.find((n) => n.docId === existingNoteId) : undefined),
    [existingNoteId, notes],
  );
  const isRestoredNewDraft = !existingNoteId && !hasSavedOnce && Boolean(restoredDraft);
  const hasDivergedLocalDraft = useMemo(
    () =>
      Boolean(
        existingNoteId &&
          restoredDraft &&
          syncedExistingNote &&
          doesDraftDifferFromNote(restoredDraft, syncedExistingNote),
      ),
    [existingNoteId, restoredDraft, syncedExistingNote],
  );
  const restoredDraftMatchesSynced = Boolean(
    existingNoteId &&
      restoredDraft &&
      syncedExistingNote &&
      !hasDivergedLocalDraft &&
      !isCurrentNotePending,
  );
  const shortDateLabel = formatShortIsoDate(sermonDate);
  const trimmedTitle = title.trim();
  const isExistingSavedNote = Boolean(existingNoteId || resolvedExistingId || hasSavedOnce);

  // Compact identity label shown in phone focus mode (always includes identity + date)
  const focusHeaderLabel = isRestoredNewDraft
    ? trimmedTitle
      ? `Restored draft · ${trimmedTitle} · ${shortDateLabel}`
      : `Restored draft · ${shortDateLabel}`
    : isExistingSavedNote
      ? `${trimmedTitle || compactPassageRef || modeLabel} · ${shortDateLabel}`
      : trimmedTitle
        ? `${trimmedTitle} · ${shortDateLabel}`
        : `New · ${shortDateLabel}`;

  // Clear identity line shown in non-focus mode (desktop + phone)
  const noteIdentitySummary = isRestoredNewDraft
    ? `Restored draft · ${shortDateLabel}`
    : isExistingSavedNote
      ? `Editing note · ${trimmedTitle || 'Untitled'} · ${shortDateLabel}`
      : `New ${modeLabel.toLowerCase()} · ${shortDateLabel}`;

  const effectiveSyncError = noteSyncStatus.syncError || localSyncError;
  const isSavedLocallyPending =
    isCurrentNotePending ||
    Boolean(effectiveSyncError) ||
    hasDivergedLocalDraft ||
    (hasLocalDraft && !restoredDraftMatchesSynced && (!hasSavedOnce || isDirty.current)) ||
    (!online && (hasLocalDraft || isDirty.current));
  const showManualSyncNow =
    online &&
    (Boolean(localSyncError) ||
      Boolean(noteSyncStatus.syncError && isCurrentNotePending) ||
      isCurrentNotePending);

  return (
    <div
      data-testid="editor-root"
      data-phone-focus-mode={String(isPhoneFocusMode)}
      style={focusContainerStyle}
      className={
        isPhoneFocusMode
          ? 'fixed inset-x-0 z-40 flex flex-col bg-background overflow-hidden'
          : 'flex flex-col flex-1 min-h-0 bg-background overflow-y-auto'
      }
      onScroll={handleScroll}
      ref={scrollRef}
    >
      {/* Sticky Top Action Bar: 40px in phone focus mode, 48px otherwise */}
      <div
        data-testid="editor-sticky-bar"
        className={`shrink-0 w-full border-b border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm ${
          isPhoneFocusMode
            ? `z-30 ${viewportMetrics.offsetTop === 0 ? 'pt-[env(safe-area-inset-top)]' : ''}`
            : 'sticky top-0 z-30'
        }`}
      >
        <div
          className={`max-w-3xl mx-auto flex items-center justify-between gap-1.5 sm:gap-2 ${
            isPhoneFocusMode ? 'h-10 px-1.5' : 'h-12 px-3 sm:px-4'
          }`}
        >
          <div className="flex items-center gap-1 min-w-0 flex-1">
            <button
              type="button"
              onMouseDown={preventFocusLoss}
              onClick={handleBack}
              aria-label="Back"
              className={
                isPhoneFocusMode
                  ? 'inline-flex items-center justify-center min-w-[40px] h-10 rounded-lg text-foreground hover:bg-muted transition-colors shrink-0'
                  : 'inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors shrink-0'
              }
            >
              <ArrowLeft className="w-4 h-4" />
              {!isPhoneFocusMode && <span className="hidden sm:inline">Back</span>}
            </button>

            <button
              type="button"
              data-testid="details-toggle-btn"
              onMouseDown={preventFocusLoss}
              onClick={() => {
                if (isPhoneViewport) {
                  setIsDetailsSheetOpen((open) => !open);
                } else {
                  setIsHeaderCollapsed((c) => !c);
                }
              }}
              aria-expanded={isPhoneViewport ? isDetailsSheetOpen : !isHeaderCollapsed}
              aria-label={
                isPhoneViewport
                  ? isDetailsSheetOpen
                    ? 'Hide details'
                    : `${modeLabel} — Show details`
                  : isHeaderCollapsed
                    ? `${modeLabel} — Show details`
                    : 'Hide details'
              }
              title={
                isPhoneViewport
                  ? 'Note details'
                  : isHeaderCollapsed
                    ? 'Show details'
                    : 'Hide details'
              }
              className={
                isPhoneFocusMode
                  ? 'inline-flex items-center gap-1 h-10 px-2 rounded-lg hover:bg-muted text-xs font-semibold text-foreground transition-colors min-w-0 flex-1 text-left'
                  : 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-muted/70 hover:bg-muted text-xs font-semibold text-foreground transition-colors min-w-0 truncate'
              }
            >
              {isPhoneFocusMode ? (
                <>
                  <span data-testid="focus-bar-title" className="truncate">
                    {focusHeaderLabel}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                </>
              ) : isPhoneViewport ? (
                <>
                  <span className="truncate">{modeLabel}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                </>
              ) : isHeaderCollapsed ? (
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

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <button
              type="button"
              data-testid="last-saved-indicator"
              title={effectiveSyncError || 'View sync details'}
              onMouseDown={preventFocusLoss}
              onClick={() => setIsSyncDetailOpen(true)}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground font-medium hover:text-foreground transition-colors cursor-pointer"
            >
              {isSaving || isAutoSaving ? (
                isPhoneFocusMode ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" aria-label="Saving" />
                ) : (
                  <span>Saving…</span>
                )
              ) : effectiveSyncError ? (
                isPhoneFocusMode ? (
                  <AlertCircle
                    className="w-3.5 h-3.5 text-destructive shrink-0"
                    aria-label={effectiveSyncError}
                  />
                ) : (
                  <>
                    <AlertCircle className="w-3 h-3 text-destructive shrink-0" />
                    <span className="text-destructive font-semibold sm:hidden underline decoration-destructive/50 underline-offset-2">
                      Sync issue
                    </span>
                    <span className="text-destructive font-semibold hidden sm:inline max-w-[200px] truncate">
                      {effectiveSyncError}
                    </span>
                  </>
                )
              ) : isSavedLocallyPending ? (
                isPhoneFocusMode ? (
                  <Smartphone
                    className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0"
                    aria-label="Saved on this phone — will sync"
                  />
                ) : (
                  <>
                    <Smartphone className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span className="sm:hidden">Saved on phone</span>
                    <span className="hidden sm:inline">Saved on this phone — will sync</span>
                  </>
                )
              ) : lastSavedAt ? (
                isPhoneFocusMode ? (
                  <Check
                    className="w-3.5 h-3.5 text-emerald-600 shrink-0"
                    aria-label="Synced"
                  />
                ) : (
                  <>
                    <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                    <span className="sm:hidden">Synced</span>
                    <span className="hidden sm:inline">
                      Saved {formatSavedTime(lastSavedAt)} · Synced
                    </span>
                  </>
                )
              ) : isPhoneFocusMode ? null : (
                <span className="hidden xs:inline sm:inline">Draft</span>
              )}
            </button>

            {showManualSyncNow && !isPhoneFocusMode && (
              <button
                type="button"
                data-testid="editor-sync-now-btn"
                onMouseDown={preventFocusLoss}
                onClick={() => {
                  setLocalSyncError(null);
                  void noteSyncStatus.syncNow();
                }}
                disabled={noteSyncStatus.isSyncing}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-card text-[11px] font-semibold text-foreground hover:bg-muted transition-colors disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3 h-3 ${noteSyncStatus.isSyncing ? 'animate-spin' : ''}`}
                />
                <span>{noteSyncStatus.isSyncing ? 'Syncing…' : 'Sync now'}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="sticky-save-btn"
              onMouseDown={preventFocusLoss}
              onClick={handleSave}
              disabled={isSaving}
              aria-label="Save notes"
              className={
                isPhoneFocusMode
                  ? 'inline-flex items-center justify-center gap-1 px-2.5 h-8 bg-primary text-primary-foreground rounded-lg shadow-sm text-xs font-semibold hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-60'
                  : 'inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 bg-primary text-primary-foreground rounded-lg shadow-sm text-xs sm:text-sm font-semibold hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-60'
              }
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
                  onMouseDown={preventFocusLoss}
                  onClick={() => setIsMenuOpen((v) => !v)}
                  className={
                    isPhoneFocusMode
                      ? 'inline-flex items-center justify-center min-w-[36px] h-10 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
                      : 'p-1.5 rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
                  }
                >
                  <MoreVertical className="w-4 h-4" />
                </button>

                {isMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-1.5 w-44 bg-card border border-border rounded-xl shadow-lg py-1 z-50"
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

      {/* Desktop-only Inline Collapsible Details Panel (phones use the Details Bottom Sheet instead) */}
      {!isPhoneViewport && (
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
          <div className="max-w-3xl mx-auto px-3 sm:px-4 pt-3 pb-1">
            {renderMetadataFields(false)}
          </div>
        </div>
      )}

      {/* Main Writing Canvas Container */}
      <div
        className={
          isPhoneFocusMode
            ? 'w-full max-w-3xl mx-auto flex-1 min-h-0 flex flex-col relative z-10'
            : `max-w-3xl w-full mx-auto flex-1 flex flex-col relative z-10 pt-2.5 ${
                isPhoneViewport && viewportMetrics.keyboardOpen ? 'pb-64' : 'pb-16 sm:pb-24'
              } px-3 sm:px-4`
        }
      >
        {/* Phone pre-typing quick type switcher (disappears once typing starts, saved, or in focus mode) */}
        {isPhoneViewport &&
          !isPhoneFocusMode &&
          showTypeSwitcher &&
          activeReflectionPrefill &&
          !useCompactTypeRow && (
            <div
              data-testid="phone-pretype-switcher"
              role="group"
              aria-label="Note type"
              className="grid grid-cols-2 h-9 p-0.5 mb-2 rounded-lg bg-muted border border-border shrink-0"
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
                <CalendarCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />{' '}
                Reflection
              </button>
            </div>
          )}

        {/* Blank-screen watchdog recovery banner (auto-recovers within 1.5s, never leaves white screen >2s) */}
        {watchdogVisible && (
          <div
            data-testid="blank-watchdog-recovery"
            role="status"
            className="mb-2 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-foreground shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-semibold">
                Recovering view{watchdogReason ? ` (${watchdogReason})` : ''}…
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="watchdog-reload-btn"
                onClick={() => {
                  returnToFocusModeRef.current = false;
                  setIsBodyFocused(false);
                  setViewportMetrics(readViewportMetrics());
                  setWatchdogVisible(false);
                  setWatchdogReason(null);
                  setRecoveryRenderTick((t) => t + 1);
                  recordTrace('watchdog.recovered', { meta: { view: 'editor', action: 'reload' } });
                }}
                className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground font-semibold"
              >
                Reload view
              </button>
              <button
                type="button"
                data-testid="watchdog-sync-details-btn"
                onClick={() => setIsSyncDetailOpen(true)}
                className="px-2.5 py-1 rounded-lg border border-border bg-card font-semibold"
              >
                Sync details
              </button>
            </div>
          </div>
        )}

        {/* Compact note identity line (always distinguishes existing note vs new note vs restored draft) */}
        {!isPhoneFocusMode && (
          <div className="mb-1.5 flex flex-col gap-1.5 shrink-0">
            <div
              data-testid="editor-note-identity"
              className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground"
            >
              <span className="truncate">{noteIdentitySummary}</span>
              {isRestoredNewDraft && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold shrink-0">
                  Restored draft
                </span>
              )}
            </div>

            {(isRestoredNewDraft || hasDivergedLocalDraft) && restoredDraft && (
              <div
                data-testid="editor-draft-banner"
                role="status"
                className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-xs text-foreground"
              >
                <Smartphone className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>
                  {isRestoredNewDraft
                    ? `Restored unsaved draft from ${formatShortIsoDate(restoredDraft.sermonDate)} (${formatSavedTime(new Date(restoredDraft.savedLocallyAt))}). Tap Save when ready to keep it.`
                    : `Unsaved changes on this phone (local draft from ${formatSavedTime(new Date(restoredDraft.savedLocallyAt))} differs from synced note). Tap Save to sync.`}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Title input — collapsed into sticky bar during phone focus mode */}
        {!isPhoneFocusMode && (
          <input
            type="text"
            enterKeyHint="next"
            placeholder={isNewReflection ? 'Reflection Title *' : 'Sermon Title *'}
            value={title}
            onChange={(e) => {
              markUserEdited();
              setTitle(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                editorHandleRef.current?.focus();
              }
            }}
            className="w-full text-xl sm:text-2xl font-bold bg-transparent border-b border-border/70 pb-1.5 sm:pb-2 mb-2 sm:mb-2.5 outline-none placeholder:text-muted-foreground focus:border-primary transition-colors shrink-0"
          />
        )}

        {/* Phone non-focus compact Passage Affordance (in focus mode, Passage moves into the 40px keyboard toolbar) */}
        {isPhoneViewport && !isPhoneFocusMode && (
          <div className="mb-2 shrink-0">
            {hasPassage ? (
              <div
                data-testid="passage-affordance"
                className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-card border border-border shadow-sm min-h-[40px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <BookIcon className="w-4 h-4 text-primary shrink-0" />
                  <span className="text-xs font-semibold text-foreground truncate">
                    {compactPassageRef}
                  </span>
                  <span className="text-[11px] font-medium text-muted-foreground shrink-0">
                    · {displayedVersion}
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="passage-view-btn"
                  onClick={openScriptureSheet}
                  className="inline-flex items-center justify-center px-3 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 text-xs font-bold transition-colors shrink-0 min-h-[32px]"
                >
                  View
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="add-passage-btn"
                onClick={() => openDetails({ focusVerses: true })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-border bg-card/60 hover:bg-muted text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors min-h-[40px]"
              >
                <BookIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                <span>+ Passage</span>
              </button>
            )}
          </div>
        )}

        {/* Desktop inline collapsible Scripture Reference panel (always shown when versesText is non-empty, independent of fetchedVerses) */}
        {!isPhoneViewport && (
          <div className="mb-3 shrink-0">
            {hasPassage || fetchedVerses ? (
              <div
                data-testid="passage-affordance"
                className="bg-card border border-border rounded-xl shadow-sm overflow-hidden animate-in fade-in slide-in-from-top-2"
              >
                <div className="flex items-center justify-between bg-muted/40 border-b border-transparent">
                  <button
                    type="button"
                    data-testid="scripture-ref-toggle"
                    aria-expanded={!isVersesCollapsed}
                    onClick={handleToggleDesktopScripture}
                    className="flex-1 flex items-center justify-between p-2.5 sm:p-3 hover:bg-muted text-xs sm:text-sm font-semibold transition-colors text-left"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <BookIcon className="w-4 h-4 text-primary shrink-0" />
                      <span>Scripture Reference ({displayedVersion})</span>
                      {compactPassageRef && (
                        <span className="text-xs font-normal text-muted-foreground">
                          · {compactPassageRef}
                        </span>
                      )}
                      {isStoredScripture && (
                        <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                          saved
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isVersesCollapsed && (
                        <span className="text-xs font-semibold text-primary">View</span>
                      )}
                      {isVersesCollapsed ? (
                        <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
                      ) : (
                        <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0" />
                      )}
                    </div>
                  </button>
                  {isStoredScripture &&
                    getBibleVersionShortLabel(currentBibleId) !== preferredVersion &&
                    hasPassage && (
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
                    {renderScriptureBody()}
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                data-testid="add-passage-btn"
                onClick={() => openDetails({ focusVerses: true })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-dashed border-border bg-card/60 hover:bg-muted text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
              >
                <BookIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                <span>+ Passage</span>
              </button>
            )}
          </div>
        )}

        {/* TipTap Rich Text Editor — stable keyed slot so focus/caret/scroll survive all mode transitions */}
        <TipTapEditor
          key="main-body-editor"
          ref={editorHandleRef}
          content={editorExternalContent}
          contentVersion={editorContentVersion}
          onChange={handleContentChange}
          onBodyActivity={handleBodyActivity}
          deferHtmlOnUpdate={true}
          onFocusChange={handleEditorFocusChange}
          phoneFocusMode={isPhoneFocusMode}
          isPhoneViewport={isPhoneViewport}
          passageAction={tipTapPassageAction}
          onDone={isPhoneFocusMode ? handleKeyboardDone : undefined}
        />
      </div>

      {/* Phone Scripture Peek Bottom Sheet (~70% of current visual viewport) */}
      {isScriptureSheetOpen && (
        <div
          className="fixed inset-x-0 z-[60] flex flex-col justify-end"
          style={{
            top: `${viewportMetrics.offsetTop}px`,
            height: `${viewportMetrics.height}px`,
          }}
        >
          <div
            data-testid="scripture-sheet-backdrop"
            onClick={closeScriptureSheet}
            className="absolute inset-0 bg-black/45 backdrop-blur-[1px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Scripture passage"
            data-testid="scripture-sheet"
            style={{ height: `${scriptureSheetHeightPx}px` }}
            className="relative z-10 flex flex-col w-full bg-card border-t border-border rounded-t-2xl shadow-2xl overflow-hidden"
          >
            {/* Sheet Header */}
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border bg-muted/30">
              <div className="flex items-center gap-2 min-w-0">
                <BookOpen className="w-4 h-4 text-primary shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-foreground truncate">
                    {compactPassageRef || 'Scripture Reference'}
                  </p>
                  <p className="text-[11px] text-muted-foreground font-medium">
                    {displayedVersion}
                    {isStoredScripture ? ' · saved' : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {isStoredScripture &&
                  getBibleVersionShortLabel(currentBibleId) !== preferredVersion &&
                  hasPassage && (
                    <button
                      type="button"
                      onClick={handleManualFetch}
                      className="px-2.5 py-1.5 rounded-lg bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20"
                    >
                      Load {preferredVersion}
                    </button>
                  )}
                <button
                  type="button"
                  data-testid="scripture-sheet-close"
                  onClick={closeScriptureSheet}
                  aria-label="Close scripture"
                  className="inline-flex items-center justify-center min-w-[40px] h-10 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Internally Scrollable Scripture Content */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3">
              {renderScriptureBody()}
            </div>

            {/* Clear Back to Writing Action */}
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2 border-t border-border bg-background/95 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => openDetails({ focusVerses: true })}
                className="h-10 px-3 rounded-lg text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                Change passage
              </button>
              <button
                type="button"
                data-testid="scripture-sheet-back-btn"
                onClick={closeScriptureSheet}
                className="h-10 px-4 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 active:scale-95 transition-all"
              >
                Back to writing
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Phone Details Bottom Sheet (never stacked inline above writing area) */}
      {isPhoneViewport && isDetailsSheetOpen && (
        <div
          className="fixed inset-x-0 z-[60] flex flex-col justify-end"
          style={{
            top: `${viewportMetrics.offsetTop}px`,
            height: `${viewportMetrics.height}px`,
          }}
        >
          <div
            data-testid="details-sheet-backdrop"
            onClick={() => setIsDetailsSheetOpen(false)}
            className="absolute inset-0 bg-black/45 backdrop-blur-[1px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Note details"
            data-testid="details-sheet"
            style={{ maxHeight: `${detailsSheetMaxHeightPx}px` }}
            className="relative z-10 flex flex-col w-full bg-card border-t border-border rounded-t-2xl shadow-2xl overflow-hidden"
          >
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border bg-muted/30">
              <h2 className="text-sm font-bold text-foreground">Note Details</h2>
              <button
                type="button"
                data-testid="details-sheet-close"
                onClick={() => setIsDetailsSheetOpen(false)}
                className="inline-flex items-center justify-center h-10 px-3 rounded-lg bg-primary/10 text-primary text-xs font-bold hover:bg-primary/20 transition-colors"
              >
                Done
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {renderMetadataFields(true)}
            </div>
          </div>
        </div>
      )}
      {isSyncDetailOpen && (
        <SyncDetailSheet
          open={isSyncDetailOpen}
          onClose={() => setIsSyncDetailOpen(false)}
          userId={user?.uid ?? null}
        />
      )}
    </div>
  );
}
