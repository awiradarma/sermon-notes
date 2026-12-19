import type { Note } from '../../lib/types';
import { BIBLE_BOOK_META } from '../../lib/bibleBooks';
import {
  PLAN_SERIES_TITLE,
  PLAN_TAG,
  computeCanonCoverage,
  formatLocalIsoDate,
  getDayForDate,
  type ReadingPlan,
} from '../../lib/readingPlan';
import type { CuratedDataset, CuratedNode } from '../../lib/datasets';

/**
 * Single consistent color language across all My Notes modes and Curated datasets.
 * Colors never change meaning between modes.
 */
export const GRAPH_COLORS = {
  note: '#f97316',         // Orange: sermon note
  planNote: '#0d9488',     // Teal: reading plan reflection / Plan Path / "You are here"
  series: '#8b5cf6',       // Violet: sermon series
  preacher: '#2563eb',     // Royal Blue: preacher
  tag: '#16a34a',          // Green: tag
  bookUnread: '#94a3b8',   // Slate: 0% canon coverage
  bookLow: '#eab308',      // Amber: 1–49% canon coverage
  bookMid: '#3b82f6',      // Blue: 50–99% canon coverage
  bookFull: '#10b981',     // Emerald: 100% canon coverage
  era: '#3b82f6',          // Blue: redemptive-history era
  namedWoman: '#ec4899',   // Pink: four named women in Matt 1
  messiah: '#f59e0b',      // Gold: Jesus (Messiah)
  verdictGood: '#10b981',  // Emerald: good reign
  verdictMixed: '#f59e0b', // Amber: mixed reign
  verdictEvil: '#ef4444',  // Red: evil reign
} as const;

export type GraphNodeGroup =
  | 'note'
  | 'plan-note'
  | 'preacher'
  | 'series'
  | 'tag'
  | 'verse'
  | 'curated';

export type LabelPlacement = 'below' | 'above' | 'above-angled' | 'below-angled';

export interface GraphViewport {
  width: number;
  height: number;
}

export interface GraphNode {
  id: string;
  name: string;
  group: GraphNodeGroup;
  color: string;
  val: number;
  degree: number;
  internalId?: string;
  note?: Note;
  curatedNode?: CuratedNode;
  subtitle?: string;
  ringColor?: string;
  coveragePercent?: number;
  labelPlacement?: LabelPlacement;
  isEgoRoot?: boolean;
  fx?: number;
  fy?: number;
  x?: number;
  y?: number;
}

export interface GraphLink {
  source: string;
  target: string;
  label?: string;
  type?: string;
  isPlanPath?: boolean;
  weight?: number;
}

export interface GraphBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface GraphCanvasGuide {
  kind: 'label' | 'vline' | 'hline';
  text?: string;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  align?: CanvasTextAlign;
}

export interface BuiltGraph {
  nodes: GraphNode[];
  links: GraphLink[];
  neighbors: Map<string, Set<string>>;
  isDeterministic: boolean;
  bounds?: GraphBounds;
  guides: GraphCanvasGuide[];
}

export function extractBookName(verseStr: string): string {
  if (!verseStr || typeof verseStr !== 'string') return '';
  const match = verseStr.match(/^(\d\s+)?[a-zA-Z\s]+/);
  return match ? match[0].trim() : verseStr.trim();
}

export function isPlanReflectionNote(note: Note): boolean {
  return (
    Boolean(note.planId) ||
    note.seriesTitle === PLAN_SERIES_TITLE ||
    (note.tags || []).some((t) => typeof t === 'string' && t.toLowerCase() === PLAN_TAG)
  );
}

export function canonBookColor(percent: number): string {
  if (percent >= 100) return GRAPH_COLORS.bookFull;
  if (percent >= 50) return GRAPH_COLORS.bookMid;
  if (percent > 0) return GRAPH_COLORS.bookLow;
  return GRAPH_COLORS.bookUnread;
}

