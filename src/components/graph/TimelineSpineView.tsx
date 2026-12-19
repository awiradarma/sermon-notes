import { useMemo } from 'react';
import { MapPin } from 'lucide-react';
import type { CuratedDataset, CuratedNode } from '../../lib/datasets';
import {
  GRAPH_COLORS,
  KEY_TIMELINE_EVENTS,
  TIMELINE_ERA_SPANS,
  TIMELINE_GRID_TICKS,
  timelineYearToPercent,
} from './graphLayouts';

interface TimelineSpineViewProps {
  dataset: CuratedDataset;
  selectedNodeId: string | null;
  currentPlanEraId: string;
  currentPlanDay: number;
  searchQuery?: string;
  onSelectEra: (node: CuratedNode) => void;
}

export function TimelineSpineView({
  dataset,
  selectedNodeId,
  currentPlanEraId,
  currentPlanDay,
  searchQuery = '',
  onSelectEra,
}: TimelineSpineViewProps) {
  const query = searchQuery.trim().toLowerCase();

  const eras = useMemo(() => {
    return dataset.nodes.map((node, idx) => {
      const span = TIMELINE_ERA_SPANS[node.id] || { startYear: -2000, endYear: 100 };
      const leftPct = timelineYearToPercent(span.startYear);
      const rightPct = timelineYearToPercent(span.endYear);
      const widthPct = Math.max(2.6, rightPct - leftPct);
      const midPct = leftPct + widthPct / 2;
      const matchesSearch =
        !query ||
        node.name.toLowerCase().includes(query) ||
        (node.dates?.toLowerCase().includes(query) ?? false) ||
        node.detail.toLowerCase().includes(query) ||
        (node.books || []).some((b) => b.toLowerCase().includes(query));

      return {
        node,
        idx,
        side: idx % 2 === 0 ? ('top' as const) : ('bottom' as const),
        leftPct,
        widthPct,
        midPct,
        isCurrentPlanEra: node.id === currentPlanEraId,
        matchesSearch,
      };
    });
  }, [dataset.nodes, currentPlanEraId, query]);

  const topEras = eras.filter((e) => e.side === 'top');
  const bottomEras = eras.filter((e) => e.side === 'bottom');

  return (
    <div
      data-testid="timeline-spine-view"
      className="flex-1 min-h-0 w-full h-full overflow-y-auto bg-background px-3 py-4 sm:px-5 lg:px-8"
    >
      {/* Desktop & Tablet Landscape: Full-width Horizontal Dotted Spine + Alternating Era Cards */}
      <div className="hidden md:flex flex-col justify-center min-h-full max-w-[1660px] mx-auto py-4 gap-3">
        {/* Top Row of Alternating Era Cards (even eras: 0, 2, 4, 6, 8, 10, 12) */}
        <div className="grid grid-cols-7 gap-3 items-stretch">
          {topEras.map(({ node, isCurrentPlanEra, matchesSearch }) => {
            const isSelected = selectedNodeId === node.id;
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectEra(node)}
                className={`h-full text-left rounded-xl border p-3.5 transition-all flex flex-col gap-2 ${
                  isSelected
                    ? 'border-primary ring-2 ring-primary/30 bg-primary/5 shadow-md'
                    : isCurrentPlanEra
                      ? 'border-teal-500/70 bg-teal-500/5 shadow-sm hover:border-teal-500'
                      : 'border-border bg-card hover:border-primary/50 hover:shadow-sm'
                } ${!matchesSearch ? 'opacity-25' : ''}`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-sm font-bold text-foreground leading-tight">
                    {node.name}
                  </span>
                  {isCurrentPlanEra && (
                    <span
                      title={`Your current Reading Plan Day ${currentPlanDay}`}
                      className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-teal-600 text-white shrink-0"
                    >
                      <MapPin className="w-2.5 h-2.5" /> Day {currentPlanDay}
                    </span>
                  )}
                </div>
                {node.dates && (
                  <span className="text-xs font-semibold text-primary">{node.dates}</span>
                )}
                <p className="text-xs text-muted-foreground line-clamp-3 leading-snug">
                  {node.detail}
                </p>
                <div className="flex flex-wrap gap-1 pt-1 mt-auto">
                  {node.books && node.books.length > 0 ? (
                    <>
                      {node.books.slice(0, 3).map((b) => (
                        <span
                          key={b}
                          className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-muted text-foreground/85 truncate max-w-full"
                        >
                          {b}
                        </span>
                      ))}
                      {node.books.length > 3 && (
                        <span className="text-[11px] font-semibold px-1 py-0.5 text-muted-foreground">
                          +{node.books.length - 3}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-[10px] italic text-muted-foreground/80">
                      400 silent years
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Horizontal Dotted Date Spine + Span Bars + Key Event Ticks */}
        <div className="relative w-full h-48 my-1 select-none" aria-label="Redemptive history timeline axis">
          {/* Dotted vertical gridlines (2000 BC, 1000 BC, 500 BC, AD 1, AD 100) */}
          {TIMELINE_GRID_TICKS.map((tick) => {
            const pct = timelineYearToPercent(tick.year);
            return (
              <div
                key={tick.label}
                style={{ left: `${pct}%` }}
                className="absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center pointer-events-none"
              >
                <div className="flex-1 border-l border-dashed border-muted-foreground/30" />
                <span className="whitespace-nowrap text-xs font-bold text-muted-foreground bg-background/95 px-1.5 py-0.5 rounded">
                  {tick.label}
                </span>
                <div className="h-3 border-l border-dashed border-muted-foreground/30" />
              </div>
            );
          })}

          {/* Horizontal dotted central spine */}
          <div className="absolute left-[2%] right-[3%] top-1/2 -translate-y-1/2 border-t-2 border-dotted border-muted-foreground/45" />

          {/* Era Span Bars along the spine */}
          {eras.map(({ node, leftPct, widthPct, midPct, side, isCurrentPlanEra, matchesSearch }) => {
            const isSelected = selectedNodeId === node.id;
            const barTop = side === 'top' ? 'calc(50% - 16px)' : 'calc(50% + 5px)';
            return (
              <div key={node.id} className={!matchesSearch ? 'opacity-25' : ''}>
                {/* Vertical connector stem toward alternating card row */}
                <div
                  style={{
                    left: `${midPct}%`,
                    top: side === 'top' ? '0px' : 'calc(50% + 17px)',
                    height: side === 'top' ? 'calc(50% - 16px)' : 'calc(50% - 17px)',
                  }}
                  className={`absolute w-px -translate-x-1/2 pointer-events-none ${
                    isSelected
                      ? 'bg-primary'
                      : isCurrentPlanEra
                        ? 'bg-teal-500'
                        : 'bg-border'
                  }`}
                />
                {/* Clickable Era Span Bar */}
                <button
                  type="button"
                  onClick={() => onSelectEra(node)}
                  title={`${node.name} (${node.dates || ''})`}
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    top: barTop,
                    backgroundColor: isCurrentPlanEra
                      ? GRAPH_COLORS.planNote
                      : isSelected
                        ? '#1d4ed8'
                        : GRAPH_COLORS.era,
                  }}
                  className={`absolute h-3 rounded-full transition-all hover:scale-y-125 focus:outline-none ${
                    isSelected ? 'ring-2 ring-primary ring-offset-2 ring-offset-background z-20' : 'z-10'
                  }`}
                />
              </div>
            );
          })}

          {/* Key Event Ticks on the axis */}
          {KEY_TIMELINE_EVENTS.map((ev, idx) => {
            const pct = timelineYearToPercent(ev.year);
            const labelAbove = idx % 2 === 0;
            return (
              <div
                key={ev.id}
                style={{ left: `${pct}%` }}
                className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-20 pointer-events-none flex flex-col items-center"
              >
                <span className="w-3 h-3 rotate-45 bg-foreground border-2 border-background shadow-sm" />
                <span
                  className={`absolute whitespace-nowrap text-[11px] font-bold px-2 py-0.5 rounded bg-background/95 border border-border/80 text-foreground shadow-sm ${
                    labelAbove ? '-top-9' : 'top-6'
                  }`}
                >
                  {ev.shortLabel} · {ev.dateLabel}
                </span>
              </div>
            );
          })}
        </div>

        {/* Bottom Row of Alternating Era Cards (odd eras: 1, 3, 5, 7, 9, 11) */}
        <div className="grid grid-cols-6 gap-3 items-stretch px-6">
          {bottomEras.map(({ node, isCurrentPlanEra, matchesSearch }) => {
            const isSelected = selectedNodeId === node.id;
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectEra(node)}
                className={`h-full text-left rounded-xl border p-3.5 transition-all flex flex-col gap-2 ${
                  isSelected
                    ? 'border-primary ring-2 ring-primary/30 bg-primary/5 shadow-md'
                    : isCurrentPlanEra
                      ? 'border-teal-500/70 bg-teal-500/5 shadow-sm hover:border-teal-500'
                      : 'border-border bg-card hover:border-primary/50 hover:shadow-sm'
                } ${!matchesSearch ? 'opacity-25' : ''}`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-sm font-bold text-foreground leading-tight">
                    {node.name}
                  </span>
                  {isCurrentPlanEra && (
                    <span
                      title={`Your current Reading Plan Day ${currentPlanDay}`}
                      className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-teal-600 text-white shrink-0"
                    >
                      <MapPin className="w-2.5 h-2.5" /> Day {currentPlanDay}
                    </span>
                  )}
                </div>
                {node.dates && (
                  <span className="text-xs font-semibold text-primary">{node.dates}</span>
                )}
                <p className="text-xs text-muted-foreground line-clamp-3 leading-snug">
                  {node.detail}
                </p>
                {node.books && node.books.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1 mt-auto">
                    {node.books.slice(0, 3).map((b) => (
                      <span
                        key={b}
                        className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-muted text-foreground/85 truncate max-w-full"
                      >
                        {b}
                      </span>
                    ))}
                    {node.books.length > 3 && (
                      <span className="text-[11px] font-semibold px-1 py-0.5 text-muted-foreground">
                        +{node.books.length - 3}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Mobile (< 768px): Fit-to-width compact vertical spine with compressed span bars + compact Name & Dates cards */}
      <div className="md:hidden space-y-4 pb-8">
        {/* Compact Horizontal Mini-Spine Overview Bar */}
        <div className="bg-card border border-border rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between text-[10px] font-bold text-muted-foreground">
            <span>4000 BC</span>
            <span>1000 BC</span>
            <span>500 BC</span>
            <span>AD 1</span>
            <span>AD 100</span>
          </div>
          <div className="relative h-5 w-full">
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 border-t-2 border-dotted border-muted-foreground/40" />
            {eras.map(({ node, leftPct, widthPct, isCurrentPlanEra }) => (
              <button
                key={node.id}
                type="button"
                aria-label={node.name}
                onClick={() => onSelectEra(node)}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                  backgroundColor: isCurrentPlanEra ? GRAPH_COLORS.planNote : GRAPH_COLORS.era,
                }}
                className={`absolute top-1/2 -translate-y-1/2 h-2.5 rounded-full ${
                  selectedNodeId === node.id ? 'ring-2 ring-primary' : ''
                }`}
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {KEY_TIMELINE_EVENTS.map((ev) => (
              <span
                key={ev.id}
                className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-muted text-muted-foreground"
              >
                {ev.shortLabel} ({ev.dateLabel})
              </span>
            ))}
          </div>
        </div>

        {/* Compact alternating vertical era cards (Name + Dates + You are here; full detail in panel) */}
        <div className="relative pl-6 space-y-2.5">
          <div className="absolute left-2.5 top-2 bottom-2 border-l-2 border-dotted border-muted-foreground/40" />
          {eras.map(({ node, isCurrentPlanEra, matchesSearch }) => {
            const isSelected = selectedNodeId === node.id;
            return (
              <div key={node.id} className={`relative ${!matchesSearch ? 'opacity-25' : ''}`}>
                <span
                  style={{
                    backgroundColor: isCurrentPlanEra ? GRAPH_COLORS.planNote : GRAPH_COLORS.era,
                  }}
                  className="absolute -left-[19px] top-3.5 w-3 h-3 rounded-full border-2 border-background shadow-sm"
                />
                <button
                  type="button"
                  onClick={() => onSelectEra(node)}
                  className={`w-full text-left rounded-xl border px-3 py-2.5 transition-all flex items-center justify-between gap-2 ${
                    isSelected
                      ? 'border-primary ring-2 ring-primary/25 bg-primary/5'
                      : isCurrentPlanEra
                        ? 'border-teal-500/70 bg-teal-500/5'
                        : 'border-border bg-card'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-foreground truncate">{node.name}</p>
                    {node.dates && (
                      <p className="text-xs font-medium text-primary">{node.dates}</p>
                    )}
                  </div>
                  {isCurrentPlanEra && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-600 text-white shrink-0">
                      <MapPin className="w-3 h-3" /> You are here
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
