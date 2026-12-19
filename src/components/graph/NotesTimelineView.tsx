import { useMemo, useState } from 'react';
import { User, ZoomIn, ZoomOut, X } from 'lucide-react';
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
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface DisambiguationCluster {
  laneName: string;
  pct: number;
  notes: Note[];
}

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
  const [timelineZoom, setTimelineZoom] = useState<number>(1);
  const [disambiguate, setDisambiguate] = useState<DisambiguationCluster | null>(null);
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

    // Year gridlines & earliest-year region label
    const startDate = new Date(startTs);
    const endDate = new Date(endTs);
    const startYear = startDate.getFullYear();
    const endYear = endDate.getFullYear();
    const yearTicks: Array<{ year: number; pct: number; isRegionLabel?: boolean }> = [];
    for (let y = startYear; y <= endYear + 1; y++) {
      const jan1 = new Date(y, 0, 1).getTime();
      if (jan1 >= startTs && jan1 <= endTs) {
        yearTicks.push({ year: y, pct: ((jan1 - startTs) / spanMs) * 100 });
      }
    }
    const earliestNoteYear = new Date(minTs).getFullYear();
    const hasEarliestYear = yearTicks.some((t) => t.year === earliestNoteYear);
    if (!hasEarliestYear) {
      yearTicks.unshift({ year: earliestNoteYear, pct: 3.5, isRegionLabel: true });
    } else if (yearTicks.length === 0) {
      yearTicks.push({ year: earliestNoteYear, pct: 50, isRegionLabel: true });
    }

    // Month ticks along the axis
    const totalMonths = Math.max(
      1,
      (endYear - startYear) * 12 + (endDate.getMonth() - startDate.getMonth()),
    );
    const monthStride = totalMonths <= 10 ? 1 : totalMonths <= 24 ? 2 : 3;
    const monthTicks: Array<{ key: string; label: string; pct: number }> = [];
    const cursor = new Date(startYear, startDate.getMonth(), 1);
    while (cursor.getTime() <= endTs) {
      const ts = cursor.getTime();
      if (ts >= startTs && ts <= endTs) {
        const pct = ((ts - startTs) / spanMs) * 100;
        const m = cursor.getMonth();
        if (m !== 0 && m % monthStride === 0 && pct >= 4 && pct <= 96) {
          monthTicks.push({
            key: `${cursor.getFullYear()}-${m}`,
            label: MONTH_NAMES[m],
            pct,
          });
        }
      }
      cursor.setMonth(cursor.getMonth() + 1);
    }

    // Monthly activity density bars (visual cadence summary distinct from Notes By Month)
    const densityMap = new Map<string, { key: string; label: string; count: number; ts: number }>();
    for (const n of filteredNotes) {
      const y = n.sermonDate.getFullYear();
      const m = n.sermonDate.getMonth();
      const key = `${y}-${String(m + 1).padStart(2, '0')}`;
      const existing = densityMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        densityMap.set(key, {
          key,
          label: `${MONTH_NAMES[m]} '${String(y).slice(-2)}`,
          count: 1,
          ts: new Date(y, m, 1).getTime(),
        });
      }
    }
    const monthlyDensity = Array.from(densityMap.values()).sort((a, b) => a.ts - b.ts);
    const maxMonthCount = Math.max(1, ...monthlyDensity.map((m) => m.count));

    // Count series frequencies to form top lanes + "Standalone"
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
    const hasStandalone = filteredNotes.some(
      (n) => !n.seriesTitle?.trim() || !topSet.has(n.seriesTitle.trim()),
    );
    if (hasStandalone) laneNames.push('Standalone');

    const matchesQuery = (note: Note) =>
      !query ||
      note.title.toLowerCase().includes(query) ||
      (note.seriesTitle?.toLowerCase().includes(query) ?? false) ||
      (note.tags || []).some((t) => t.toLowerCase().includes(query)) ||
      (note.verses || []).some((v) => v.toLowerCase().includes(query));

    const lanes = laneNames.map((laneName) => {
      const sortedLaneNotes = filteredNotes
        .filter((n) => {
          const s = n.seriesTitle?.trim() || '';
          if (laneName === 'Standalone') return !s || !topSet.has(s);
          return s === laneName;
        })
        .sort((a, b) => a.sermonDate.getTime() - b.sermonDate.getTime());

      const staggerCycle = [0, -8, 8, -14, 14];
      let clusterIdx = 0;
      let prevPct = -100;

      const laneNotes = sortedLaneNotes.map((note) => {
        const pct = dateToPercent(note.sermonDate);
        if (pct - prevPct < 1.4) {
          clusterIdx += 1;
        } else {
          clusterIdx = 0;
        }
        prevPct = pct;

        return {
          note,
          pct,
          yOffsetPx: staggerCycle[clusterIdx % staggerCycle.length],
          isPlan: isPlanReflectionNote(note),
          matchesSearch: matchesQuery(note),
        };
      });

      return {
        laneName,
        isPlanLane: laneName === PLAN_SERIES_TITLE,
        items: laneNotes,
      };
    });

    return { yearTicks, monthTicks, lanes, monthlyDensity, maxMonthCount };
  }, [filteredNotes, planOverlay, query]);

  const handleDotClick = (
    laneName: string,
    laneItems: Array<{ note: Note; pct: number }>,
    clickedNote: Note,
    clickedPct: number,
  ) => {
    const thresholdPct = Math.max(2.4, 3.2 / timelineZoom);
    const nearby = laneItems
      .filter((item) => Math.abs(item.pct - clickedPct) <= thresholdPct)
      .map((item) => item.note);

    if (nearby.length > 1) {
      setDisambiguate({ laneName, pct: clickedPct, notes: nearby });
      return;
    }

    setDisambiguate(null);
    onSelectNote(clickedNote);
  };

  return (
    <div
      data-testid="notes-timeline-view"
      className="flex-1 min-h-0 w-full h-full overflow-y-auto bg-background px-3 py-4 sm:px-5 lg:px-8 pb-20"
    >
      <div className="max-w-[1600px] min-h-full mx-auto flex flex-col gap-4">
        {/* Preacher Filter Row + Zoom Controls (accessible on both mobile and desktop) */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {preachers.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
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
          ) : (
            <div />
          )}

          <div className="inline-flex items-center gap-1 bg-card border border-border rounded-lg px-2 py-1 text-xs">
            <span className="text-[11px] font-semibold text-muted-foreground mr-1">Zoom</span>
            <button
              type="button"
              onClick={() => setTimelineZoom((z) => Math.max(1, z - 1))}
              disabled={timelineZoom <= 1}
              aria-label="Zoom out timeline"
              className="p-1 rounded hover:bg-muted disabled:opacity-35"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-bold text-foreground w-7 text-center">{timelineZoom}×</span>
            <button
              type="button"
              onClick={() => setTimelineZoom((z) => Math.min(3, z + 1))}
              disabled={timelineZoom >= 3}
              aria-label="Zoom in timeline"
              className="p-1 rounded hover:bg-muted disabled:opacity-35"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {!timelineModel ? (
          <div className="flex-1 flex items-center justify-center py-16 text-muted-foreground text-sm">
            No notes available yet.
          </div>
        ) : (
          <>
            {/* Compact Monthly Density Sparkbar (visual cadence overview across all widths) */}
            <div
              data-testid="over-time-density"
              className="bg-card border border-border rounded-2xl px-4 py-3 shadow-sm space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-foreground">Notes over time</span>
                <span className="text-muted-foreground">
                  {filteredNotes.length} {filteredNotes.length === 1 ? 'note' : 'notes'} across{' '}
                  {timelineModel.monthlyDensity.length}{' '}
                  {timelineModel.monthlyDensity.length === 1 ? 'month' : 'months'}
                </span>
              </div>
              <div className="flex items-end gap-1.5 h-14 overflow-x-auto pb-1">
                {timelineModel.monthlyDensity.map((m) => {
                  const pctHeight = Math.max(16, Math.round((m.count / timelineModel.maxMonthCount) * 100));
                  return (
                    <div
                      key={m.key}
                      title={`${m.label}: ${m.count} ${m.count === 1 ? 'note' : 'notes'}`}
                      className="flex flex-col items-center justify-end gap-1 min-w-[28px] flex-1 h-full"
                    >
                      <div className="w-full flex-1 flex items-end justify-center">
                        <div
                          style={{
                            height: `${pctHeight}%`,
                            backgroundColor: GRAPH_COLORS.note,
                          }}
                          className="w-full max-w-[24px] rounded-t-md opacity-85"
                        />
                      </div>
                      <span className="text-[9px] text-muted-foreground leading-none whitespace-nowrap">
                        {m.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Responsive Horizontal Series Lanes (works on mobile with horizontal scroll AND full-width desktop) */}
            <div className="flex flex-1 flex-col bg-card border border-border rounded-2xl p-4 sm:p-5 shadow-sm gap-3 min-h-[360px]">
              <div className="flex-1 overflow-x-auto flex flex-col">
                <div
                  style={{ width: `${Math.max(100, timelineZoom * 100)}%` }}
                  className="flex-1 flex flex-col min-w-[540px] md:min-w-full"
                >
                  {/* Year & Month Axis Header */}
                  <div className="flex items-end pb-2">
                    <div className="w-28 sm:w-44 shrink-0 sticky left-0 z-20 bg-card text-[11px] font-bold uppercase tracking-wider text-muted-foreground pr-3">
                      Series Lane
                    </div>
                    <div className="relative flex-1 h-10">
                      {timelineModel.yearTicks.map((tick) => (
                        <span
                          key={`yr-${tick.year}`}
                          style={{ left: `${tick.pct}%` }}
                          className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-xs font-extrabold text-foreground"
                        >
                          {tick.year}
                        </span>
                      ))}
                      {timelineModel.monthTicks.map((mt) => (
                        <span
                          key={`mo-${mt.key}`}
                          style={{ left: `${mt.pct}%` }}
                          className="absolute bottom-0 -translate-x-1/2 whitespace-nowrap text-[10px] font-semibold text-muted-foreground"
                        >
                          {mt.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Series Lanes */}
                  <div className="flex-1 flex flex-col justify-evenly divide-y divide-border/70 border-t border-border">
                    {timelineModel.lanes.map((lane) => {
                      const planPoints = planOverlay
                        ? lane.items.filter((i) => i.isPlan)
                        : [];

                      return (
                        <div
                          key={lane.laneName}
                          className="flex-1 flex items-center py-3 min-h-[64px]"
                        >
                          <div className="w-28 sm:w-44 shrink-0 sticky left-0 z-20 bg-card pr-3">
                            <p
                              className="text-xs font-bold text-foreground truncate"
                              title={lane.laneName}
                            >
                              {lane.laneName}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {lane.items.length} {lane.items.length === 1 ? 'note' : 'notes'}
                            </p>
                          </div>

                          <div className="relative flex-1 h-12">
                            {timelineModel.yearTicks
                              .filter((t) => !t.isRegionLabel)
                              .map((tick) => (
                                <div
                                  key={`gl-yr-${tick.year}`}
                                  style={{ left: `${tick.pct}%` }}
                                  className="absolute top-0 bottom-0 border-l border-dashed border-muted-foreground/30 pointer-events-none"
                                />
                              ))}

                            {timelineModel.monthTicks.map((mt) => (
                              <div
                                key={`gl-mo-${mt.key}`}
                                style={{ left: `${mt.pct}%` }}
                                className="absolute top-0 bottom-0 border-l border-dotted border-muted-foreground/15 pointer-events-none"
                              />
                            ))}

                            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-border/80 pointer-events-none" />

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

                            {lane.items.map(({ note, pct, yOffsetPx, isPlan, matchesSearch }) => {
                              const isSelected = selectedNoteId === `note_${note.docId}`;
                              const dotColor = isPlan ? GRAPH_COLORS.planNote : GRAPH_COLORS.note;

                              return (
                                <button
                                  key={note.docId}
                                  type="button"
                                  aria-label={`${note.title} (${note.sermonDate.toLocaleDateString()})`}
                                  onClick={() =>
                                    handleDotClick(lane.laneName, lane.items, note, pct)
                                  }
                                  onMouseEnter={() => setHoveredNote(note)}
                                  onMouseLeave={() =>
                                    setHoveredNote((cur) => (cur?.docId === note.docId ? null : cur))
                                  }
                                  onFocus={() => setHoveredNote(note)}
                                  onBlur={() =>
                                    setHoveredNote((cur) => (cur?.docId === note.docId ? null : cur))
                                  }
                                  style={{
                                    left: `${pct}%`,
                                    transform: `translate(-50%, calc(-50% + ${yOffsetPx}px))`,
                                  }}
                                  className={`group absolute top-1/2 w-11 h-11 flex items-center justify-center rounded-full focus:outline-none ${
                                    isSelected ? 'z-20' : 'z-10'
                                  } ${!matchesSearch ? 'opacity-20' : ''}`}
                                >
                                  <span
                                    style={{ backgroundColor: dotColor }}
                                    className={`block rounded-full border-2 border-background shadow-sm transition-transform group-hover:scale-150 group-focus:scale-150 ${
                                      isSelected
                                        ? 'w-4 h-4 ring-2 ring-primary scale-125'
                                        : 'w-3.5 h-3.5'
                                    }`}
                                  />
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Overlapping-dot Disambiguation Bar */}
              {disambiguate && (
                <div className="rounded-xl border border-primary/40 bg-primary/5 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-foreground">
                      {disambiguate.notes.length} overlapping notes in {disambiguate.laneName} — pick one:
                    </span>
                    <button
                      type="button"
                      onClick={() => setDisambiguate(null)}
                      aria-label="Close disambiguation picker"
                      className="p-1 rounded hover:bg-muted text-muted-foreground"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {disambiguate.notes.map((n) => (
                      <button
                        key={n.docId}
                        type="button"
                        onClick={() => {
                          setDisambiguate(null);
                          onSelectNote(n);
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-border bg-card hover:border-primary text-xs font-semibold text-foreground transition-colors"
                      >
                        {n.title}{' '}
                        <span className="text-muted-foreground font-normal">
                          · {n.sermonDate.toLocaleDateString()}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Calm Hover / Tap Readout Footer */}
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
                    Tap or hover any dot for details · Scroll horizontally or zoom to spread dense dates.
                  </span>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