export function parseReignStartYearBC(dates?: string): number | null {
  if (!dates) return null;
  const m = dates.match(/(\d{3,4})/);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------
// PART A: Redemptive-History Timeline compressed scale, spans, & events
// ---------------------------------------------------------------------------

/** Signed year spans (negative = BC, positive = AD) for the 13 eras in timeline-eras.json */
export const TIMELINE_ERA_SPANS: Record<string, { startYear: number; endYear: number }> = {
  creation: { startYear: -4000, endYear: -2100 },
  patriarchs: { startYear: -2100, endYear: -1800 },
  exodus: { startYear: -1446, endYear: -1406 },
  conquest: { startYear: -1406, endYear: -1375 },
  judges: { startYear: -1375, endYear: -1050 },
  united: { startYear: -1050, endYear: -930 },
  divided: { startYear: -930, endYear: -722 },
  'judah-alone': { startYear: -722, endYear: -586 },
  exile: { startYear: -586, endYear: -539 },
  return: { startYear: -539, endYear: -432 },
  intertestamental: { startYear: -432, endYear: -5 },
  gospels: { startYear: -5, endYear: 30 },
  acts: { startYear: 30, endYear: 100 },
};

export interface TimelineEventTick {
  id: string;
  year: number; // negative = BC, positive = AD
  label: string;
  shortLabel: string;
  dateLabel: string;
}

export const KEY_TIMELINE_EVENTS: readonly TimelineEventTick[] = [
  { id: 'ev-exodus', year: -1446, label: 'Exodus', shortLabel: 'Exodus', dateLabel: 'c. 1446 BC' },
  { id: 'ev-division', year: -930, label: 'Kingdom Division', shortLabel: 'Division', dateLabel: '930 BC' },
  { id: 'ev-israel-falls', year: -722, label: 'Fall of Israel', shortLabel: 'Israel Falls', dateLabel: '722 BC' },
  { id: 'ev-judah-falls', year: -586, label: 'Fall of Judah', shortLabel: 'Judah Falls', dateLabel: '586 BC' },
  { id: 'ev-return', year: -539, label: 'Return Decree', shortLabel: 'Return', dateLabel: '539 BC' },
  { id: 'ev-jesus', year: -5, label: 'Birth of Jesus', shortLabel: 'Birth of Jesus', dateLabel: 'c. 5 BC' },
  { id: 'ev-ad70', year: 70, label: 'Jerusalem Falls', shortLabel: 'AD 70', dateLabel: 'AD 70' },
];

export const TIMELINE_GRID_TICKS: readonly { year: number; label: string }[] = [
  { year: -2000, label: '2000 BC' },
  { year: -1000, label: '1000 BC' },
  { year: -500, label: '500 BC' },
  { year: 1, label: 'AD 1' },
  { year: 100, label: 'AD 100' },
];

// Piecewise compressed scale knots [signedYear, percent 0..100] so Patriarchs (~300y)
// and Exile (47y) and Gospels (35y) are all clearly visible and strictly chronological.
const TIMELINE_SCALE_KNOTS: readonly [number, number][] = [
  [-4000, 2],
  [-2100, 12],
  [-1800, 20],
  [-1446, 28],
  [-1375, 34],
  [-1050, 42],
  [-930, 49],
  [-722, 57],
  [-586, 64],
  [-539, 71],
  [-432, 78],
  [-5, 86],
  [30, 93],
  [100, 98],
];

export function timelineYearToPercent(year: number): number {
  if (year <= TIMELINE_SCALE_KNOTS[0][0]) return TIMELINE_SCALE_KNOTS[0][1];
  const last = TIMELINE_SCALE_KNOTS[TIMELINE_SCALE_KNOTS.length - 1];
  if (year >= last[0]) return last[1];

  for (let i = 0; i < TIMELINE_SCALE_KNOTS.length - 1; i++) {
    const [y0, p0] = TIMELINE_SCALE_KNOTS[i];
    const [y1, p1] = TIMELINE_SCALE_KNOTS[i + 1];
    if (year >= y0 && year <= y1) {
      const ratio = (year - y0) / (y1 - y0);
      return p0 + ratio * (p1 - p0);
    }
  }
  return 50;
}

/**
 * Determines which redemptive-history era corresponds to the user's current
 * scheduled Reading Plan day (prefers the OT historical reading so "You are here"
 * tracks the narrative spine through the year).
 */
export function getCurrentPlanEraId(
  plan: ReadingPlan,
  startDate: string,
  todayIso: string = formatLocalIsoDate(),
): { eraId: string; day: number } {
  const { day } = getDayForDate(plan, todayIso, startDate);
  const entry = plan.days[day - 1];
  if (!entry || entry.readings.length === 0) {
    return { eraId: 'creation', day };
  }

  for (const r of entry.readings) {
    switch (r.osis) {
      case 'GEN':
        return { eraId: r.chapterStart <= 11 ? 'creation' : 'patriarchs', day };
      case 'EXO':
      case 'LEV':
      case 'NUM':
      case 'DEU':
        return { eraId: 'exodus', day };
      case 'JOS':
        return { eraId: 'conquest', day };
      case 'JDG':
      case 'RUT':
        return { eraId: 'judges', day };
      case '1SA':
      case '2SA':
      case '1CH':
        return { eraId: 'united', day };
      case '1KI':
        return { eraId: r.chapterStart <= 11 ? 'united' : 'divided', day };
      case '2KI':
        return { eraId: r.chapterStart <= 17 ? 'divided' : 'judah-alone', day };
      case '2CH':
        return { eraId: r.chapterStart <= 9 ? 'united' : r.chapterStart <= 28 ? 'divided' : 'judah-alone', day };
      case 'EZR':
      case 'NEH':
      case 'EST':
      case 'HAG':
      case 'ZEC':
      case 'MAL':
        return { eraId: 'return', day };
      case 'EZE':
      case 'EZK':
      case 'DAN':
        return { eraId: 'exile', day };
      case 'ISA':
      case 'JER':
      case 'LAM':
      case 'ZEP':
      case 'HAB':
      case 'NAM':
      case 'OBA':
        return { eraId: 'judah-alone', day };
      case 'HOS':
      case 'AMO':
      case 'JON':
      case 'MIC':
        return { eraId: 'divided', day };
      case 'MAT':
      case 'MRK':
      case 'LUK':
      case 'JHN':
        return { eraId: 'gospels', day };
      default:
        break;
    }
  }

  return { eraId: 'acts', day };
}

// ---------------------------------------------------------------------------
// Shared Graph Builders (Ego Explore + Canon + Curated Datasets)
// ---------------------------------------------------------------------------

function computePinnedBounds(
  nodes: GraphNode[],
  padLeft = 70,
  padRight = 70,
  padTop = 45,
  padBottom = 55,
): GraphBounds | undefined {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    const x = n.fx ?? n.x;
    const y = n.fy ?? n.y;
    if (x == null || y == null) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX)) return undefined;
  return {
    minX: minX - padLeft,
    maxX: maxX + padRight,
    minY: minY - padTop,
    maxY: maxY + padBottom,
  };
}

