import { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { usePublicNotes, useNotes, useUserProfile } from '../../lib/hooks';
import {
  fetchBibleText,
  reportFums,
  type ScriptureResult,
} from '../../lib/bibleApi';
import {
  ScriptureCopyrightFooter,
  ScriptureFallbackBanner,
} from '../common/ScriptureFooter';
import type { Note } from '../../lib/types';
import {
  Calendar,
  User,
  Mic,
  Heart,
  X,
  ChevronDown,
  ChevronUp,
  CalendarCheck,
  BookOpen,
  LogIn,
  Lock,
} from 'lucide-react';
import { sanitizeHtml } from '../../lib/sanitize';
import { PLAN_SERIES_TITLE, PLAN_TAG } from '../../lib/readingPlan';

interface CommunityFeedProps {
  onGoToToday?: () => void;
  onRequestSignIn?: () => void;
}

function isReadingPlanNote(note: Note): boolean {
  return (
    Boolean(note.planId) ||
    note.seriesTitle === PLAN_SERIES_TITLE ||
    (note.tags || []).some((t) => t.toLowerCase() === PLAN_TAG)
  );
}

function isGenericAuthorName(name?: string | null): boolean {
  const trimmed = name?.trim().toLowerCase();
  return !trimmed || trimmed === 'church member' || trimmed === 'user';
}

export function CommunityFeed({ onGoToToday, onRequestSignIn }: CommunityFeedProps) {
  const { user } = useAuth();
  const { publicNotes, loading, likeNote } = usePublicNotes();
  const notesHook = useNotes?.();
  const updateNote = notesHook?.updateNote;
  const profileHook = useUserProfile?.();
  const currentUserDisplayName = profileHook?.displayName;
  const backfilledIdsRef = useRef<Set<string>>(new Set());

  const [likedLocal, setLikedLocal] = useState<Record<string, boolean>>({});
  const [viewingNote, setViewingNote] = useState<Note | null>(null);

  // Reading Plan is the default filter during the plan year
  const [onlyReadingPlan, setOnlyReadingPlan] = useState(true);

  const [fetchedScripture, setFetchedScripture] = useState<ScriptureResult | null>(null);
  const [isVersesCollapsed, setIsVersesCollapsed] = useState(false);

  // Backfill missing/generic authorName on the signed-in user's own published notes
  useEffect(() => {
    if (!user || !updateNote || isGenericAuthorName(currentUserDisplayName)) return;
    const realName = currentUserDisplayName!.trim();
    const pending = publicNotes.filter(
      (n) =>
        n.docId &&
        n.userId === user.uid &&
        isGenericAuthorName(n.authorName) &&
        !backfilledIdsRef.current.has(n.docId),
    );
    if (pending.length === 0) return;

    for (const note of pending) {
      backfilledIdsRef.current.add(note.docId!);
      updateNote(note.docId!, { authorName: realName }).catch(console.error);
    }
  }, [user, currentUserDisplayName, publicNotes, updateNote]);

  const getAuthorLabel = (note: Note): string => {
    if (!isGenericAuthorName(note.authorName)) {
      return note.authorName!.trim();
    }
    if (user && note.userId === user.uid && !isGenericAuthorName(currentUserDisplayName)) {
      return currentUserDisplayName!.trim();
    }
    return 'Church Member';
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewingNote(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    let active = true;
    if (user && viewingNote && viewingNote.verses.length > 0) {
      const query = viewingNote.verses.join('; ');
      fetchBibleText(query).then((res) => {
        if (active) setFetchedScripture(res);
      });
    }
    return () => {
      active = false;
    };
  }, [user, viewingNote]);

  const activeFetchedScripture =
    viewingNote && viewingNote.verses.length > 0 ? fetchedScripture : null;

  const filteredNotes = useMemo(() => {
    const list = onlyReadingPlan
      ? publicNotes.filter(isReadingPlanNote)
      : publicNotes;
    return [...list].sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime());
  }, [publicNotes, onlyReadingPlan]);

  const handleLike = (noteId: string) => {
    if (likedLocal[noteId]) return;
    setLikedLocal((p) => ({ ...p, [noteId]: true }));
    likeNote(noteId).catch(console.error);
  };

  if (!user) {
    return (
      <div
        data-testid="community-signin-gate"
        className="flex flex-col flex-1 min-h-0 w-full items-center justify-center p-6 bg-background"
      >
        <div className="w-full max-w-md bg-card border border-border rounded-2xl p-8 text-center shadow-sm space-y-4">
          <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-foreground">Community is for Group Members</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Shared notes and reflections are private to our church group. Sign in to view and share with the group.
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            New here? You&apos;ll need the church invite code to register — ask Andre or your group leader.
          </p>
          {onRequestSignIn && (
            <button
              type="button"
              onClick={onRequestSignIn}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
            >
              <LogIn className="w-4 h-4" /> Sign In
            </button>
          )}
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  const FeedCard = ({ note }: { note: Note }) => {
    const isLiked = likedLocal[note.docId!];
    const authorLabel = getAuthorLabel(note);

    return (
      <div className="bg-card border border-border rounded-xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span
            data-testid="community-author"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground"
          >
            <User className="w-3.5 h-3.5 text-primary shrink-0" />
            <span>By {authorLabel}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground shrink-0">
            <Calendar className="w-3.5 h-3.5" />
            {note.sermonDate.toLocaleDateString('default')}
          </span>
        </div>

        <h3 className="font-bold text-lg text-foreground line-clamp-2 leading-tight">
          {note.title}
        </h3>

        {note.preacher && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-medium border-b border-border pb-2.5">
            <Mic className="w-3.5 h-3.5 shrink-0" />
            <span>Preacher: {note.preacher}</span>
          </div>
        )}

        <div
          role="button"
          tabIndex={0}
          onClick={() => setViewingNote(note)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setViewingNote(note);
            }
          }}
          className="cursor-pointer group flex flex-col gap-2"
        >
          <div
            className="prose dark:prose-invert prose-sm line-clamp-4 text-muted-foreground my-1 group-hover:text-foreground transition-colors"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(note.content) }}
          />
          <p className="text-primary text-xs font-bold mt-0.5 group-hover:underline">
            Read Full Note &rarr;
          </p>
        </div>

        <div className="flex items-center justify-between mt-auto pt-2.5 border-t border-border">
          <div className="flex flex-wrap gap-1.5">
            {note.verses.slice(0, 2).map((v) => (
              <span
                key={v}
                className="px-2 py-0.5 bg-secondary text-secondary-foreground rounded text-[10px] uppercase font-bold tracking-wider"
              >
                {v}
              </span>
            ))}
            {note.tags.slice(0, 2).map((t) => (
              <span
                key={t}
                className="px-2 py-0.5 text-primary bg-primary/5 rounded-full text-[10px] font-semibold"
              >
                #{t}
              </span>
            ))}
          </div>

          <button
            type="button"
            onClick={() => handleLike(note.docId!)}
            disabled={isLiked}
            aria-label={`Like note (${note.heartCount + (isLiked ? 1 : 0)})`}
            className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full transition-colors ${
              isLiked
                ? 'text-destructive bg-destructive/10 cursor-not-allowed'
                : 'text-muted-foreground hover:text-destructive hover:bg-muted cursor-pointer'
            }`}
          >
            <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
            {note.heartCount + (isLiked ? 1 : 0)}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full overflow-y-auto bg-background animate-in fade-in duration-500">
      <div className="w-full max-w-[1600px] mx-auto px-4 py-4 md:px-6 md:py-6 lg:px-8 pb-24">
        {/* Clean Header + Reading Plan | All Notes filter (visible on both mobile and desktop) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 bg-card p-4 sm:p-5 rounded-2xl border border-border shadow-sm">
          <div>
            <h2 className="text-3xl font-bold text-foreground tracking-tight">Community</h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              {filteredNotes.length}{' '}
              {onlyReadingPlan
                ? filteredNotes.length === 1
                  ? 'shared reflection'
                  : 'shared reflections'
                : filteredNotes.length === 1
                  ? 'shared note'
                  : 'shared notes'}
            </p>
          </div>

          <div
            role="group"
            aria-label="Community filter"
            className="flex items-center gap-1.5 bg-muted p-1 rounded-xl self-start sm:self-center shrink-0"
          >
            <button
              type="button"
              onClick={() => setOnlyReadingPlan(true)}
              aria-pressed={onlyReadingPlan}
              className={`inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold px-3.5 py-1.5 rounded-lg transition-colors ${
                onlyReadingPlan
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <CalendarCheck className="w-3.5 h-3.5" /> Reading Plan
            </button>
            <button
              type="button"
              onClick={() => setOnlyReadingPlan(false)}
              aria-pressed={!onlyReadingPlan}
              className={`text-xs sm:text-sm font-semibold px-3.5 py-1.5 rounded-lg transition-colors ${
                !onlyReadingPlan
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              All Notes
            </button>
          </div>
        </div>

        {/* Feed or Guided Empty States */}
        {filteredNotes.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-10 text-center bg-card rounded-2xl border border-border shadow-sm">
            {onlyReadingPlan ? (
              <>
                <CalendarCheck className="w-10 h-10 text-primary mb-3" />
                <h3 className="text-xl font-bold text-foreground mb-1.5">
                  No Reading Plan Reflections Yet
                </h3>
                <p className="text-sm text-muted-foreground max-w-md mb-5">
                  No reading-plan reflections shared yet — publish yours from Today.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  {onGoToToday && (
                    <button
                      type="button"
                      onClick={onGoToToday}
                      className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
                    >
                      Go to Today
                    </button>
                  )}
                  {publicNotes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOnlyReadingPlan(false)}
                      className="px-4 py-2 rounded-xl border border-border bg-background text-foreground text-sm font-semibold hover:bg-muted transition-colors"
                    >
                      View All Notes ({publicNotes.length})
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <BookOpen className="w-10 h-10 text-primary mb-3" />
                <h3 className="text-xl font-bold text-foreground mb-1.5">
                  Quiet in the Sanctuary
                </h3>
                <p className="text-sm text-muted-foreground max-w-md">
                  No public notes have been shared yet — publish a sermon note or reflection anytime.
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 lg:gap-5">
            {filteredNotes.map((n) => (
              <FeedCard key={n.docId!} note={n} />
            ))}
          </div>
        )}
      </div>

      {/* Full Note Reader Modal */}
      {viewingNote && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-card w-full max-w-3xl max-h-[90vh] rounded-2xl shadow-2xl border border-border flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between p-4 border-b border-border bg-muted/30">
              <h3 className="font-bold text-lg line-clamp-1">{viewingNote.title}</h3>
              <button
                type="button"
                aria-label="Close note"
                onClick={() => setViewingNote(null)}
                className="p-2 hover:bg-muted rounded-full transition-colors text-muted-foreground"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-foreground font-medium border-b border-border pb-4 mb-4">
                <span className="flex items-center gap-1.5">
                  <User className="w-4 h-4 text-primary" />
                  By {getAuthorLabel(viewingNote)}
                </span>
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Calendar className="w-4 h-4" />
                  {viewingNote.sermonDate.toLocaleDateString('default')}
                </span>
                {viewingNote.preacher && (
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Mic className="w-4 h-4" /> Preacher: {viewingNote.preacher}
                  </span>
                )}
              </div>

              {activeFetchedScripture && (
                <div className="mb-6 bg-card border border-border rounded-xl shadow-sm overflow-hidden animate-in fade-in">
                  <button
                    type="button"
                    onClick={() => {
                      const nextCollapsed = !isVersesCollapsed;
                      setIsVersesCollapsed(nextCollapsed);
                      if (!nextCollapsed && activeFetchedScripture.fumsToken) {
                        reportFums(activeFetchedScripture.fumsToken);
                      }
                    }}
                    className="w-full flex items-center justify-between p-3 bg-muted/40 hover:bg-muted text-sm font-semibold transition-colors border-b border-transparent"
                  >
                    <div className="flex items-center gap-2">
                      Scripture Reference ({activeFetchedScripture.version})
                    </div>
                    {isVersesCollapsed ? (
                      <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    ) : (
                      <ChevronUp className="w-4 h-4 text-muted-foreground" />
                    )}
                  </button>
                  {!isVersesCollapsed && (
                    <div className="p-4 bg-background/50 border-t border-border max-h-64 overflow-y-auto">
                      <ScriptureFallbackBanner
                        fallback={activeFetchedScripture.fallback}
                        fallbackReason={activeFetchedScripture.fallbackReason}
                      />
                      <div
                        className="prose dark:prose-invert prose-sm max-w-[72ch] text-muted-foreground"
                        dangerouslySetInnerHTML={{
                          __html: sanitizeHtml(activeFetchedScripture.html),
                        }}
                      />
                      <ScriptureCopyrightFooter scripture={activeFetchedScripture} compact />
                    </div>
                  )}
                </div>
              )}

              <div
                className="prose dark:prose-invert prose-blue max-w-[72ch]"
                dangerouslySetInnerHTML={{ __html: sanitizeHtml(viewingNote.content) }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
