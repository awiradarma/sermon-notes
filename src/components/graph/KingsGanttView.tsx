import { useMemo, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import type { CuratedDataset, CuratedNode } from '../../lib/datasets';
import { GRAPH_COLORS, parseReignSpanBC } from './graphLayouts';

interface KingsGanttViewProps {
  dataset: CuratedDataset;
  selectedNodeId: string | null;
  searchQuery?: string;
  onSelectKing: (node: CuratedNode) => void;
}

const AXIS_START_BC = 1060;
const AXIS_END_BC = 572;
const AXIS_SPAN = AXIS_START_BC - AXIS_END_BC; // 488 years
const CENTURY_TICKS = [1000, 900, 800, 700, 600];

const VERDICT_COLOR_MAP: Record<string, string> = {
  good: GRAPH_COLORS.verdictGood,
  mixed: GRAPH_COLORS.verdictMixed,
  evil: GRAPH_COLORS.verdictEvil,
};

function yearToPct(yearBC: number): number {
  return Math.max(0, Math.min(100, ((AXIS_START_BC - yearBC) / AXIS_SPAN) * 100));
}

interface PositionedKingBar {
  node: CuratedNode;
  startBC: number;
  endBC: number;
  duration: number;
  leftPct: number;
  widthPct: number;
  midPct: number;
  color: string;
  labelInside: boolean;
  calloutTier: number; // 0, 1, 2 for clean leader-line stacking on short reigns
  calloutAbove: boolean;
  matchesSearch: boolean;
}

function buildLaneBars(
  kings: CuratedNode[],
  defaultAbove: boolean,
  query: string,
  forceAboveOnly = false,
): PositionedKingBar[] {
  const sorted = [...kings].sort((a, b) => {
    const sa = parseReignSpanBC(a.dates)?.startBC ?? 900;
    const sb = parseReignSpanBC(b.dates)?.startBC ?? 900;
    if (sa !== sb) return sb - sa;
    return (a.level ?? 0) - (b.level ?? 0);
  });

  // Track rightmost label edge per callout slot (above/below x tier 0..2) so zero labels ever collide
  const slotRightEdge = new Map<string, number>();

  return sorted.map((node, idx) => {
    const span = parseReignSpanBC(node.dates) || { startBC: 900, endBC: 890, duration: 10 };
    const leftPct = yearToPct(span.startBC);
    const rightPct = yearToPct(span.endBC);
    const rawWidthPct = Math.max(0, rightPct - leftPct);
    // Short reigns (Zimri 7d, Shallum 1mo, 1-year reigns) get a crisp minimum visible bar width
    const widthPct = Math.max(0.65, rawWidthPct);
    const midPct = leftPct + widthPct / 2;

    const shortLabel = node.name.replace(/\s*\(Israel\)|\s*\(queen\)/gi, '');
    const estimatedLabelPct = Math.max(3.6, shortLabel.length * 0.44);
    const labelInside = rawWidthPct >= Math.max(4.4, shortLabel.length * 0.48);

    let calloutAbove = defaultAbove;
    let calloutTier = 0;

    if (!labelInside) {
      // Alternate above/below first, then stack across 3 clean tiers if packed tightly (e.g. 885 BC / 752 BC)
      const candidates: Array<{ above: boolean; tier: number }> = forceAboveOnly
        ? [
            { above: true, tier: 0 },
            { above: true, tier: 1 },
            { above: true, tier: 2 },
          ]
        : [
            { above: idx % 2 === 0 ? defaultAbove : !defaultAbove, tier: 0 },
            { above: idx % 2 === 0 ? !defaultAbove : defaultAbove, tier: 0 },
            { above: defaultAbove, tier: 1 },
            { above: !defaultAbove, tier: 1 },
            { above: defaultAbove, tier: 2 },
            { above: !defaultAbove, tier: 2 },
          ];

      let chosen = candidates[0];
      for (const cand of candidates) {
        const key = `${cand.above ? 'a' : 'b'}-${cand.tier}`;
        const prevRight = slotRightEdge.get(key) ?? -100;
        const leftEdge = midPct - estimatedLabelPct / 2;
        if (leftEdge >= prevRight + 0.6) {
          chosen = cand;
          break;
        }
      }

      calloutAbove = chosen.above;
      calloutTier = chosen.tier;
      const chosenKey = `${calloutAbove ? 'a' : 'b'}-${calloutTier}`;
      slotRightEdge.set(chosenKey, midPct + estimatedLabelPct / 2);
    }

    const matchesSearch =
      !query ||
      node.name.toLowerCase().includes(query) ||
      (node.dates?.toLowerCase().includes(query) ?? false) ||
      node.detail.toLowerCase().includes(query);

    return {
      node,
      startBC: span.startBC,
      endBC: span.endBC,
      duration: span.duration,
      leftPct,
      widthPct,
      midPct,
      color: (node.verdict && VERDICT_COLOR_MAP[node.verdict]) || GRAPH_COLORS.series,
      labelInside,
      calloutTier,
      calloutAbove,
      matchesSearch,
    };
  });
}

export function KingsGanttView({
  dataset,
  selectedNodeId,
  searchQuery = '',
  onSelectKing,
}: KingsGanttViewProps) {
  const [mobileZoom, setMobileZoom] = useState(1);
  const query = searchQuery.trim().toLowerCase();

  const { israelBars, unitedBars, judahBars, splitPct, israelFallPct, judahFallPct } = useMemo(() => {
    const israel = dataset.nodes.filter((n) => n.kingdom === 'israel');
    const united = dataset.nodes.filter((n) => n.kingdom === 'united');
    const judah = dataset.nodes.filter((n) => n.kingdom === 'judah');

    return {
      israelBars: buildLaneBars(israel, true, query),
      unitedBars: buildLaneBars(united, true, query, true),
      judahBars: buildLaneBars(judah, false, query),
      splitPct: yearToPct(930),
      israelFallPct: yearToPct(722),
      judahFallPct: yearToPct(586),
    };
  }, [dataset.nodes, query]);

  const renderCallout = (bar: PositionedKingBar, yOffsetPx = 0) => {
    if (bar.labelInside) return null;
    const isSelected = selectedNodeId === bar.node.id;
    const shortName = bar.node.name.replace(/\s*\(Israel\)|\s*\(queen\)/gi, '');
    const tierOffset = 20 + bar.calloutTier * 21;

    return (
      <div
        key={`lbl-${bar.node.id}`}
        style={{
          left: `${bar.midPct}%`,
          transform: `translate(-50%, ${yOffsetPx}px)`,
        }}
        className={`absolute top-1/2 z-20 pointer-events-none ${!bar.matchesSearch ? 'opacity-20' : ''}`}
      >
        {/* Leader line */}
        <div
          style={{
            height: `${tierOffset - 2}px`,
            ...(bar.calloutAbove ? { bottom: '12px' } : { top: '12px' }),
          }}
          className="absolute left-1/2 -translate-x-1/2 w-px bg-muted-foreground/45"
        />
        {/* Clickable compact label pill */}
        <button
          type="button"
          onClick={() => onSelectKing(bar.node)}
          style={
            bar.calloutAbove
              ? { bottom: `${tierOffset + 10}px` }
              : { top: `${tierOffset + 10}px` }
          }
          className={`pointer-events-auto absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-bold px-1.5 py-0.5 rounded border shadow-sm transition-colors ${
            isSelected
              ? 'bg-primary text-primary-foreground border-primary z-30'
              : 'bg-background/95 text-foreground border-border/80 hover:border-primary z-20'
          }`}
        >
          {shortName}
        </button>
      </div>
    );
  };

  const renderBar = (bar: PositionedKingBar, yOffsetPx = 0) => {
    const isSelected = selectedNodeId === bar.node.id;
    const shortName = bar.node.name.replace(/\s*\(Israel\)|\s*\(queen\)/gi, '');

    return (
      <button
        key={bar.node.id}
        type="button"
        aria-label={`${bar.node.name} (${bar.node.dates || ''})`}
        title={`${bar.node.name} · ${bar.node.dates || ''} (${bar.node.verdict || ''})`}
        onClick={() => onSelectKing(bar.node)}
        style={{
          left: `${bar.leftPct}%`,
          width: `${bar.widthPct}%`,
          minWidth: '7px',
          backgroundColor: bar.color,
          transform: `translateY(calc(-50% + ${yOffsetPx}px))`,
        }}
        className={`absolute top-1/2 h-7 rounded-md border border-background/80 shadow-sm transition-all flex items-center justify-center overflow-hidden px-1 hover:brightness-110 hover:z-30 focus:outline-none ${
          isSelected ? 'ring-2 ring-primary ring-offset-2 ring-offset-background z-30' : 'z-10'
        } ${!bar.matchesSearch ? 'opacity-20' : ''}`}
      >
        {bar.labelInside && (
          <span className="text-[11px] font-bold text-white drop-shadow-sm truncate">
            {shortName}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      data-testid="kings-gantt-view"
      className="flex-1 min-h-0 w-full h-full overflow-auto bg-background flex flex-col justify-center"
    >
      {/* Mobile-only zoom bar (desktop fits all 43 kings natively at 100% width with zero scrolling) */}
      <div className="lg:hidden sticky left-0 z-20 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border bg-muted/40 text-xs">
        <span className="text-muted-foreground font-medium">Scroll horizontally or zoom</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMobileZoom((z) => Math.max(1, Number((z - 0.3).toFixed(1))))}
            aria-label="Zoom out timeline"
            className="p-1 rounded bg-card border border-border text-foreground"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-bold w-8 text-center">{mobileZoom.toFixed(1)}×</span>
          <button
            type="button"
            onClick={() => setMobileZoom((z) => Math.min(2.2, Number((z + 0.3).toFixed(1))))}
            aria-label="Zoom in timeline"
            className="p-1 rounded bg-card border border-border text-foreground"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Gantt Container: 100% width on desktop (>=1024px), horizontally scrollable on mobile */}
      <div
        className="w-full px-3 sm:px-5 lg:px-8 py-4 my-auto"
        style={{ minWidth: mobileZoom > 1 ? `${Math.round(1150 * mobileZoom)}px` : undefined }}
      >
        <div className="min-w-[1080px] lg:min-w-0 max-w-[1660px] mx-auto bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
          {/* Century Date Axis Header */}
          <div className="flex items-center border-b border-border bg-muted/30 h-9">
            <div className="sticky left-0 z-20 w-28 sm:w-36 shrink-0 px-3 bg-card/95 border-r border-border text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center h-full">
              Kingdom
            </div>
            <div className="relative flex-1 h-full">
              {CENTURY_TICKS.map((yr) => (
                <span
                  key={yr}
                  style={{ left: `${yearToPct(yr)}%` }}
                  className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-xs font-bold text-muted-foreground"
                >
                  {yr} BC
                </span>
              ))}
              <span
                style={{ left: `${splitPct}%` }}
                className="absolute bottom-0.5 -translate-x-1/2 whitespace-nowrap text-[9px] font-bold text-primary"
              >
                Split 930 BC
              </span>
            </div>
          </div>

          {/* 3 Horizontal Tracks: Israel (Top), United Kingdom (Center-Left), Judah (Bottom) */}
          <div className="relative divide-y divide-border/70">
            {/* TOP LANE: ISRAEL (NORTH) */}
            <div className="flex items-stretch h-52">
              <div className="sticky left-0 z-20 w-28 sm:w-36 shrink-0 px-3 bg-card/95 border-r border-border flex flex-col justify-center">
                <span className="text-xs font-extrabold text-foreground">Israel (North)</span>
                <span className="text-[10px] text-muted-foreground">930–722 BC · 19 kings</span>
              </div>
              <div className="relative flex-1">
                {/* Dotted century gridlines */}
                {CENTURY_TICKS.map((yr) => (
                  <div
                    key={yr}
                    style={{ left: `${yearToPct(yr)}%` }}
                    className="absolute top-0 bottom-0 border-l border-dashed border-muted-foreground/25 pointer-events-none"
                  />
                ))}
                {/* 930 BC Split Line & 722 BC Fall Marker */}
                <div
                  style={{ left: `${splitPct}%` }}
                  className="absolute top-1/2 bottom-0 border-l-2 border-primary/50 pointer-events-none"
                />
                <div
                  style={{ left: `${israelFallPct}%` }}
                  className="absolute top-3 bottom-3 border-l-2 border-dotted border-rose-500/60 pointer-events-none"
                >
                  <span className="absolute top-0 left-1.5 whitespace-nowrap text-[10px] font-bold text-rose-600 dark:text-rose-400">
                    Assyria 722 BC
                  </span>
                </div>

                {israelBars.map((b) => renderBar(b))}
                {israelBars.map((b) => renderCallout(b))}
              </div>
            </div>

            {/* MIDDLE LANE: UNITED KINGDOM (1050–930 BC feeding Solomon branch) */}
            <div className="flex items-stretch h-40 bg-muted/15">
              <div className="sticky left-0 z-20 w-28 sm:w-36 shrink-0 px-3 bg-card/95 border-r border-border flex flex-col justify-center">
                <span className="text-xs font-extrabold text-foreground">United Kingdom</span>
                <span className="text-[10px] text-muted-foreground">1050–930 BC · 4 kings</span>
              </div>
              <div className="relative flex-1">
                {CENTURY_TICKS.map((yr) => (
                  <div
                    key={yr}
                    style={{ left: `${yearToPct(yr)}%` }}
                    className="absolute top-0 bottom-0 border-l border-dashed border-muted-foreground/25 pointer-events-none"
                  />
                ))}
                {/* Vertical split branch connector at 930 BC linking Solomon to Israel (up) and Judah (down) */}
                <div
                  style={{ left: `${splitPct}%` }}
                  className="absolute top-0 bottom-0 border-l-2 border-primary/50 pointer-events-none"
                />
                {unitedBars.map((b) =>
                  renderBar(b, b.node.id === 'ish-bosheth' ? -14 : b.node.id === 'david-k' ? 18 : 0),
                )}
                {unitedBars.map((b) =>
                  renderCallout(b, b.node.id === 'ish-bosheth' ? -14 : b.node.id === 'david-k' ? 18 : 0),
                )}
              </div>
            </div>

            {/* BOTTOM LANE: JUDAH (SOUTH · DAVIDIC LINE) */}
            <div className="flex items-stretch h-52">
              <div className="sticky left-0 z-20 w-28 sm:w-36 shrink-0 px-3 bg-card/95 border-r border-border flex flex-col justify-center">
                <span className="text-xs font-extrabold text-foreground">Judah (South)</span>
                <span className="text-[10px] text-muted-foreground">930–586 BC · 20 kings</span>
              </div>
              <div className="relative flex-1">
                {CENTURY_TICKS.map((yr) => (
                  <div
                    key={yr}
                    style={{ left: `${yearToPct(yr)}%` }}
                    className="absolute top-0 bottom-0 border-l border-dashed border-muted-foreground/25 pointer-events-none"
                  />
                ))}
                <div
                  style={{ left: `${splitPct}%` }}
                  className="absolute top-0 bottom-1/2 border-l-2 border-primary/50 pointer-events-none"
                />
                <div
                  style={{ left: `${judahFallPct}%` }}
                  className="absolute top-3 bottom-3 border-l-2 border-dotted border-rose-500/60 pointer-events-none"
                >
                  <span className="absolute bottom-0 right-1.5 whitespace-nowrap text-[10px] font-bold text-rose-600 dark:text-rose-400">
                    Babylon 586 BC
                  </span>
                </div>

                {judahBars.map((b) => renderBar(b))}
                {judahBars.map((b) => renderCallout(b))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