function finalizeDegreesAndNeighbors(
  nodes: GraphNode[],
  links: GraphLink[],
  isDeterministic: boolean,
  guides: GraphCanvasGuide[] = [],
  bounds?: GraphBounds,
): BuiltGraph {
  const degreeMap = new Map<string, number>();
  const neighbors = new Map<string, Set<string>>();

  for (const n of nodes) {
    degreeMap.set(n.id, 0);
    neighbors.set(n.id, new Set());
  }

  for (const l of links) {
    const s = typeof l.source === 'string' ? l.source : (l.source as unknown as GraphNode).id;
    const t = typeof l.target === 'string' ? l.target : (l.target as unknown as GraphNode).id;
    degreeMap.set(s, (degreeMap.get(s) || 0) + 1);
    degreeMap.set(t, (degreeMap.get(t) || 0) + 1);
    neighbors.get(s)?.add(t);
    neighbors.get(t)?.add(s);
  }

  for (const n of nodes) {
    const deg = degreeMap.get(n.id) || 0;
    n.degree = deg;
    if (n.val < 10 && n.group !== 'curated' && !n.isEgoRoot) {
      const base = n.group === 'note' || n.group === 'plan-note' ? 4 : 3;
      n.val = Math.min(11, base + Math.sqrt(deg) * 1.2);
    }
  }

  return { nodes, links, neighbors, isDeterministic, bounds, guides };
}

