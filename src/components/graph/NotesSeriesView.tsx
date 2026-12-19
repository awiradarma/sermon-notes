import { useMemo } from 'react';
import { Calendar, User, Layers } from 'lucide-react';
import type { Note } from '../../lib/types';
import { PLAN_SERIES_TITLE } from '../../lib/readingPlan';
import { GRAPH_COLORS, extractBookName } from './graphLayouts';

export interface SeriesClusterSelection {
  seriesTitle: string;
  notes: Note[];
  dateRange: string;
}

interface NotesSeriesViewProps {
  notes: Note[];
  selectedSeriesId: string | null;
  selectedPreacher: string | null;
  onSelectPreacher: (preacher: string | null) => void;
  searchQuery?: string;
  onSelectSeries: (selection: SeriesClusterSelection) => void;
}

function formatMonthYear(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function NotesSeriesView({
  notes,
  selectedSeriesId,
  selectedPreacher,
  onSelectPreacher,
  searchQuery = '',
  onSelectSeries,
}: NotesSeriesViewProps) {
  const query = searchQuery.trim().toLowerCase();

  const preachers = useMemo(
    () => Array.from(new Set(notes.map((n) => n.preacher).filter(Boolean))).sort(),
    [notes],
  );

  const filteredNotes = useMemo(
    () =>
      selectedPreacher
        ? notes.filter((n) => n.preacher === selectedPreacher)
        : notes,
    [notes, selectedPreacher],
  );

  const clusters = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const note of filteredNotes) {
      const key = note.seriesTitle?.trim() || 'Standalone Notes';
      const list = map.get(key) || [];
      list.push(note);
      map.set(key, list);
    }

    const items = Array.from(map.entries()).map(([title, list]) => {
      const sorted = [...list].sort((a, b) => a.sermonDate.getTime() - b.sermonDate.getTime());
      const first = sorted[0].sermonDate;
      const last = sorted[sorted.length - 1].sermonDate;
      const firstLabel = formatMonthYear(first);
      const lastLabel = formatMonthYear(last);
      const dateRange = firstLabel === lastLabel ? firstLabel : `${firstLabel} – ${lastLabel}`;
      const seriesPreachers = Array.from(new Set(sorted.map((n) => n.preacher).filter(Boolean)));
      const topBooks = Array.from(
        new Set(sorted.flatMap((n) => (n.verses || []).map(extractBookName)).filter(Boolean)),
      ).slice(0, 4);

      const matchesSearch =
        !query ||
        title.toLowerCase().includes(query) ||
        seriesPreachers.some((p) => p.toLowerCase().includes(query)) ||
        sorted.some((n) => n.title.toLowerCase().includes(query));

      return {
        title,
        notes: sorted,
        count: sorted.length,
        dateRange,
        preachers: seriesPreachers,
        topBooks,
        isPlanSeries: title === PLAN_SERIES_TITLE,
        matchesSearch,
      };
    });

    items.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
    return items;
  }, [filteredNotes, query]);

  const maxCount = Math.max(1, ...clusters.map((c) => c.count));

  return (
    <div
      data-testid="notes-series-view"
      className="flex-1 min-h-0 w-full h-full overflow-y-auto bg-background px-3 py-4 sm:px-5 lg:px-8 pb-20"
    >
      <div className="max-w-[1600px] min-h-full mx-auto flex flex-col gap-5">
        {/* Preacher Filter Row (wraps cleanly so chips never clip off-screen) */}
        {preachers.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pb-1">
            <span className="text-xs font-semibold text-muted-foreground mr-1 shrink-0 inline-flex items-center gap-1">
              <User className="w-3.5 h-3.5" /> Preacher:
            </span>
            <button
              type="button"
              onClick={() => onSelectPreacher(null)}
              className={`px-2.5 py-1 rounded-full text-xs font-semibold border shrink-0 transition-colors ${
                !selectedPreacher
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-card text-foreground/80 border-border hover:bg-muted'
              }`}
            >
              All ({notes.length})
            </button>
            {preachers.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onSelectPreacher(selectedPreacher === p ? null : p)}
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border shrink-0 transition-colors ${
                  selectedPreacher === p
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-card text-foreground/80 border-border hover:bg-muted'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        )}

        {clusters.length === 0 ? (
          <div className="flex-1 flex items-center justify-center py-16 text-muted-foreground text-sm">
            No series match the current filter.
          </div>
        ) : (
          <div
            className={`flex-1 grid gap-4 auto-rows-fr min-h-[420px] ${
              clusters.length <= 2
                ? 'grid-cols-1 md:grid-cols-2'
                : clusters.length <= 4
                  ? 'grid-cols-1 sm:grid-cols-2'
                  : clusters.length <= 6
                    ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                    : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
            }`}
          >
            {clusters.map((cluster) => {
              const isSelected = selectedSeriesId === `series_${cluster.title}`;
              const ratio = Math.max(0.12, cluster.count / maxCount);
              const accent = cluster.isPlanSeries ? GRAPH_COLORS.planNote : GRAPH_COLORS.series;
              const latestNote = cluster.notes[cluster.notes.length - 1];

              return (
                <button
                  key={cluster.title}
                  type="button"
                  onClick={() =>
                    onSelectSeries({
                      seriesTitle: cluster.title,
                      notes: cluster.notes,
                      dateRange: cluster.dateRange,
                    })
                  }
                  className={`h-full min-h-[196px] text-left rounded-2xl border p-5 sm:p-6 transition-all flex flex-col gap-4 ${
                    isSelected
                      ? 'border-primary ring-2 ring-primary/30 bg-primary/5 shadow-md'
                      : 'border-border bg-card hover:border-primary/50 hover:shadow-sm'
                  } ${!cluster.matchesSearch ? 'opacity-20' : ''}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        style={{ backgroundColor: accent }}
                        className="w-10 h-10 rounded-xl text-white flex items-center justify-center shrink-0 mt-0.5"
                      >
                        <Layers className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <h3 className="text-base sm:text-lg font-bold text-foreground leading-snug line-clamp-2">
                          {cluster.title}
                        </h3>
                        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 inline-flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 shrink-0" /> {cluster.dateRange}
                        </p>
                      </div>
                    </div>

                    <span
                      style={{ backgroundColor: accent }}
                      className="text-xs sm:text-sm font-extrabold text-white px-3 py-1 rounded-full shrink-0"
                    >
                      {cluster.count}
                    </span>
                  </div>

                  {/* Proportional size bar */}
                  <div className="w-full h-2.5 rounded-full bg-muted overflow-hidden">
                    <div
                      style={{ width: `${Math.round(ratio * 100)}%`, backgroundColor: accent }}
                      className="h-full rounded-full"
                    />
                  </div>

                  {/* Latest note preview */}
                  {latestNote && (
                    <p className="text-xs sm:text-sm text-muted-foreground line-clamp-1">
                      <span className="font-semibold text-foreground/75">Latest:</span>{' '}
                      {latestNote.title}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5 mt-auto pt-1">
                    {cluster.preachers.slice(0, 2).map((p) => (
                      <span
                        key={p}
                        className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300"
                      >
                        {p}
                      </span>
                    ))}
                    {cluster.topBooks.map((b) => (
                      <span
                        key={b}
                        className="text-xs font-medium px-2 py-0.5 rounded bg-muted text-muted-foreground"
                      >
                        {b}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
