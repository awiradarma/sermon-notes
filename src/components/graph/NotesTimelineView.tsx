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
  const [desktopZoom, setDesktopZoom] = useState<number>(1);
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
    // Always label the earliest year region (e.g. 2025 when first note is mid-2025)
    const earliestNoteYear = new Date(minTs).getFullYear();
    const hasEarliestYear = yearTicks.some((t) => t.year === earliestNoteYear);
    if (!hasEarliestYear) {
      yearTicks.unshift({ year: earliestNoteYear, pct: 3.5, isRegionLabel: true });
    } else if (yearTicks.length === 0) {
      yearTicks.push({ year: earliestNoteYear, pct: 50, isRegionLabel: true });
    }

    // Month ticks along the axis (stride adapts to span length so labels stay legible)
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
    const hasOther = filteredNotes.some(
      (n) => !n.seriesTitle?.trim() || !topSet.has(n.seriesTitle.trim()),
    );
    if (hasOther) laneNames.push('Other');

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
          if (laneName === 'Other') return !s || !topSet.has(s);
          return s === laneName;
        })
        .sort((a, b) => a.sermonDate.getTime() - b.sermonDate.getTime());

      // Gently stagger vertically (-8px / 0 / +8px) when dots in the same lane fall within 1.4% so dense clusters stay legible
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

    // Chronological groups for mobile vertical timeline (newest-first or chronological? Chronological oldest→newest matches spine, grouped by Month Year)
    const chronological = [...filteredNotes]
      .sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime())
      .map((note) => ({
        note,
        isPlan: isPlanReflectionNote(note),
        matchesSearch: matchesQuery(note),
        monthGroup: note.sermonDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      }));

    const mobileGroups: Array<{ label: string; items: typeof chronological }> = [];
    for (const item of chronological) {
      const last = mobileGroups[mobileGroups.length - 1];
      if (!last || last.label !== item.monthGroup) {
        mobileGroups.push({ label: item.monthGroup, items: [item] });
      } else {
        last.items.push(item);
      }
    }

    return { yearTicks, monthTicks, lanes, mobileGroups };
  }, [filteredNotes, planOverlay, query]);

  const handleDesktopDotClick = (
    laneName: string,
    laneItems: Array<{ note: Note; pct: number }>,
    clickedNote: Note,
    clickedPct: number,
  ) => {
    // Generous overlap threshold matching ~36-44px hit radius so dense clusters (e.g. Other lane) always offer a clean picker
    const thresholdPct = Math.max(2.4, 3.2 / desktopZoom);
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
        {/* Preacher Filter Row (wraps cleanly so chips never clip) + Desktop Zoom Controls */}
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

          {/* Desktop Timeline Zoom Controls */}
          <div className="hidden md:inline-flex items-center gap-1 bg-card border border-border rounded-lg px-2 py-1 text-xs">
            <span className="text-[11px] font-semibold text-muted-foreground mr-1">Timeline Zoom</span>
            <button
              type="button"
              onClick={() => setDesktopZoom((z) => Math.max(1, z - 1))}
              disabled={desktopZoom <= 1}
              aria-label="Zoom out timeline"
              className="p-1 rounded hover:bg-muted disabled:opacity-35"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-bold text-foreground w-7 text-center">{desktopZoom}×</span>
            <button
              type="button"
              onClick={() => setDesktopZoom((z) => Math.min(3, z + 1))}
              disabled={desktopZoom >= 3}
              aria-label="Zoom in timeline"
              className="p-1 rounded hover:bg-muted disabled:opacity-35"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {!timelineModel ? (
          <div className="flex-1 flex items-center justify-center py-16 text-muted-foreground text-sm">
            No notes available for the timeline.
          </div>
        ) : (
          <>
            {/* DESKTOP (>= 768px): Full-height Horizontal Series Lanes + Year & Month Ticks + Disambiguation */}
            <div className="hidden md:flex flex-1 flex-col bg-card border border-border rounded-2xl p-5 shadow-sm gap-3 min-h-[420px]">
              <div className="flex-1 overflow-x-auto flex flex-col">
                <div
                  style={{ width: `${desktopZoom * 100}%` }}
                  className="flex-1 flex flex-col min-w-full"
                >
                  {/* Year & Month Axis Header */}
                  <div className="flex items-end pb-2">
                    <div className="w-44 shrink-0 sticky left-0 z-20 bg-card text-[11px] font-bold uppercase tracking-wider text-muted-foreground pr-3">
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

                  {/* Lanes filling available height */}
                  <div className="flex-1 flex flex-col justify-evenly divide-y divide-border/70 border-t border-border">
                    {timelineModel.lanes.map((lane) => {
                      const planPoints = planOverlay
                        ? lane.items.filter((i) => i.isPlan)
                        : [];

                      return (
                        <div
                          key={lane.laneName}
                          className="flex-1 flex items-center py-3 min-h-[68px]"
                        >
                          <div className="w-44 shrink-0 sticky left-0 z-20 bg-card pr-3">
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
                            {/* Dotted vertical year gridlines */}
                            {timelineModel.yearTicks
                              .filter((t) => !t.isRegionLabel)
                              .map((tick) => (
                                <div
                                  key={`gl-yr-${tick.year}`}
                                  style={{ left: `${tick.pct}%` }}
                                  className="absolute top-0 bottom-0 border-l border-dashed border-muted-foreground/30 pointer-events-none"
                                />
                              ))}

                            {/* Subtle dotted vertical month gridlines */}
                            {timelineModel.monthTicks.map((mt) => (
                              <div
                                key={`gl-mo-${mt.key}`}
                                style={{ left: `${mt.pct}%` }}
                                className="absolute top-0 bottom-0 border-l border-dotted border-muted-foreground/15 pointer-events-none"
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

                            {/* Note dots with generous 44px invisible hit area */}
                            {lane.items.map(({ note, pct, yOffsetPx, isPlan, matchesSearch }) => {
                              const isSelected = selectedNoteId === `note_${note.docId}`;
                              const dotColor = isPlan ? GRAPH_COLORS.planNote : GRAPH_COLORS.note;

                              return (
                                <button
                                  key={note.docId}
                                  type="button"
                                  aria-label={`${note.title} (${note.sermonDate.toLocaleDateString()})`}
                                  onClick={() =>
                                    handleDesktopDotClick(lane.laneName, lane.items, note, pct)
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

              {/* Overlapping-dot Disambiguation Bar when multiple notes cluster at same spot */}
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
                    Hover a dot to preview · Click to open details · Use Timeline Zoom to spread dense dates.
                  </span>
                )}
              </div>
            </div>

            {/* MOBILE (< 768px, e.g. iPhone SE): Vertical Chronological Spine + Generous >=48px Note Cards */}
            <div data-testid="notes-timeline-mobile" className="md:hidden space-y-5 pb-6">
              {timelineModel.mobileGroups.map((group) => (
                <section key={group.label} className="space-y-2">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground pl-1">
                    {group.label}
                  </h3>
                  <div className="relative pl-6 space-y-2.5">
                    {/* Vertical dotted date spine */}
                    <div
                      className={`absolute left-2.5 top-2 bottom-2 border-l-2 border-dotted ${
                        planOverlay ? 'border-teal-500/60' : 'border-muted-foreground/35'
                      }`}
                    />
                    {group.items.map(({ note, isPlan, matchesSearch }) => {
                      const isSelected = selectedNoteId === `note_${note.docId}`;
                      const dotColor = isPlan ? GRAPH_COLORS.planNote : GRAPH_COLORS.note;
                      const seriesAccent = isPlan ? GRAPH_COLORS.planNote : GRAPH_COLORS.series;

                      return (
                        <div key={note.docId} className={`relative ${!matchesSearch ? 'opacity-25' : ''}`}>
                          <span
                            style={{ backgroundColor: dotColor }}
                            className="absolute -left-[19px] top-4 w-3 h-3 rounded-full border-2 border-background shadow-sm"
                          />
                          <button
                            type="button"
                            onClick={() => onSelectNote(note)}
                            className={`w-full min-h-[52px] text-left rounded-xl border px-3.5 py-3 transition-all space-y-1.5 ${
                              isSelected
                                ? 'border-primary ring-2 ring-primary/25 bg-primary/5'
                                : 'border-border bg-card active:bg-muted/60'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-sm font-bold text-foreground leading-snug">
                                {note.title}
                              </p>
                              <span className="text-[11px] font-medium text-muted-foreground shrink-0">
                                {note.sermonDate.toLocaleDateString('en-US', {
                                  month: 'short',
                                  day: 'numeric',
                                })}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {note.seriesTitle && (
                                <span
                                  style={{
                                    backgroundColor: `${seriesAccent}18`,
                                    color: seriesAccent,
                                  }}
                                  className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                                >
                                  {note.seriesTitle}
                                </span>
                              )}
                              {note.preacher && (
                                <span className="text-[10px] font-medium text-muted-foreground">
                                  {note.preacher}
                                </span>
                              )}
                              {note.verses.slice(0, 2).map((v) => (
                                <span
                                  key={v}
                                  className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-muted text-foreground/80"
                                >
                                  {v}
                                </span>
                              ))}
                            </div>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
