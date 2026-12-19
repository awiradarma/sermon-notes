import { useState, useEffect } from 'react';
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
import { sanitizeHtml } from '../../lib/sanitize';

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
  const [attemptedVersion, setAttemptedVersion] = useState<BibleVersionCode | null>(null);
  const [loadingScripture, setLoadingScripture] = useState(false);
  const [isScriptureOpen, setIsScriptureOpen] = useState(false);

  // Single source of truth: fetch when Scripture panel is open and needs current preferred translation
  useEffect(() => {
    if (!isScriptureOpen || !note || note.verses.length === 0) return;
    if (attemptedVersion === preferredVersion) return;
    const storedVer = note.scriptureContent
      ? normalizeStoredBibleVersion(note.bibleVersion)
      : null;
    if (note.scriptureContent && storedVer === preferredVersion && !fetchedScripture) return;

    let active = true;
    const query = note.verses.join('; ');
    Promise.resolve().then(() => {
      if (active) {
        setAttemptedVersion(preferredVersion);
        setLoadingScripture(true);
      }
    });
    fetchBibleText(query, { version: preferredVersion }).then((res) => {
      if (!active) return;
      if (res) {
        setFetchedScripture(res);
        setFetchedForVersion(preferredVersion);
      }
      setLoadingScripture(false);
    });
    return () => {
      active = false;
    };
  }, [isScriptureOpen, preferredVersion, note, attemptedVersion, fetchedScripture]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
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

  const storedVersion = note.scriptureContent
    ? normalizeStoredBibleVersion(note.bibleVersion)
    : null;
  const activeFetched =
    fetchedForVersion === preferredVersion ? fetchedScripture : null;
  const usingStoredFallback = Boolean(!activeFetched && note.scriptureContent);
  const scriptureHtml = activeFetched?.html || note.scriptureContent || null;
  const displayedVersion = activeFetched?.version || storedVersion || preferredVersion;

  const handleToggleScripture = () => {
    const nextOpen = !isScriptureOpen;
    setIsScriptureOpen(nextOpen);
    if (nextOpen && activeFetched?.fumsToken) {
      reportFums(activeFetched.fumsToken);
    }
  };

  return (
    <div
      data-testid="note-read-view"
      className="flex flex-col flex-1 min-h-0 w-full overflow-y-auto bg-background animate-in fade-in duration-300"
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
                  ? 'Public — visible in Community'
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
                  <Globe className="w-3.5 h-3.5" /> Public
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
                className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-foreground hover:bg-muted/50 transition-colors"
              >
                <span className="inline-flex flex-wrap items-center gap-2">
                  <BookOpen className="w-4 h-4 text-primary" />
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
                  <ChevronUp className="w-4 h-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-muted-foreground" />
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
                      <ScriptureFallbackBanner
                        fallback={activeFetched?.fallback}
                        fallbackReason={activeFetched?.fallbackReason}
                      />
                      <div
                        className="prose dark:prose-invert prose-sm max-w-[72ch] text-muted-foreground"
                        dangerouslySetInnerHTML={{ __html: sanitizeHtml(scriptureHtml) }}
                      />
                      {activeFetched && (
                        <ScriptureCopyrightFooter scripture={activeFetched} compact />
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Scripture text could not be loaded right now.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Note Body */}
          {note.content && note.content.replace(/<[^>]+>/g, '').trim() ? (
            <div
              className="prose dark:prose-invert max-w-[72ch] leading-relaxed"
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(note.content) }}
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