/**
 * Builds the full bipartite index of notes <-> books / series / preachers / tags
 * so Explore mode can extract a clean, bounded k-hop ego graph around ANY focal node.
 */
export function buildFullNotesIndex(notes: Note[], planOverlay: boolean): BuiltGraph {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const nodeIds = new Set<string>();

  const addNode = (node: Omit<GraphNode, 'degree'>) => {
    if (!nodeIds.has(node.id)) {
      nodes.push({ ...node, degree: 0 });
      nodeIds.add(node.id);
    }
  };

  for (const note of notes) {
    const isPlan = isPlanReflectionNote(note);
    const noteNodeId = `note_${note.docId}`;
    const noteGroup: GraphNodeGroup = planOverlay && isPlan ? 'plan-note' : 'note';

    addNode({
      id: noteNodeId,
      name: note.title,
      group: noteGroup,
      color: noteGroup === 'plan-note' ? GRAPH_COLORS.planNote : GRAPH_COLORS.note,
      internalId: note.docId,
      note,
      subtitle: note.sermonDate.toLocaleDateString(),
      val: 4.5,
    });

    if (note.preacher) {
      const pid = `preacher_${note.preacher}`;
      addNode({ id: pid, name: note.preacher, group: 'preacher', color: GRAPH_COLORS.preacher, val: 4 });
      links.push({ source: noteNodeId, target: pid });
    }

    if (note.seriesTitle) {
      const sid = `series_${note.seriesTitle}`;
      addNode({ id: sid, name: note.seriesTitle, group: 'series', color: GRAPH_COLORS.series, val: 4.5 });
      links.push({ source: noteNodeId, target: sid });
    }

    const uniqueTags = Array.from(
      new Set((note.tags || []).map((t) => (typeof t === 'string' ? t.toLowerCase() : ''))),
    ).filter(Boolean);
    for (const tag of uniqueTags) {
      const tid = `tag_${tag}`;
      addNode({ id: tid, name: `#${tag}`, group: 'tag', color: GRAPH_COLORS.tag, val: 3.5 });
      links.push({ source: noteNodeId, target: tid });
    }

    const uniqueBooks = Array.from(
      new Set((note.verses || []).map(extractBookName)),
    ).filter(Boolean);
    for (const book of uniqueBooks) {
      const canonical = BIBLE_BOOK_META.find((b) => b.name.toLowerCase() === book.toLowerCase());
      const bookName = canonical ? canonical.name : book;
      const vid = `verse_${bookName}`;
      addNode({ id: vid, name: bookName, group: 'verse', color: GRAPH_COLORS.bookMid, val: 4.5 });
      links.push({ source: noteNodeId, target: vid });
    }
  }

  return finalizeDegreesAndNeighbors(nodes, links, false);
}

/**
 * PART B Mode 4 — Explore (Ego Graph):
 * Extracts ONLY `rootId` + nodes within `hopDepth` hops (default 1) via BFS.
 * Places the root pinned at (0, 0) and arranges each hop ring cleanly in a
 * deterministic concentric layout so nodes NEVER drift to corners and every
 * neighbor label is legible at fit zoom.
 */
