import { useState, useMemo } from 'react';
import {
  X,
  BookOpen,
  Calendar,
  User,
  ExternalLink,
  ArrowRight,
  Globe,
  Lock,
  Loader2,
  ShieldCheck,
  Sparkles,
  Network,
} from 'lucide-react';
import type { Note } from '../../lib/types';
import { useAuth } from '../auth/AuthProvider';
import { fetchBibleText, type ScriptureResult } from '../../lib/bibleApi';
import {
  ScriptureCopyrightFooter,
  ScriptureFallbackBanner,
} from '../common/ScriptureFooter';
import { sanitizeHtml } from '../../lib/sanitize';
import {
  findMatchingNotesForVerses,
  getCrossDatasetLinks,
  type CuratedDataset,
} from '../../lib/datasets';
import type { GraphNode } from './graphLayouts';

interface GraphDetailPanelProps {
  node: GraphNode;
  activeDataset?: CuratedDataset;
  userNotes: Note[];
  publicNotes: Note[];
  onClose: () => void;
  onOpenNote?: (noteId: string) => void;
  onExploreConnections?: (nodeId: string) => void;
  onNavigateDataset: (datasetId: string, nodeId?: string) => void;
  connectedNotes?: Note[];
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function GraphDetailPanel({
  node,
  activeDataset,
  userNotes,
  publicNotes,
  onClose,
  onOpenNote,
  onExploreConnections,
  onNavigateDataset,
  connectedNotes = [],
}: GraphDetailPanelProps) {
  const { user } = useAuth();
  const [selectedVerse, setSelectedVerse] = useState<string | null>(null);
  const [verseResult, setVerseResult] = useState<ScriptureResult | null>(null);
  const [loadingVerse, setLoadingVerse] = useState(false);

  const handleTapVerse = async (ref: string) => {
    if (selectedVerse === ref) {
      setSelectedVerse(null);
      return;
    }
    setSelectedVerse(ref);
    setVerseResult(null);
    if (!user) return;
    setLoadingVerse(true);
    const res = await fetchBibleText(ref);
    setVerseResult(res);
    setLoadingVerse(false);
  };

  const curated = node.curatedNode;
  const note = node.note;

  const matchedUserNotes = useMemo(
    () =>
      curated ? findMatchingNotesForVerses(curated.verses, userNotes, curated.books) : [],
    [curated, userNotes],
  );

  const matchedCommunityNotes = useMemo(() => {
    if (!curated) return [];
    const ownIds = new Set(matchedUserNotes.map((n) => n.docId));
    return findMatchingNotesForVerses(curated.verses, publicNotes, curated.books).filter(
      (n) => !ownIds.has(n.docId),
    );
  }, [curated, publicNotes, matchedUserNotes]);

  const crossLinks = useMemo(
    () => (curated && activeDataset ? getCrossDatasetLinks(activeDataset.id, curated) : []),
    [curated, activeDataset],
  );

  const versesToShow = curated ? curated.verses : note ? note.verses : [];

  return (
    <aside
      aria-label="Node details"
      className="absolute bottom-0 left-0 right-0 md:top-3 md:bottom-3 md:left-auto md:right-3 z-30 md:w-96 max-h-[68%] md:max-h-[calc(100%-1.5rem)] bg-card/95 backdrop-blur-sm border border-border rounded-t-2xl md:rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom-4 md:slide-in-from-right-4 duration-200"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 p-4 border-b border-border bg-muted/30">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 mb-1">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: node.color }}
            />
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              {curated
                ? activeDataset?.nodeTypes[curated.type]?.label || curated.type
                : node.group === 'plan-note'
                  ? 'Reading Plan Reflection'
                  : node.group === 'verse'
                    ? 'Bible Book'
                    : node.group}
            </span>
            {curated?.kingdom && (
              <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-secondary text-secondary-foreground">
                {curated.kingdom}
              </span>
            )}
            {curated?.verdict && (
              <span
                className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                  curated.verdict === 'good'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : curated.verdict === 'mixed'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                }`}
              >
                {curated.verdict} reign
              </span>
            )}
            {(curated?.highlight === 'named-woman' || curated?.id === 'mary') && (
              <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-pink-500/15 text-pink-700 dark:text-pink-300">
                Named in Matthew 1
              </span>
            )}
          </div>
          <h3 className="text-lg font-extrabold text-foreground leading-tight">{node.name}</h3>
          {(curated?.dates || curated?.era) && (
            <p className="text-xs text-muted-foreground mt-0.5">
              {[curated.dates, curated.era].filter(Boolean).join(' · ')}
            </p>
          )}
          {!curated && node.subtitle && (
            <p className="text-xs text-muted-foreground mt-0.5">{node.subtitle}</p>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close detail panel"
          className="p-1.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground transition-colors shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Curated Provenance / Tradition badge */}
        {curated && (
          <div className="flex items-center gap-1.5 text-[11px] font-semibold">
            {curated.tradition ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
                <Sparkles className="w-3 h-3" /> Tradition / Scholarly Reconstruction
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="w-3 h-3" /> Biblical Text
              </span>
            )}
          </div>
        )}

        {/* Curated Detail Summary */}
        {curated?.detail && (
          <p className="text-sm text-foreground/90 leading-relaxed">{curated.detail}</p>
        )}

        {/* Era Books list */}
        {curated?.books && curated.books.length > 0 && (
          <div>
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
              Books in This Era
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {curated.books.map((b) => (
                <span
                  key={b}
                  className="text-xs px-2 py-0.5 rounded-md bg-muted text-foreground font-medium"
                >
                  {b}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Note Metadata & Excerpt */}
        {note && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" /> {note.sermonDate.toLocaleDateString()}
              </span>
              {note.preacher && (
                <span className="inline-flex items-center gap-1">
                  <User className="w-3.5 h-3.5" /> {note.preacher}
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                {note.isPublic ? (
                  <>
                    <Globe className="w-3.5 h-3.5 text-primary" /> Public
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" /> Private
                  </>
                )}
              </span>
            </div>

            {note.seriesTitle && (
              onExploreConnections ? (
                <button
                  type="button"
                  onClick={() => onExploreConnections(`series_${note.seriesTitle}`)}
                  className="text-xs font-semibold text-violet-600 dark:text-violet-400 hover:underline text-left inline-flex items-center gap-1"
                  title={`Explore connections for ${note.seriesTitle}`}
                >
                  Series: {note.seriesTitle}
                </button>
              ) : (
                <p className="text-xs font-semibold text-violet-600 dark:text-violet-400">
                  Series: {note.seriesTitle}
                </p>
              )
            )}

            {note.tags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {note.tags.map((t) => (
                  <span
                    key={t}
                    className="text-[11px] px-2 py-0.5 rounded-full bg-green-500/10 text-green-700 dark:text-green-300 font-medium"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}

            <p className="text-sm text-muted-foreground leading-relaxed line-clamp-5">
              {stripHtml(note.content) || 'No written content yet.'}
            </p>

            <div className="flex flex-wrap gap-2 pt-1">
              {onOpenNote && note.docId && (
                <button
                  type="button"
                  onClick={() => onOpenNote(note.docId!)}
                  className="px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 transition-colors"
                >
                  Open Note
                </button>
              )}
              {onExploreConnections && (
                <button
                  type="button"
                  onClick={() => onExploreConnections(node.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border text-xs font-semibold text-foreground hover:bg-muted transition-colors"
                >
                  <Network className="w-3.5 h-3.5" /> Explore Connections
                </button>
              )}
            </div>
          </div>
        )}

        {/* Explore Connections CTA for Book / Series / Tag / Preacher hubs */}
        {!curated && !note && onExploreConnections && (
          <div>
            <button
              type="button"
              onClick={() => onExploreConnections(node.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 transition-colors"
            >
              <Network className="w-3.5 h-3.5" /> Explore Connections
            </button>
          </div>
        )}

        {/* Scripture Verse Chips (tappable inline api.bible fetch) */}
        {versesToShow.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
              <BookOpen className="w-3.5 h-3.5" /> Key Scripture (tap to preview)
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {versesToShow.map((ref) => (
                <button
                  key={ref}
                  type="button"
                  onClick={() => handleTapVerse(ref)}
                  className={`text-xs px-2.5 py-1 rounded-lg border font-medium transition-colors ${
                    selectedVerse === ref
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary/60 text-secondary-foreground border-border hover:bg-secondary'
                  }`}
                >
                  {ref}
                </button>
              ))}
            </div>

            {selectedVerse && (
              <div className="rounded-xl border border-border bg-background/70 p-3 text-xs">
                <p className="font-bold text-foreground mb-1">{selectedVerse}</p>
                {!user ? (
                  <p className="text-muted-foreground">
                    Sign in to preview Scripture passages inline.
                  </p>
                ) : loadingVerse ? (
                  <div className="flex items-center gap-1.5 text-muted-foreground py-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading verse...
                  </div>
                ) : verseResult ? (
                  <div>
                    <ScriptureFallbackBanner
                      fallback={verseResult.fallback}
                      fallbackReason={verseResult.fallbackReason}
                    />
                    <div
                      className="prose dark:prose-invert prose-xs max-w-none max-h-44 overflow-y-auto"
                      dangerouslySetInnerHTML={{ __html: sanitizeHtml(verseResult.html) }}
                    />
                    <ScriptureCopyrightFooter scripture={verseResult} compact />
                  </div>
                ) : (
                  <p className="text-muted-foreground">Passage text unavailable right now.</p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Cross-Dataset Links */}
        {crossLinks.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-border">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Explore Related Graphs
            </h4>
            <div className="flex flex-col gap-1.5">
              {crossLinks.map((link) => (
                <button
                  key={`${link.datasetId}:${link.nodeId || ''}`}
                  type="button"
                  onClick={() => onNavigateDataset(link.datasetId, link.nodeId)}
                  className="flex items-center justify-between gap-2 text-left px-3 py-2 rounded-xl border border-border bg-background/60 hover:bg-primary/5 hover:border-primary/40 text-xs font-semibold text-foreground transition-colors"
                >
                  <span>{link.label}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-primary shrink-0" />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Linked User Notes & Community Notes for Curated Nodes */}
        {curated && (
          <div className="space-y-3 pt-2 border-t border-border">
            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                My Notes on These Verses ({matchedUserNotes.length})
              </h4>
              {matchedUserNotes.length > 0 ? (
                <div className="space-y-1.5">
                  {matchedUserNotes.map((n) => (
                    <button
                      key={n.docId}
                      type="button"
                      onClick={() => onOpenNote?.(n.docId!)}
                      className="w-full text-left px-3 py-2 rounded-xl border border-border hover:border-primary/50 hover:bg-muted/50 transition-colors"
                    >
                      <p className="text-xs font-bold text-foreground truncate">{n.title}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {n.sermonDate.toLocaleDateString()}
                        {n.seriesTitle ? ` · ${n.seriesTitle}` : ''}
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No personal notes reference these chapters yet.
                </p>
              )}
            </div>

            {matchedCommunityNotes.length > 0 && (
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                  Community Notes ({matchedCommunityNotes.length})
                </h4>
                <div className="space-y-1.5">
                  {matchedCommunityNotes.slice(0, 5).map((n) => (
                    <div
                      key={n.docId}
                      className="px-3 py-2 rounded-xl border border-border bg-muted/20"
                    >
                      <p className="text-xs font-bold text-foreground truncate">{n.title}</p>
                      <p className="text-[11px] text-muted-foreground line-clamp-2 mt-0.5">
                        {stripHtml(n.content)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Connected Notes for Book / Series / Tag / Preacher hubs */}
        {!curated && !note && (
          <div className="space-y-1.5 pt-2 border-t border-border">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Notes ({connectedNotes.length})
            </h4>
            {connectedNotes.length > 0 ? (
              <div className="space-y-1.5">
                {connectedNotes.map((n) => (
                  <button
                    key={n.docId}
                    type="button"
                    onClick={() => onOpenNote?.(n.docId!)}
                    className="w-full text-left px-3 py-2 rounded-xl border border-border hover:border-primary/50 hover:bg-muted/50 transition-colors"
                  >
                    <p className="text-xs font-bold text-foreground truncate">{n.title}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {n.sermonDate.toLocaleDateString()}
                      {n.seriesTitle ? ` · ${n.seriesTitle}` : ''}
                      {n.preacher ? ` · ${n.preacher}` : ''}
                    </p>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                No notes recorded here yet.
              </p>
            )}
          </div>
        )}

        {/* Dataset Sources Footer */}
        {activeDataset && activeDataset.sources.length > 0 && (
          <div className="pt-2 border-t border-border space-y-1">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Dataset Sources
            </h4>
            <ul className="space-y-1">
              {activeDataset.sources.map((src) => (
                <li key={src.url}>
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    {src.title} ({src.publisher}) <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </aside>
  );
}
