import { useMemo, useState } from 'react';
import { User } from 'lucide-react';
import type { Note } from '../../lib/types';
import { PLAN_SERIES_TITLE } from '../../lib/readingPlan';
import { GRAPH_COLORS, isPlanReflectionNote } from './graphLayouts';

interface NotesTimelineViewProps {
  notes: Note[];
  planOverlay: boolean;
  selectedNoteId: string | null;
  selectedPreacher: string | null;
  onSelectPreacher: (preacher: string | null) => void;
  searchQuery?: string;
  onSelectNote: (note: Note) => void;
}

const MAX_NAMED_LANES = 6;

export function NotesTimelineView({
  notes,
  planOverlay,
  selectedNoteId,
  selectedPreacher,
  onSelectPreacher,
  searchQuery = '',
  onSelectNote,
}: NotesTimelineViewProps) {
  const [hoveredNote, setHoveredNote] = useState<Note | null>(null);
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

  const timelineModel = useMemo(() => {
    if (filteredNotes.length === 0) return null;

    const times = filteredNotes.map((n) => n.sermonDate.getTime());
    const minTs = Math.min(...times);
    const maxTs = Math.max(...times);
    // Add 15 days padding on either side so edge dots never clip
    const padMs = 15 * 86_400_000;
    const startTs = minTs - padMs;
    const endTs = Math.max(maxTs + padMs, startTs + 30 * 86_400_000);
    const spanMs = endTs - startTs;

    const dateToPercent = (dt: Date) =>
      Math.max(2, Math.min(98, ((dt.getTime() - startTs) / spanMs) * 100));

    // Year gridlines (dotted, matching Kings)
    const startYear = new Date(startTs).getFullYear();
    const endYear = new Date(endTs).getFullYear();
    const yearTicks: Array<{ year: number; pct: number }> = [];
    for (let y = startYear; y <= endYear + 1; y++) {
      const jan1 = new Date(y, 0, 1).getTime();
      if (jan1 >= startTs && jan1 <= endTs) {
        yearTicks.push({ year: y, pct: ((jan1 - startTs) / spanMs) * 100 });
      }
    }
    if (yearTicks.length === 0) {
      yearTicks.push({ year: new Date(minTs).getFullYear(), pct: 50 });
    }

    // Count series frequencies to form top lanes + "Other"
    const counts = new Map<string, number>();
    for (const n of filteredNotes) {
      const s = n.seriesTitle?.trim();
      if (s) counts.set(s, (counts.get(s) || 0) + 1);
    }

    const rankedSeries = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);

    const topSeries = rankedSeries.slice(0, MAX_NAMED_LANES);
    if (planOverlay && counts.has(PLAN_SERIES_TITLE) && !topSeries.includes(PLAN_SERIES_TITLE)) {
      topSeries.unshift(PLAN_SERIES_TITLE);
    }

    const topSet = new Set(topSeries);
    const laneNames = [...topSeries];
    const hasOther = filteredNotes.some((n) => !n.seriesTitle?.trim() || !topSet.has(n.seriesTitle.trim()));
    if (hasOther) laneNames.push('Other');

    const lanes = laneNames.map((laneName) => {
      const laneNotes = filteredNotes
        .filter((n) => {
          const s = n.seriesTitle?.trim() || '';
          if (laneName === 'Other') return !s || !topSet.has(s);
          return s === laneName;
        })
        .sort((a, b) => a.sermonDate.getTime() - b.sermonDate.getTime())
        .map((note) => ({
          note,
          pct: dateToPercent(note.sermonDate),
          isPlan: isPlanReflectionNote(note),
          matchesSearch:
            !query ||
            note.title.toLowerCase().includes(query) ||
            (note.seriesTitle?.toLowerCase().includes(query) ?? false) ||
            (note.tags || []).some((t) => t.toLowerCase().includes(query)) ||
            (note.verses || []).some((v) => v.toLowerCase().includes(query)),
        }));

      return {
        laneName,
        isPlanLane: laneName === PLAN_SERIES_TITLE,
        items: laneNotes,
      };
    });

    return { yearTicks, lanes };
  }, [filteredNotes, planOverlay, query]);

  return (
    <div
      data-testid="notes-timeline-view"
      className="flex-1 min-h-0 w-full h-full overflow-y-auto bg-background px-3 py-4 sm:px-5 lg:px-8 pb-20"
    >
      <div className="max-w-[1600px] mx-auto space-y-4">
        {/* Preacher Filter Row */}
        {preachers.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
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
              All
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

        {!timelineModel ? (
          <div className="text-center py-16 text-muted-foreground text-sm">
            No notes available for the timeline.
          </div>
        ) : (
          <div className="bg-card border border-border rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
            {/* Year Axis Header */}
            <div className="flex items-center">
              <div className="w-28 sm:w-44 shrink-0 text-[11px] font-bold uppercase tracking-wider text-muted-foreground pr-3">
                Series Lane
              </div>
              <div className="relative flex-1 h-6">
                {timelineModel.yearTicks.map((tick) => (
                  <span
                    key={tick.year}
                    style={{ left: `${tick.pct}%` }}
                    className="absolute top-0 -translate-x-1/2 text-[11px] font-bold text-muted-foreground"
                  >
                    {tick.year}
                  </span>
                ))}
              </div>
            </div>

            {/* Lanes with dotted year gridlines */}
            <div className="relative divide-y divide-border/70 border-t border-border">
              {timelineModel.lanes.map((lane) => {
                const planPoints = planOverlay
                  ? lane.items.filter((i) => i.isPlan)
                  : [];

                return (
                  <div key={lane.laneName} className="flex items-center py-3.5 min-h-[56px]">
                    <div className="w-28 sm:w-44 shrink-0 pr-3">
                      <p className="text-xs font-bold text-foreground truncate" title={lane.laneName}>
                        {lane.laneName}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {lane.items.length} {lane.items.length === 1 ? 'note' : 'notes'}
                      </p>
                    </div>

                    <div className="relative flex-1 h-9">
                      {/* Dotted vertical year gridlines */}
                      {timelineModel.yearTicks.map((tick) => (
                        <div
                          key={tick.year}
                          style={{ left: `${tick.pct}%` }}
                          className="absolute top-0 bottom-0 border-l border-dashed border-muted-foreground/25 pointer-events-none"
                        />
                      ))}

                      {/* Horizontal lane guide line */}
                      <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-border/80 pointer-events-none" />

                      {/* Teal sequential Plan Path line when Plan Path overlay is enabled */}
                      {planOverlay && planPoints.length > 1 && (
                        <div
                          style={{
                            left: `${planPoints[0].pct}%`,
                            width: `${Math.max(1, planPoints[planPoints.length - 1].pct - planPoints[0].pct)}%`,
                            backgroundColor: GRAPH_COLORS.planNote,
                          }}
                          className="absolute top-1/2 -translate-y-1/2 h-1 rounded-full opacity-60 pointer-events-none"
                        />
                      )}

                      {/* Note dots */}
                      {lane.items.map(({ note, pct, isPlan, matchesSearch }) => {
                        const isSelected = selectedNoteId === `note_${note.docId}`;
                        const dotColor = isPlan ? GRAPH_COLORS.planNote : GRAPH_COLORS.note;

                        return (
                          <button
                            key={note.docId}
                            type="button"
                            aria-label={`${note.title} (${note.sermonDate.toLocaleDateString()})`}
                            onClick={() => onSelectNote(note)}
                            onMouseEnter={() => setHoveredNote(note)}
                            onMouseLeave={() => setHoveredNote((cur) => (cur?.docId === note.docId ? null : cur))}
                            onFocus={() => setHoveredNote(note)}
                            onBlur={() => setHoveredNote((cur) => (cur?.docId === note.docId ? null : cur))}
                            style={{
                              left: `${pct}%`,
                              backgroundColor: dotColor,
                            }}
                            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background shadow-sm transition-transform hover:scale-150 focus:scale-150 focus:outline-none ${
                              isSelected
                                ? 'w-4 h-4 ring-2 ring-primary z-20 scale-125'
                                : 'w-3 h-3 z-10'
                            } ${!matchesSearch ? 'opacity-20' : ''}`}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Calm Hover / Tap Readout Footer (never piles overlapping titles on canvas) */}
            <div className="pt-2 border-t border-border min-h-[28px] flex items-center justify-between text-xs">
              {hoveredNote ? (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-foreground">
                  <span
                    style={{
                      backgroundColor: isPlanReflectionNote(hoveredNote)
                        ? GRAPH_COLORS.planNote
                        : GRAPH_COLORS.note,
                    }}
                    className="w-2.5 h-2.5 rounded-full inline-block"
                  />
                  <span className="font-bold">{hoveredNote.title}</span>
                  <span className="text-muted-foreground">
                    · {hoveredNote.sermonDate.toLocaleDateString()}
                  </span>
                  {hoveredNote.verses.length > 0 && (
                    <span className="text-primary font-medium">
                      · {hoveredNote.verses.slice(0, 2).join(', ')}
                    </span>
                  )}
                </div>
              ) : (
                <span className="text-muted-foreground">
                  Hover or tap a dot to preview · Click to open details.
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