export function buildEgoGraph(
  notes: Note[],
  rootId: string | null,
  hopDepth: number,
  planOverlay: boolean,
): { graph: BuiltGraph; resolvedRootId: string | null; totalAvailableNeighbors: number } {
  const full = buildFullNotesIndex(notes, planOverlay);
  if (full.nodes.length === 0) {
    return {
      graph: { nodes: [], links: [], neighbors: new Map(), isDeterministic: true, guides: [] },
      resolvedRootId: null,
      totalAvailableNeighbors: 0,
    };
  }

  // Resolve focal root: explicit rootId if present, else highest-degree hub (book/series) or first note
  let resolvedRoot = rootId && full.nodes.some((n) => n.id === rootId) ? rootId : null;
  if (!resolvedRoot) {
    const preferred = [...full.nodes].sort((a, b) => {
      const aHub = a.group === 'verse' || a.group === 'series' ? 1 : 0;
      const bHub = b.group === 'verse' || b.group === 'series' ? 1 : 0;
      if (aHub !== bHub) return bHub - aHub;
      return b.degree - a.degree;
    });
    resolvedRoot = preferred[0]?.id || null;
  }

  if (!resolvedRoot) {
    return {
      graph: { nodes: [], links: [], neighbors: new Map(), isDeterministic: true, guides: [] },
      resolvedRootId: null,
      totalAvailableNeighbors: 0,
    };
  }

  // BFS up to hopDepth (cap per-hop fanout only at >60 for extreme hubs? Keep all 1-hop neighbors visible cleanly!)
  const distById = new Map<string, number>([[resolvedRoot, 0]]);
  const queue: string[] = [resolvedRoot];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = distById.get(cur)!;
    if (d >= hopDepth) continue;
    for (const next of full.neighbors.get(cur) || []) {
      if (!distById.has(next)) {
        distById.set(next, d + 1);
        queue.push(next);
      }
    }
  }

  // Group kept nodes by hop ring for deterministic concentric radial placement (zero edge drift!)
  const rings = new Map<number, GraphNode[]>();
  const keptSet = new Set(distById.keys());

  for (const orig of full.nodes) {
    const d = distById.get(orig.id);
    if (d === undefined) continue;
    const list = rings.get(d) || [];
    list.push({ ...orig });
    rings.set(d, list);
  }

  const placedNodes: GraphNode[] = [];
  for (let d = 0; d <= hopDepth; d++) {
    const ringNodes = rings.get(d) || [];
    // Sort by group then name for calm visual clustering around the ring
    ringNodes.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

    if (d === 0 && ringNodes[0]) {
      const root = ringNodes[0];
      root.isEgoRoot = true;
      root.val = 10;
      root.ringColor = '#2563eb';
      root.fx = 0;
      root.fy = 0;
      root.x = 0;
      root.y = 0;
      placedNodes.push(root);
    } else if (ringNodes.length > 0) {
      // Scale ring radius so labels never overlap even with 25–50 neighbors
      const minArcPerNode = d === 1 ? 66 : 52;
      const circumference = Math.max(2 * Math.PI * (d * 145), ringNodes.length * minArcPerNode);
      const radius = circumference / (2 * Math.PI);

      ringNodes.forEach((node, idx) => {
        const angle = (idx / ringNodes.length) * Math.PI * 2 - Math.PI / 2;
        // Slight radial stagger only when a single ring has > 18 items so labels stay crisp
        const rOffset = ringNodes.length > 18 ? (idx % 2 === 0 ? 0 : 34) : 0;
        const r = radius + rOffset;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        node.fx = x;
        node.fy = y;
        node.x = x;
        node.y = y;
        placedNodes.push(node);
      });
    }
  }

  const keptLinks: GraphLink[] = full.links.filter((l) => {
    const s = typeof l.source === 'string' ? l.source : (l.source as unknown as GraphNode).id;
    const t = typeof l.target === 'string' ? l.target : (l.target as unknown as GraphNode).id;
    return keptSet.has(s) && keptSet.has(t);
  });

  // Check if expanding another hop would reveal additional nodes
  let nextHopCount = 0;
  for (const id of keptSet) {
    for (const nb of full.neighbors.get(id) || []) {
      if (!keptSet.has(nb)) nextHopCount++;
    }
  }

  const bounds = computePinnedBounds(placedNodes, 95, 95, 65, 75);
  return {
    graph: finalizeDegreesAndNeighbors(placedNodes, keptLinks, true, [], bounds),
    resolvedRootId: resolvedRoot,
    totalAvailableNeighbors: nextHopCount,
  };
}

/**
 * Legacy helper retained for unit compatibility (computes 66-book Canon coverage nodes).
 */
