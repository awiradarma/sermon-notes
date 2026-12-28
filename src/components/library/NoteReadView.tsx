import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  PenSquare,
  Calendar,
  User,
  FolderOpen,
  Globe,
  Lock,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Loader2,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { useNotes } from '../../lib/hooks';
import {
  fetchBibleText,
  getPreferredBibleVersion,
  normalizeBibleVersion,
  normalizeStoredBibleVersion,
  reportFums,
  type BibleVersionCode,
  type ScriptureResult,
} from '../../lib/bibleApi';
import {
  ScriptureCopyrightFooter,
  ScriptureFallbackBanner,
} from '../common/ScriptureFooter';
import { sanitizeHtml, sanitizeNoteBodyHtml } from '../../lib/sanitize';
import {
  clearNoteOpenTapMark,
  getMsSinceNoteOpenTap,
  getPerfNow,
  recordTrace,
} from '../../lib/perfTrace';
import { SyncDetailSheet } from '../common/SyncDetailSheet';

export const NOTE_READ_WATCHDOG_MS = 1500;

interface NoteReadViewProps {
  noteId: string;
  preferredBibleId?: string | null;
  onBack: () => void;
  onEdit: (noteId: string) => void;
}

export function NoteReadView({
  noteId,
  preferredBibleId,
  onBack,
  onEdit,
}: NoteReadViewProps) {
  const { notes, loading } = useNotes();
  const note = notes.find((n) => n.docId === noteId);

  const preferredVersion: BibleVersionCode = preferredBibleId
    ? normalizeBibleVersion(preferredBibleId)
    : getPreferredBibleVersion();

  const [fetchedScripture, setFetchedScripture] = useState<ScriptureResult | null>(null);
  const [fetchedForVersion, setFetchedForVersion] = useState<BibleVersionCode | null>(null);
  const [loadingScripture, setLoadingScripture] = useState(false);
  const [scriptureError, setScriptureError] = useState<string | null>(null);
  const [isScriptureOpen, setIsScriptureOpen] = useState(false);
  const [watchdogTripped, setWatchdogTripped] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [isSyncDetailOpen, setIsSyncDetailOpen] = useState(false);
  const paintedNoteIdRef = useRef<string | null>(null);

  // Monotonic sequence counter prevents stale responses without cancelling active fetches on re-render
  const fetchSeqRef = useRef(0);
  const prevPreferredVersionRef = useRef<BibleVersionCode>(preferredVersion);
  const prevNoteIdRef = useRef<string>(noteId);

  const noteVersesKey = note?.verses?.join('; ') ?? '';
  const noteHasStored = Boolean(note?.scriptureContent);
  const noteStoredVersion = noteHasStored
    ? normalizeStoredBibleVersion(note?.bibleVersion)
    : null;

  const loadScriptureForVersion = useCallback(
    async (query: string, version: BibleVersionCode) => {
      if (!query.trim()) return;
      const seq = ++fetchSeqRef.current;
      setLoadingScripture(true);
      setScriptureError(null);
      try {
        const res = await fetchBibleText(query, { version });
        if (seq !== fetchSeqRef.current) return;
        if (res) {
          setFetchedScripture(res);
          setFetchedForVersion(version);
          setScriptureError(null);
        } else {
          setScriptureError(`Could not load ${version} passage right now.`);
        }
      } catch {
        if (seq !== fetchSeqRef.current) return;
        setScriptureError(`Could not load ${version} passage right now.`);
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoadingScripture(false);
        }
      }
    },
    [],
  );

  // Reset fetched state when navigating to a different note
  useEffect(() => {
    if (prevNoteIdRef.current !== noteId) {
      prevNoteIdRef.current = noteId;
      fetchSeqRef.current += 1;
      setFetchedScripture(null);
      setFetchedForVersion(null);
      setLoadingScripture(false);
      setScriptureError(null);
      setIsScriptureOpen(false);
    }
  }, [noteId]);

  // Re-fetch automatically if user switches preferred translation while panel is open
  useEffect(() => {
    if (prevPreferredVersionRef.current === preferredVersion) return;
    prevPreferredVersionRef.current = preferredVersion;
    if (!isScriptureOpen || !noteVersesKey) return;
    if (noteHasStored && noteStoredVersion === preferredVersion) {
      setScriptureError(null);
      return;
    }
    void loadScriptureForVersion(noteVersesKey, preferredVersion);
  }, [
    preferredVersion,
    isScriptureOpen,
    noteVersesKey,
    noteHasStored,
    noteStoredVersion,
    loadScriptureForVersion,
  ]);

  // Cancel in-flight tracking on unmount
  useEffect(() => {
    const seqRef = fetchSeqRef;
    return () => {
      seqRef.current += 1;
    };
  }, []);

  const activeFetched =
    fetchedForVersion === preferredVersion ? fetchedScripture : null;
  const usingStoredFallback = Boolean(!activeFetched && note?.scriptureContent);
  const scriptureHtml = activeFetched?.html || note?.scriptureContent || null;
  const displayedVersion = activeFetched?.version || noteStoredVersion || preferredVersion;

  // Memoize DOMPurify passes so large (>=30 KB) notes don't re-sanitize on scripture toggles or snapshot ticks
  // (sanitizeNoteBodyHtml uses a bounded sign-out-cleared LRU ONLY for user note bodies, NEVER scripture/ESV)
  const sanitizedScriptureHtml = useMemo(
    () => (scriptureHtml ? sanitizeHtml(scriptureHtml) : ''),
    [scriptureHtml],
  );
  const sanitizedNoteContent = useMemo(
    () => (note?.content ? sanitizeNoteBodyHtml(note.content) : ''),
    [note?.content],
  );

  // Instrument note-open timing (tap -> mount -> first paint) & blank-screen watchdog (<= 1.5s)
  useEffect(() => {
    const mountPerf = getPerfNow();
    recordTrace('note.read.mount', {
      meta: {
        hasNote: Boolean(note),
        loading,
        contentBytes: note?.content?.length ?? 0,
        sinceTapMs: getMsSinceNoteOpenTap() ?? null,
      },
    });
    if (note && paintedNoteIdRef.current !== `${noteId}:${reloadNonce}`) {
      const markPainted = () => {
        paintedNoteIdRef.current = `${noteId}:${reloadNonce}`;
        setWatchdogTripped(false);
        recordTrace('note.read.paint', {
          durationMs: getPerfNow() - mountPerf,
          meta: {
            sinceTapMs: getMsSinceNoteOpenTap() ?? null,
            contentBytes: note.content?.length ?? 0,
          },
        });
        clearNoteOpenTapMark();
      };
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        const raf = window.requestAnimationFrame(markPainted);
        return () => window.cancelAnimationFrame(raf);
      }
      const fallbackTimer = setTimeout(markPainted, 0);
      return () => clearTimeout(fallbackTimer);
    }
  }, [noteId, note, loading, reloadNonce]);

  useEffect(() => {
    if (note) return;
    const timer = setTimeout(() => {
      setWatchdogTripped(true);
      recordTrace('watchdog.triggered', {
        durationMs: NOTE_READ_WATCHDOG_MS,
        meta: { view: 'note_read', reason: loading ? 'stuck_loading' : 'missing_note' },
      });
    }, NOTE_READ_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [note, loading, noteId, reloadNonce]);

  // Never block on `loading` when the note is ALREADY present (e.g. from local pending queue/cache)
  if (loading && !note) {
    return (
      <div className="flex flex-col flex-1 items-center justify-center gap-4 p-6 text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
        {watchdogTripped && (
          <div
            data-testid="note-read-watchdog"
            role="status"
            className="max-w-sm rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3 text-xs text-foreground"
          >
            <p className="font-semibold text-sm">Recovering…</p>
            <p className="text-muted-foreground">
              This note is taking longer than expected to open. Your local notes are safe.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                data-testid="watchdog-reload-btn"
                onClick={() => {
                  setWatchdogTripped(false);
                  setReloadNonce((n) => n + 1);
                  recordTrace('watchdog.recovered', { meta: { view: 'note_read', action: 'reload' } });
                }}
                className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-semibold"
              >
                Reload view
              </button>
              <button
                type="button"
                data-testid="watchdog-sync-details-btn"
                onClick={() => setIsSyncDetailOpen(true)}
                className="px-3 py-1.5 rounded-lg border border-border bg-card font-semibold"
              >
                Sync details
              </button>
              <button
                type="button"
                onClick={onBack}
                className="px-3 py-1.5 rounded-lg border border-border bg-card font-medium"
              >
                Back to Notes
              </button>
            </div>
          </div>
        )}
        {isSyncDetailOpen && (
          <SyncDetailSheet open={isSyncDetailOpen} onClose={() => setIsSyncDetailOpen(false)} />
        )}
      </div>
    );
  }

  if (!note) {
    return (
      <div className="flex flex-col flex-1 items-center justify-center p-8 text-center">
        <h2 className="text-xl font-bold text-foreground mb-2">Note not found</h2>
        <p className="text-sm text-muted-foreground mb-4">
          This note may have been deleted or is unavailable.
        </p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Notes
        </button>
      </div>
    );
  }

  const handleToggleScripture = () => {
    const nextOpen = !isScriptureOpen;
    setIsScriptureOpen(nextOpen);
    if (!nextOpen) return;

    if (activeFetched?.fumsToken) {
      reportFums(activeFetched.fumsToken);
      return;
    }

    const needsFetch =
      note.verses.length > 0 &&
      !activeFetched &&
      (!note.scriptureContent || noteStoredVersion !== preferredVersion);

    if (needsFetch) {
      void loadScriptureForVersion(note.verses.join('; '), preferredVersion);
    }
  };

  const handleRetryScripture = () => {
    if (note.verses.length === 0) return;
    void loadScriptureForVersion(note.verses.join('; '), preferredVersion);
  };

  return (
    <div
      key={reloadNonce}
      data-testid="note-read-view"
      className="flex flex-col flex-1 min-h-0 w-full overflow-y-auto bg-background"
    >
      <div className="w-full max-w-3xl mx-auto px-4 py-4 md:px-6 md:py-6 pb-24 space-y-5">
        {/* Top Action Bar */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border bg-card text-sm font-semibold text-foreground hover:bg-muted transition-colors"
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </button>

          <div className="flex items-center gap-2.5">
            <span
              title={
                note.isPublic
                  ? 'Shared with group — visible in Community'
                  : 'Private — only visible to you'
              }
              className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full ${
                note.isPublic
                  ? 'bg-primary/10 text-primary'
                  : 'bg-muted text-muted-foreground'
              }`}
            >
              {note.isPublic ? (
                <>
                  <Globe className="w-3.5 h-3.5" /> Shared
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" /> Private
                </>
              )}
            </span>

            <button
              type="button"
              onClick={() => onEdit(note.docId!)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 shadow-sm transition-colors"
            >
              <PenSquare className="w-4 h-4" /> Edit
            </button>
          </div>
        </div>

        {/* Read-only Note Card */}
        <article className="bg-card border border-border rounded-2xl p-5 sm:p-8 shadow-sm space-y-5">
          <header className="space-y-3 border-b border-border pb-5">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight leading-tight">
              {note.title}
            </h1>

            <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs sm:text-sm text-muted-foreground font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="w-4 h-4" />
                {note.sermonDate.toLocaleDateString('default', {
                  weekday: 'short',
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </span>
              {note.preacher && (
                <span className="inline-flex items-center gap-1.5">
                  <User className="w-4 h-4" /> {note.preacher}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4" /> {note.seriesTitle?.trim() || 'Standalone'}
              </span>
            </div>

            {(note.verses.length > 0 || note.tags.length > 0) && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {note.verses.map((v) => (
                  <span
                    key={v}
                    className="px-2.5 py-0.5 bg-secondary text-secondary-foreground rounded-md text-xs font-bold tracking-wide"
                  >
                    {v}
                  </span>
                ))}
                {note.tags.map((t) => (
                  <span
                    key={t}
                    className="px-2.5 py-0.5 bg-primary/10 text-primary rounded-full text-xs font-semibold"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}
          </header>

          {/* Optional Scripture Reference Accordion */}
          {(note.verses.length > 0 || Boolean(note.scriptureContent)) && (
            <div className="bg-background/60 border border-border rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={handleToggleScripture}
                aria-expanded={isScriptureOpen}
                className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-foreground hover:bg-muted/50 transition-colors text-left"
              >
                <span className="inline-flex flex-wrap items-center gap-2">
                  <BookOpen className="w-4 h-4 text-primary shrink-0" />
                  <span>
                    Scripture Reference ({displayedVersion}
                    {usingStoredFallback ? ' · saved' : ''})
                  </span>
                  {note.verses.length > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">
                      {note.verses.join(', ')}
                    </span>
                  )}
                </span>
                {isScriptureOpen ? (
                  <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
                )}
              </button>
              {isScriptureOpen && (
                <div className="border-t border-border p-4">
                  {loadingScripture ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="w-4 h-4 animate-spin" /> Loading scripture...
                    </div>
                  ) : scriptureHtml ? (
                    <div>
                      {scriptureError && usingStoredFallback && (
                        <div
                          role="status"
                          data-testid="scripture-stored-fallback-notice"
                          className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
                        >
                          <span>
                            {scriptureError} Showing saved {noteStoredVersion} text.
                          </span>
                          <button
                            type="button"
                            onClick={handleRetryScripture}
                            className="inline-flex items-center gap-1 font-semibold text-primary hover:underline shrink-0"
                          >
                            <RefreshCw className="w-3 h-3" /> Retry
                          </button>
                        </div>
                      )}
                      <ScriptureFallbackBanner
                        fallback={activeFetched?.fallback}
                        fallbackReason={activeFetched?.fallbackReason}
                      />
                      <div
                        className="prose dark:prose-invert prose-sm max-w-[72ch] text-muted-foreground"
                        dangerouslySetInnerHTML={{ __html: sanitizedScriptureHtml }}
                      />
                      {activeFetched && (
                        <ScriptureCopyrightFooter scripture={activeFetched} compact />
                      )}
                    </div>
                  ) : (
                    <div
                      role="alert"
                      data-testid="scripture-load-error"
                      className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground"
                    >
                      <span>
                        {scriptureError || 'Scripture text could not be loaded right now.'}
                      </span>
                      {note.verses.length > 0 && (
                        <button
                          type="button"
                          onClick={handleRetryScripture}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Retry
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Note Body */}
          {note.content && note.content.replace(/<[^>]+>/g, '').trim() ? (
            <div
              className="prose dark:prose-invert max-w-[72ch] leading-relaxed"
              dangerouslySetInnerHTML={{ __html: sanitizedNoteContent }}
            />
          ) : (
            <p className="text-sm text-muted-foreground italic">
              No written notes yet. Tap Edit to add your notes.
            </p>
          )}

          {/* Last-saved footer */}
          <footer className="pt-4 border-t border-border flex items-center justify-between text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              Last saved{' '}
              {note.updatedAt.toLocaleDateString('default', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </span>
          </footer>
        </article>
      </div>
    </div>
  );
}
