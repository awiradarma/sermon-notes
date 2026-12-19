import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, useUserProfile, fetchUserProfile, resolveDisplayName } from '../../lib/hooks';
import { fetchBibleText } from '../../lib/bibleApi';
import { TipTapEditor } from './TipTapEditor';
import { BIBLE_BOOKS } from '../../lib/bibleBooks';
import { sanitizeHtml } from '../../lib/sanitize';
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
  Clock,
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

export function EditorView({
  existingNoteId,
  planPrefill,
  todayReflectionPrefill,
  onSaved,
  onCancel,
  onNoteCreated,
}: {
  existingNoteId?: string;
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

  // Composer kind for brand-new notes:
  // Sermon note is ALWAYS default (especially Sunday!), unless explicitly launched from Today's "Write today's reflection"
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
  const [isPublic, setIsPublic] = useState<boolean>(() =>
    initialPrefill ? defaultReflectionPublic : false,
  );
  const [planId, setPlanId] = useState<string | undefined>(initialPrefill?.planId);
  const [planDay, setPlanDay] = useState<number | undefined>(initialPrefill?.planDay);

  const [fetchedVerses, setFetchedVerses] = useState<string | null>(null);
  // Lock prefilled verses so plan reflections do NOT auto-fetch/save scriptureContent (stays on-demand)
  const [scriptureRefLoaded, setScriptureRefLoaded] = useState(prefillVersesString);
  const [isVersesCollapsed, setIsVersesCollapsed] = useState(Boolean(initialPrefill));
  const [currentBibleId, setCurrentBibleId] = useState<string>(
    () => localStorage.getItem('preferredBibleId') || '9879dbb7cfe39e4d-01',
  );

  // UI state
  const [isSaving, setIsSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isHeaderCollapsed, setIsHeaderCollapsed] = useState(false);
  const [isHeaderFocused, setIsHeaderFocused] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isDirty = useRef(false);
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

  // Track changes for auto-save
  useEffect(() => {
    if (loading) return;
    if (isInitialLoad.current) {
      isInitialLoad.current = false;
      return;
    }
    isDirty.current = true;
  }, [title, preacher, sermonDate, seriesTitle, versesText, tags, content, isPublic, loading, fetchedVerses]);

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
    planId,
    planDay,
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
      planId,
      planDay,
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
    planId,
    planDay,
    resolvedAuthorName,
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

  useEffect(() => {
    if (existingNoteId && notes.length > 0) {
      const note = notes.find((n) => n.docId === existingNoteId);
      if (note) {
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

        // Lock the initial loaded reference so we don't auto-fetch Old notes
        setScriptureRefLoaded(note.verses.join(', '));
        if (note.scriptureContent) {
          setFetchedVerses(note.scriptureContent);
          if (note.bibleVersion) setCurrentBibleId(note.bibleVersion);
        } else if (note.verses.length > 0) {
          setFetchedVerses(null);
        }
      }
      setLoading(false);
    } else if (!existingNoteId) {
      setLoading(false);
    }
  }, [existingNoteId, notes]);

  // Switch between Sermon Note and Daily Reflection for brand-new notes
  const activeReflectionPrefill = planPrefill || todayReflectionPrefill;

  const handleSelectComposerKind = (kind: 'sermon' | 'reflection') => {
    if (kind === composerKind) return;
    setComposerKind(kind);

    if (kind === 'reflection' && activeReflectionPrefill) {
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
    } else if (kind === 'sermon') {
      setTitle('');
      setPreacher('');
      setSermonDate(formatTodayIso());
      setSeriesTitle('');
      setVersesText('');
      setScriptureRefLoaded('');
      setFetchedVerses(null);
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
    const text = await fetchBibleText(versesArr.join('; '));
    setFetchedVerses(text || '<i>Failed to load scripture. Check API key.</i>');
    setCurrentBibleId(localStorage.getItem('preferredBibleId') || '9879dbb7cfe39e4d-01');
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
      return;
    }

    if (versesText === scriptureRefLoaded) {
      return;
    }

    const timer = setTimeout(() => {
      fetchBibleText(versesArr.join('; ')).then((text) => {
        setFetchedVerses(text || '<i>Failed to load scripture. Check API key.</i>');
        setCurrentBibleId(localStorage.getItem('preferredBibleId') || '9879dbb7cfe39e4d-01');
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

  // Auto-save on unmount
  useEffect(() => {
    return () => {
      if (skipAutoSaveOnUnmount.current) return;
      const state = lastState.current;
      if (!isDirty.current || !state.title.trim()) return;

      const payload = {
        title: state.title,
        authorName: state.authorName,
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
        scriptureContent: state.fetchedVerses || null,
        bibleVersion: localStorage.getItem('preferredBibleId') || null,
        tags: state.tags,
        imageUrls: [],
        ...(state.planId ? { planId: state.planId } : {}),
        ...(state.planDay != null ? { planDay: state.planDay } : {}),
      };

      if (existingNoteId) {
        updateNote(existingNoteId, payload).catch(console.error);
      } else {
        addNote(payload, state.localNoteId)
          .then((ref) => {
            if (onNoteCreated) onNoteCreated(ref.id);
          })
          .catch(console.error);
      }
    };
  }, [addNote, updateNote, existingNoteId, onNoteCreated]);

  const handleDelete = async () => {
    if (!existingNoteId) return;
    setIsMenuOpen(false);
    if (window.confirm('Are you sure you want to delete this note?')) {
      skipAutoSaveOnUnmount.current = true;
      isDirty.current = false;
      await removeNote(existingNoteId);
      if (onSaved) onSaved();
    }
  };

  const handleSave = async () => {
    if (!title.trim()) {
      alert('Title is required');
      return;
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

      const noteData = {
        title,
        ...(effectiveAuthorName && effectiveAuthorName !== 'Church Member'
          ? { authorName: effectiveAuthorName }
          : {}),
        preacher,
        sermonDate: new Date(
          Number(sermonDate.split('-')[0]),
          Number(sermonDate.split('-')[1]) - 1,
          Number(sermonDate.split('-')[2]),
          12,
          0,
          0,
        ),
        seriesTitle,
        verses: versesText
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        tags,
        content,
        isPublic,
        scriptureContent: fetchedVerses || null,
        bibleVersion: currentBibleId || null,
        imageUrls: [],
        ...(planId ? { planId } : {}),
        ...(planDay != null ? { planDay } : {}),
      };

      const savedId = existingNoteId || localNoteId;
      if (existingNoteId) {
        await updateNote(existingNoteId, noteData);
      } else {
        if (onNoteCreated) onNoteCreated(localNoteId);
        await addNote(noteData, localNoteId);
      }

      setLastSavedAt(new Date());
      isDirty.current = false;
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

  return (
    <div
      className="flex flex-col flex-1 min-h-0 bg-background overflow-y-auto"
      onScroll={handleScroll}
      ref={scrollRef}
    >
      {/* Compact Editor Top Action Bar: Back + Last-Saved Indicator + Overflow Menu (existing notes only) */}
      <div className="shrink-0 w-full max-w-3xl mx-auto px-4 pt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleBack}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-card text-xs sm:text-sm font-semibold text-foreground hover:bg-muted transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Back
        </button>

        <div className="flex items-center gap-2">
          <span
            data-testid="last-saved-indicator"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground font-medium"
          >
            <Clock className="w-3.5 h-3.5" />
            {isSaving
              ? 'Saving...'
              : lastSavedAt
                ? `Saved ${formatSavedTime(lastSavedAt)}`
                : 'Unsaved draft'}
          </span>

          {/* Overflow menu with Delete — ONLY on existing saved notes, never on new unsaved notes */}
          {existingNoteId && (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                aria-label="Note options"
                aria-expanded={isMenuOpen}
                onClick={() => setIsMenuOpen((v) => !v)}
                className="p-2 rounded-xl border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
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

      {/* Two Big Choices for New Notes: Sermon Note (default) vs Daily Reflection */}
      {!existingNoteId && activeReflectionPrefill && (
        <div
          data-testid="new-note-type-chooser"
          className="shrink-0 w-full max-w-3xl mx-auto px-4 pt-3"
        >
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleSelectComposerKind('sermon')}
              aria-pressed={composerKind === 'sermon'}
              className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-left transition-all ${
                composerKind === 'sermon'
                  ? 'bg-primary/10 border-primary ring-1 ring-primary shadow-sm'
                  : 'bg-card border-border hover:bg-muted/50'
              }`}
            >
              <div className="w-9 h-9 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                <BookOpen className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground leading-tight">Sermon note</p>
                <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">
                  Date prefilled · preacher, series &amp; passage
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleSelectComposerKind('reflection')}
              aria-pressed={composerKind === 'reflection'}
              className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-left transition-all ${
                composerKind === 'reflection'
                  ? 'bg-primary/10 border-primary ring-1 ring-primary shadow-sm'
                  : 'bg-card border-border hover:bg-muted/50'
              }`}
            >
              <div className="w-9 h-9 rounded-lg bg-teal-500/15 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                <CalendarCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground leading-tight">Reflection</p>
                <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">
                  Day {activeReflectionPrefill.planDay} ·{' '}
                  {activeReflectionPrefill.verses.join(', ') || 'Today’s reading'}
                </p>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Dynamic Header / Metadata */}
      <div
        onFocus={() => setIsHeaderFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsHeaderFocused(false);
          }
        }}
        className={`transition-all duration-300 ease-in-out shrink-0 overflow-hidden ${
          isHeaderCollapsed
            ? 'max-h-0 opacity-0 m-0 p-0'
            : 'max-h-[560px] opacity-100 p-4 pb-0'
        }`}
      >
        <div className="space-y-4 max-w-3xl mx-auto bg-card p-5 sm:p-6 rounded-xl border border-border shadow-sm">
          {/* Title Area */}
          <input
            type="text"
            placeholder={
              !existingNoteId && composerKind === 'reflection'
                ? 'Reflection Title *'
                : 'Sermon Title *'
            }
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full text-2xl font-bold bg-transparent border-none outline-none placeholder:text-muted-foreground focus:ring-0"
          />

          <div className="flex flex-wrap gap-3 text-sm mt-4">
            {/* Hide Preacher / Series / Passage inputs when writing a new Reading Plan Reflection */}
            {(existingNoteId || composerKind === 'sermon') && (
              <div className="flex items-center gap-2 bg-muted/50 rounded-lg pr-3 border border-border">
                <div className="p-2 bg-muted rounded-l-lg">
                  <User className="w-4 h-4 text-muted-foreground" />
                </div>
                <input
                  type="text"
                  list="preachers-list"
                  placeholder="Preacher"
                  value={preacher}
                  onChange={(e) => setPreacher(e.target.value)}
                  className="bg-transparent border-none outline-none focus:ring-0 p-1 text-sm w-32"
                />
                <datalist id="preachers-list">
                  {knownPreachers.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>
            )}

            <div className="flex items-center gap-2 bg-muted/50 rounded-lg pr-3 border border-border">
              <div className="p-2 bg-muted rounded-l-lg">
                <Calendar className="w-4 h-4 text-muted-foreground" />
              </div>
              <input
                type="date"
                value={sermonDate}
                onChange={(e) => setSermonDate(e.target.value)}
                className="bg-transparent border-none outline-none focus:ring-0 p-1 text-sm"
              />
            </div>

            {(existingNoteId || composerKind === 'sermon') ? (
              <>
                <div className="flex items-center gap-2 bg-muted/50 rounded-lg pr-3 border border-border">
                  <div className="p-2 bg-muted rounded-l-lg">
                    <FolderOpen className="w-4 h-4 text-muted-foreground" />
                  </div>
                  <input
                    type="text"
                    placeholder="Series"
                    value={seriesTitle}
                    onChange={(e) => setSeriesTitle(e.target.value)}
                    className="bg-transparent border-none outline-none focus:ring-0 p-1 text-sm w-32"
                  />
                </div>

                <div className="flex items-center gap-2 bg-muted/50 rounded-lg pr-3 flex-1 min-w-[200px] border border-border">
                  <div className="p-2 bg-muted rounded-l-lg">
                    <BookIcon className="w-4 h-4 text-muted-foreground" />
                  </div>
                  <input
                    type="text"
                    list="bible-books-list"
                    placeholder="Verses (e.g. John 3:16)"
                    value={versesText}
                    onChange={(e) => setVersesText(e.target.value)}
                    className="bg-transparent border-none outline-none focus:ring-0 p-1 text-sm w-full"
                  />
                  <datalist id="bible-books-list">
                    {BIBLE_BOOKS.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                  <button
                    type="button"
                    className="p-1 hover:bg-muted-foreground/10 rounded transition-colors"
                    title="Fetch Scripture"
                    onClick={handleManualFetch}
                  >
                    <RefreshCw className="w-4 h-4 text-muted-foreground hover:text-primary" />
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
                  <span>{versesText}</span>
                </div>
              )
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap min-h-[1.5rem]">
            <Hash className="w-4 h-4 text-muted-foreground mr-1" />
            {tags.map((tag) => (
              <span
                key={tag}
                className="px-2 py-0.5 bg-primary/10 text-primary rounded-full text-xs flex items-center gap-1 group"
              >
                #{tag}
                <button
                  type="button"
                  onClick={() => setTags(tags.filter((t) => t !== tag))}
                  className="opacity-50 hover:opacity-100 hidden group-hover:block"
                >
                  &times;
                </button>
              </span>
            ))}
            <input
              type="text"
              list="tags-list"
              placeholder="Add tag..."
              className="bg-transparent text-xs border-none outline-none min-w-[100px]"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const val = e.currentTarget.value.trim().replace(/^#/, '');
                  if (val && !tags.includes(val)) {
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

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t mt-4">
            <label
              title={
                isPublic
                  ? 'Public — visible in Community'
                  : 'Private — only visible to you'
              }
              className="flex items-center gap-2 text-sm text-foreground cursor-pointer font-medium"
            >
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                className="rounded border-border text-primary focus:ring-primary w-4 h-4"
              />
              {isPublic ? (
                <Globe className="w-4 h-4 text-primary" />
              ) : (
                <Lock className="w-4 h-4 text-muted-foreground" />
              )}
              <span>Publish to Community</span>
            </label>

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="flex items-center gap-2 px-6 py-2 bg-primary text-primary-foreground rounded-lg shadow-md font-medium hover:scale-[1.03] active:scale-95 transition-transform"
            >
              <Save className="w-4 h-4" />
              {isSaving ? 'Saving...' : 'Save Notes'}
            </button>
          </div>
        </div>
      </div>

      {/* Editor Canvas */}
      <div className="max-w-3xl w-full mx-auto flex-1 min-h-[60vh] relative z-10 pt-2 pb-20 px-2 lg:px-0">
        <div className="flex justify-end mb-2 pr-2">
          <button
            type="button"
            onClick={() => setIsHeaderCollapsed(!isHeaderCollapsed)}
            className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/40 hover:bg-muted py-1.5 px-3 rounded-md transition-colors"
          >
            {isHeaderCollapsed ? (
              <>
                <ChevronDown className="w-3.5 h-3.5" /> Show Sermon Details
              </>
            ) : (
              <>
                <ChevronUp className="w-3.5 h-3.5" /> Hide Sermon Details
              </>
            )}
          </button>
        </div>

        {fetchedVerses && (
          <div className="mb-6 bg-card border border-border rounded-xl shadow-sm overflow-hidden animate-in fade-in slide-in-from-top-2">
            <button
              type="button"
              onClick={() => setIsVersesCollapsed(!isVersesCollapsed)}
              className="w-full flex items-center justify-between p-3 bg-muted/40 hover:bg-muted text-sm font-semibold transition-colors border-b border-transparent"
            >
              <div className="flex items-center gap-2">
                <BookIcon className="w-4 h-4 text-primary" />
                Scripture Reference (
                {currentBibleId === '06125adad2d5898a-01'
                  ? 'ASV'
                  : currentBibleId === 'de4e12af7f28f599-01'
                    ? 'KJV'
                    : 'WEB'}
                )
              </div>
              {isVersesCollapsed ? (
                <ChevronDown className="w-4 h-4 text-muted-foreground" />
              ) : (
                <ChevronUp className="w-4 h-4 text-muted-foreground" />
              )}
            </button>
            {!isVersesCollapsed && (
              <div
                className="p-4 prose dark:prose-invert prose-sm max-w-none text-muted-foreground bg-background/50 border-t border-border max-h-[40vh] overflow-y-auto"
                dangerouslySetInnerHTML={{ __html: sanitizeHtml(fetchedVerses) }}
              />
            )}
          </div>
        )}

        <TipTapEditor content={content} onChange={setContent} />
      </div>
    </div>
  );
}