export function buildCanonLayoutGraph(
  notes: Note[],
  plan: ReadingPlan,
  completedDays: number[],
  planOverlay: boolean,
  viewport: GraphViewport = { width: 1200, height: 700 },
): BuiltGraph {
  const coverage = computeCanonCoverage(notes, plan, completedDays);
  const coverageByName = new Map(coverage.books.map((b) => [b.book.toLowerCase(), b]));
  const noteCountByBook = new Map<string, number>();

  for (const note of notes) {
    const books = new Set((note.verses || []).map(extractBookName).filter(Boolean));
    for (const b of books) {
      const key = b.toLowerCase();
      noteCountByBook.set(key, (noteCountByBook.get(key) || 0) + 1);
    }
  }

  const nodes: GraphNode[] = [];
  const otBooks = BIBLE_BOOK_META.filter((b) => b.testament === 'OT');
  const ntBooks = BIBLE_BOOK_META.filter((b) => b.testament === 'NT');
  const isMobile = viewport.width < 640;
  const otCols = isMobile ? 6 : 13;
  const ntCols = isMobile ? 6 : 14;
  const otRows = Math.ceil(otBooks.length / otCols);
  const ntRows = Math.ceil(ntBooks.length / ntCols);
  const usableWidth = Math.max(300, viewport.width - (isMobile ? 64 : 140));
  const colGap = Math.max(54, Math.min(118, usableWidth / Math.max(otCols, ntCols)));
  const rowGap = isMobile ? 58 : 82;
  const sectionGap = isMobile ? 64 : 76;
  const totalHeight = (otRows - 1) * rowGap + sectionGap + (ntRows - 1) * rowGap;
  const otTopY = -totalHeight / 2;
  const ntTopY = otTopY + (otRows - 1) * rowGap + sectionGap;

  const pushBook = (book: (typeof BIBLE_BOOK_META)[number], x: number, y: number) => {
    const cov = coverageByName.get(book.name.toLowerCase());
    const pct = cov?.percent ?? 0;
    const count = noteCountByBook.get(book.name.toLowerCase()) || 0;
    nodes.push({
      id: `verse_${book.name}`,
      name: book.shortName,
      subtitle: `${book.name} · ${count} ${count === 1 ? 'note' : 'notes'} · ${pct}% covered`,
      group: 'verse',
      color: canonBookColor(pct),
      coveragePercent: pct,
      val: 4 + Math.min(6, Math.sqrt(count) * 1.4),
      degree: count,
      ringColor: planOverlay && pct > 0 ? GRAPH_COLORS.planNote : undefined,
      fx: x,
      fy: y,
      x,
      y,
    });
  };

  otBooks.forEach((book, idx) => {
    const col = idx % otCols;
    const row = Math.floor(idx / otCols);
    const inRow = row === otRows - 1 ? otBooks.length - row * otCols : otCols;
    pushBook(book, (col - (inRow - 1) / 2) * colGap, otTopY + row * rowGap);
  });

  ntBooks.forEach((book, idx) => {
    const col = idx % ntCols;
    const row = Math.floor(idx / ntCols);
    const inRow = row === ntRows - 1 ? ntBooks.length - row * ntCols : ntCols;
    pushBook(book, (col - (inRow - 1) / 2) * colGap, ntTopY + row * rowGap);
  });

  const bounds = computePinnedBounds(nodes, 48, 48, 56, 44);
  return finalizeDegreesAndNeighbors(nodes, [], true, [], bounds);
}

// ---------------------------------------------------------------------------
// Curated Dataset Layouts (Kings two-lane + Genealogy hierarchy)
// ---------------------------------------------------------------------------

const VERDICT_COLORS: Record<string, string> = {
  good: GRAPH_COLORS.verdictGood,
  mixed: GRAPH_COLORS.verdictMixed,
  evil: GRAPH_COLORS.verdictEvil,
};

function layoutKingsTwoLane(
  dataset: CuratedDataset,
  viewport: GraphViewport,
): { nodes: GraphNode[]; guides: GraphCanvasGuide[]; bounds: GraphBounds | undefined } {
  const MIN_YEAR_BC = 586;
  const MAX_YEAR_BC = 1050;
  const YEAR_SPAN = MAX_YEAR_BC - MIN_YEAR_BC;

  const worldWidth = Math.max(1560, viewport.width * 0.96);
  const leftX = -worldWidth / 2;
  const yearToX = (yearBC: number) => leftX + ((MAX_YEAR_BC - yearBC) / YEAR_SPAN) * worldWidth;

  const laneY = {
    israel: -110,
    united: 0,
    judah: 110,
  };

  const lanes: Record<'united' | 'israel' | 'judah', CuratedNode[]> = {
    united: [],
    israel: [],
    judah: [],
  };
  for (const cn of dataset.nodes) {
    const k = cn.kingdom || 'united';
    lanes[k].push(cn);
  }
  for (const key of ['united', 'israel', 'judah'] as const) {
    lanes[key].sort((a, b) => {
      const ya = parseReignStartYearBC(a.dates) ?? 900;
      const yb = parseReignStartYearBC(b.dates) ?? 900;
      if (ya !== yb) return yb - ya;
      return (a.level ?? 0) - (b.level ?? 0);
    });
  }

  const minGap = Math.max(46, worldWidth / 33);
  const positioned = new Map<string, { x: number; y: number; labelPlacement: LabelPlacement }>();

  let prevUnitedX = -Infinity;
  for (const cn of lanes.united) {
    const rawX = yearToX(parseReignStartYearBC(cn.dates) ?? 1000);
    if (cn.id === 'ish-bosheth') {
      const davidX = yearToX(1010);
      positioned.set(cn.id, { x: davidX, y: -52, labelPlacement: 'above' });
    } else {
      const x = Math.max(rawX, prevUnitedX + minGap * 1.4);
      prevUnitedX = x;
      positioned.set(cn.id, { x, y: laneY.united, labelPlacement: 'below' });
    }
  }

  const solomonX = positioned.get('solomon-k')?.x ?? yearToX(970);
  const splitStartX = Math.max(yearToX(930), solomonX + minGap * 1.3);

  for (const laneKey of ['israel', 'judah'] as const) {
    let prevX = splitStartX - minGap;
    const y = laneY[laneKey];
    const placement: LabelPlacement = laneKey === 'israel' ? 'above-angled' : 'below-angled';
    for (const cn of lanes[laneKey]) {
      const rawX = yearToX(parseReignStartYearBC(cn.dates) ?? 800);
      const x = Math.max(rawX, prevX + minGap);
      prevX = x;
      positioned.set(cn.id, { x, y, labelPlacement: placement });
    }
  }

  const nodes: GraphNode[] = dataset.nodes.map((cn) => {
    const pos = positioned.get(cn.id) || { x: 0, y: 0, labelPlacement: 'below' as LabelPlacement };
    const color = (cn.verdict && VERDICT_COLORS[cn.verdict]) || GRAPH_COLORS.series;
    return {
      id: cn.id,
      name: cn.name,
      subtitle: cn.dates || cn.era,
      group: 'curated',
      color,
      curatedNode: cn,
      val: cn.id === 'david-k' || cn.id === 'solomon-k' ? 6.5 : 5,
      degree: 0,
      labelPlacement: pos.labelPlacement,
      fx: pos.x,
      fy: pos.y,
      x: pos.x,
      y: pos.y,
    };
  });

  const minNodeX = Math.min(...nodes.map((n) => n.fx ?? 0));
  const maxNodeX = Math.max(...nodes.map((n) => n.fx ?? 0));
  const guides: GraphCanvasGuide[] = [
    { kind: 'hline', x: splitStartX - 24, y: laneY.israel, x2: maxNodeX + 40, y2: laneY.israel },
    { kind: 'hline', x: minNodeX - 24, y: laneY.united, x2: solomonX + 20, y2: laneY.united },
    { kind: 'hline', x: splitStartX - 24, y: laneY.judah, x2: maxNodeX + 40, y2: laneY.judah },
    { kind: 'label', text: 'ISRAEL (NORTH · 930–722 BC)', x: splitStartX, y: laneY.israel - 108, align: 'left' },
    { kind: 'label', text: 'UNITED KINGDOM', x: minNodeX, y: -92, align: 'left' },
    { kind: 'label', text: 'JUDAH (SOUTH · DAVIDIC LINE · 930–586 BC)', x: splitStartX, y: laneY.judah + 115, align: 'left' },
  ];

  for (const yr of [1000, 900, 800, 700, 600]) {
    const gx = yearToX(yr);
    if (gx >= minNodeX - 30 && gx <= maxNodeX + 30) {
      guides.push({ kind: 'vline', x: gx, y: laneY.israel - 18, x2: gx, y2: laneY.judah + 18 });
      guides.push({ kind: 'label', text: `${yr} BC`, x: gx, y: 0, align: 'center' });
    }
  }

  const bounds = computePinnedBounds(nodes, 65, 115, 130, 145);
  return { nodes, guides, bounds };
}

export function buildCuratedDatasetGraph(
  dataset: CuratedDataset,
  freeForce = false,
  viewport: GraphViewport = { width: 1200, height: 700 },
): BuiltGraph {
  const links: GraphLink[] = dataset.edges.map((e) => ({
    source: e.source,
    target: e.target,
    label: e.label,
    type: e.type,
  }));

  if (!freeForce && dataset.layout === 'two-lane-timeline') {
    const { nodes, guides, bounds } = layoutKingsTwoLane(dataset, viewport);
    return finalizeDegreesAndNeighbors(nodes, links, true, guides, bounds);
  }

  const byLevel = new Map<number, CuratedNode[]>();
  dataset.nodes.forEach((n, idx) => {
    const lvl = n.level ?? idx;
    const list = byLevel.get(lvl) || [];
    list.push(n);
    byLevel.set(lvl, list);
  });

  const isMobile = viewport.width < 640;
  const maxLvl = Math.max(1, ...Array.from(byLevel.keys()));

  const nodes: GraphNode[] = dataset.nodes.map((cn, idx) => {
    const baseType = dataset.nodeTypes[cn.type];
    let color = baseType?.color || GRAPH_COLORS.era;
    let ringColor: string | undefined;
    let val = 5.5;
    let labelPlacement: LabelPlacement = 'below';

    if (cn.verdict && VERDICT_COLORS[cn.verdict]) {
      color = VERDICT_COLORS[cn.verdict];
    }
    if (cn.highlight === 'named-woman') {
      color = GRAPH_COLORS.namedWoman;
      ringColor = '#fbcfe8';
      val = 6.5;
    } else if (cn.highlight === 'messiah') {
      color = GRAPH_COLORS.messiah;
      ringColor = '#fef08a';
      val = 9;
    }

    let fx: number | undefined;
    let fy: number | undefined;

    if (!freeForce) {
      if (dataset.layout === 'hierarchy') {
        const lvl = cn.level ?? 0;
        const siblings = byLevel.get(lvl) || [cn];
        const idxInRow = siblings.indexOf(cn);
        const xSpacing = isMobile ? 115 : 140;
        const ySpacing = 54;
        fx = (idxInRow - (siblings.length - 1) / 2) * xSpacing;
        fy = (lvl - maxLvl / 2) * ySpacing;
      } else if (dataset.layout === 'timeline') {
        const lvl = cn.level ?? idx;
        const spanX = Math.max(1250, viewport.width * 0.88);
        const step = spanX / Math.max(1, dataset.nodes.length - 1);
        fx = -spanX / 2 + lvl * step;
        fy = lvl % 2 === 0 ? -52 : 52;
        labelPlacement = lvl % 2 === 0 ? 'above' : 'below';
      }
    }

    return {
      id: cn.id,
      name: cn.name,
      subtitle: cn.dates || cn.era,
      group: 'curated',
      color,
      ringColor,
      curatedNode: cn,
      val,
      degree: 0,
      labelPlacement,
      ...(fx !== undefined ? { fx, x: fx } : {}),
      ...(fy !== undefined ? { fy, y: fy } : {}),
    };
  });

  const isDeterministic = !freeForce && dataset.layout !== 'force';
  const bounds = isDeterministic
    ? computePinnedBounds(nodes, 85, 85, 55, 65)
    : undefined;

  return finalizeDegreesAndNeighbors(nodes, links, isDeterministic, [], bounds);
}
