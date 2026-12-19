import type { Note } from '../../lib/types';
import { BIBLE_BOOK_META, getBookMeta } from '../../lib/bibleBooks';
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

export type LabelPlacement = 'below' | 'above' | 'right' | 'above-angled' | 'below-angled';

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
  const raw = match ? match[0].trim() : verseStr.trim();
  // Normalize aliases like "Psalm" -> "Psalms", "Song of Songs" -> "Song of Solomon"
  return getBookMeta(raw)?.name ?? raw;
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

/**
 * Parses start and end BC years from reign strings such as:
 *  - "c. 1050-1010 BC" -> { startBC: 1050, endBC: 1010, duration: 40 }
 *  - "885 BC (7 days)" -> { startBC: 885, endBC: 885, duration: 0 }
 *  - "841 BC"          -> { startBC: 841, endBC: 841, duration: 0 }
 */
export function parseReignSpanBC(
  dates?: string,
): { startBC: number; endBC: number; duration: number } | null {
  if (!dates) return null;
  const rangeMatch = dates.match(/(\d{3,4})\s*[-–]\s*(\d{3,4})/);
  if (rangeMatch) {
    const startBC = Number(rangeMatch[1]);
    const endBC = Number(rangeMatch[2]);
    return { startBC, endBC, duration: Math.max(0, startBC - endBC) };
  }
  const singleMatch = dates.match(/(\d{3,4})/);
  if (singleMatch) {
    const yr = Number(singleMatch[1]);
    return { startBC: yr, endBC: yr, duration: 0 };
  }
  return null;
}

// ---------------------------------------------------------------------------
// PART A: Redemptive-History Timeline compressed scale, spans, & events
// ---------------------------------------------------------------------------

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
  year: number;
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

// Piecewise compressed scale [signedYear, percent 3..95] so "AD 100" has clean right-edge breathing room
const TIMELINE_SCALE_KNOTS: readonly [number, number][] = [
  [-4000, 3],
  [-2100, 12],
  [-1800, 20],
  [-1446, 28],
  [-1375, 34],
  [-1050, 42],
  [-930, 49],
  [-722, 56],
  [-586, 63],
  [-539, 70],
  [-432, 76],
  [-5, 84],
  [30, 90],
  [100, 95],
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
    for (const bookName of uniqueBooks) {
      const vid = `verse_${bookName}`;
      addNode({ id: vid, name: bookName, group: 'verse', color: GRAPH_COLORS.bookMid, val: 4.5 });
      links.push({ source: noteNodeId, target: vid });
    }
  }

  return finalizeDegreesAndNeighbors(nodes, links, false);
}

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
      const minArcPerNode = d === 1 ? 108 : 88;
      const circumference = Math.max(2 * Math.PI * (d * 165), ringNodes.length * minArcPerNode);
      const radius = circumference / (2 * Math.PI);

      ringNodes.forEach((node, idx) => {
        const angle = (idx / ringNodes.length) * Math.PI * 2 - Math.PI / 2;
        const rOffset = ringNodes.length > 8 ? (idx % 2 === 0 ? 0 : 42) : 0;
        const r = radius + rOffset;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        node.fx = x;
        node.fy = y;
        node.x = x;
        node.y = y;
        node.labelPlacement = Math.sin(angle) < -0.35 ? 'above' : 'below';
        placedNodes.push(node);
      });
    }
  }

  const keptLinks: GraphLink[] = full.links.filter((l) => {
    const s = typeof l.source === 'string' ? l.source : (l.source as unknown as GraphNode).id;
    const t = typeof l.target === 'string' ? l.target : (l.target as unknown as GraphNode).id;
    return keptSet.has(s) && keptSet.has(t);
  });

  let nextHopCount = 0;
  for (const id of keptSet) {
    for (const nb of full.neighbors.get(id) || []) {
      if (!keptSet.has(nb)) nextHopCount++;
    }
  }

  const bounds = computePinnedBounds(placedNodes, 140, 140, 85, 100);
  return {
    graph: finalizeDegreesAndNeighbors(placedNodes, keptLinks, true, [], bounds),
    resolvedRootId: resolvedRoot,
    totalAvailableNeighbors: nextHopCount,
  };
}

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
// Curated Dataset Layouts: Genealogy 3×14 Desktop Columns + Legacy Kings Fallback
// ---------------------------------------------------------------------------

const VERDICT_COLORS: Record<string, string> = {
  good: GRAPH_COLORS.verdictGood,
  mixed: GRAPH_COLORS.verdictMixed,
  evil: GRAPH_COLORS.verdictEvil,
};

/**
 * Genealogy of Jesus layout:
 * - Wide desktop (>= 900px): Matthew 1's own three 14-generation columns flowing
 *   left-to-right (I. Abraham -> David, II. Solomon -> Exile, III. Shealtiel -> Jesus in gold),
 *   filling the full desktop canvas with legible 11-12px labels at fit zoom.
 *   Named women + Nathan + Mary sit cleanly offset as distinct side branches.
 * - Narrow/mobile (< 900px): Clean single-column vertical lineage chain.
 */
function layoutGenealogyHierarchy(
  dataset: CuratedDataset,
  viewport: GraphViewport,
): { nodes: GraphNode[]; guides: GraphCanvasGuide[]; bounds: GraphBounds | undefined } {
  const byLevel = new Map<number, CuratedNode[]>();
  dataset.nodes.forEach((n, idx) => {
    const lvl = n.level ?? idx;
    const list = byLevel.get(lvl) || [];
    list.push(n);
    byLevel.set(lvl, list);
  });

  const isWide = viewport.width >= 900;
  const maxLvl = Math.max(1, ...Array.from(byLevel.keys()));
  const guides: GraphCanvasGuide[] = [];

  if (isWide) {
    // 3 columns of 14 generations (levels 0..13, 14..27, 28..40)
    const ROWS_PER_COL = 14;
    const colGap = Math.max(380, Math.min(540, (viewport.width - 220) / 3));
    const rowGap = Math.max(46, Math.min(58, (viewport.height - 150) / ROWS_PER_COL));
    const totalH = (ROWS_PER_COL - 1) * rowGap;
    const topY = -totalH / 2 + 12;

    const colCenters = [-colGap, 0, colGap];
    const colHeaders = [
      'I. ABRAHAM TO DAVID (14 GEN.)',
      'II. DAVID TO THE EXILE (14 GEN.)',
      'III. EXILE TO CHRIST (14 GEN.)',
    ];
    colCenters.forEach((cx, i) => {
      guides.push({ kind: 'label', text: colHeaders[i], x: cx - 30, y: topY - 38, align: 'left' });
    });

    const nodes: GraphNode[] = dataset.nodes.map((cn) => {
      const lvl = cn.level ?? 0;
      const col = Math.min(2, Math.floor(lvl / ROWS_PER_COL));
      const row = lvl - col * ROWS_PER_COL;
      const siblings = byLevel.get(lvl) || [cn];
      const idxInLevel = siblings.indexOf(cn);

      const isSideBranch =
        idxInLevel > 0 || cn.highlight === 'named-woman' || cn.id === 'nathan' || cn.id === 'mary';
      const baseX = colCenters[col] - 45;
      const x = isSideBranch ? baseX + 145 : baseX;
      const y = topY + row * rowGap;

      let color = dataset.nodeTypes[cn.type]?.color || GRAPH_COLORS.note;
      let ringColor: string | undefined;
      let val = 5.5;
      if (cn.highlight === 'named-woman') {
        color = GRAPH_COLORS.namedWoman;
        ringColor = '#fbcfe8';
        val = 6.5;
      } else if (cn.highlight === 'messiah') {
        color = GRAPH_COLORS.messiah;
        ringColor = '#fef08a';
        val = 10;
      } else if (cn.id === 'nathan' || cn.id === 'mary') {
        color = '#8b5cf6';
        ringColor = '#ddd6fe';
        val = 6;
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
        labelPlacement: 'right',
        fx: x,
        fy: y,
        x,
        y,
      };
    });

    const bounds = computePinnedBounds(nodes, 60, 175, 65, 45);
    return { nodes, guides, bounds };
  }

  // Narrow / mobile: clean single-column vertical chain with side branches offset right
  const nodes: GraphNode[] = dataset.nodes.map((cn) => {
    const lvl = cn.level ?? 0;
    const siblings = byLevel.get(lvl) || [cn];
    const idxInLevel = siblings.indexOf(cn);
    const isSideBranch =
      idxInLevel > 0 || cn.highlight === 'named-woman' || cn.id === 'nathan' || cn.id === 'mary';

    const x = isSideBranch ? 105 : -35;
    const y = (lvl - maxLvl / 2) * 52;

    let color = dataset.nodeTypes[cn.type]?.color || GRAPH_COLORS.note;
    let ringColor: string | undefined;
    let val = 5.5;
    if (cn.highlight === 'named-woman') {
      color = GRAPH_COLORS.namedWoman;
      ringColor = '#fbcfe8';
      val = 6.5;
    } else if (cn.highlight === 'messiah') {
      color = GRAPH_COLORS.messiah;
      ringColor = '#fef08a';
      val = 9.5;
    } else if (cn.id === 'nathan' || cn.id === 'mary') {
      color = '#8b5cf6';
      ringColor = '#ddd6fe';
      val = 6;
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
      labelPlacement: 'below',
      fx: x,
      fy: y,
      x,
      y,
    };
  });

  const bounds = computePinnedBounds(nodes, 75, 95, 50, 60);
  return { nodes, guides, bounds };
}

function layoutKingsTwoLaneFallback(
  dataset: CuratedDataset,
  viewport: GraphViewport,
): { nodes: GraphNode[]; guides: GraphCanvasGuide[]; bounds: GraphBounds | undefined } {
  const MIN_YEAR_BC = 586;
  const MAX_YEAR_BC = 1050;
  const YEAR_SPAN = MAX_YEAR_BC - MIN_YEAR_BC;

  const worldWidth = Math.max(1560, viewport.width * 0.96);
  const leftX = -worldWidth / 2;
  const yearToX = (yearBC: number) => leftX + ((MAX_YEAR_BC - yearBC) / YEAR_SPAN) * worldWidth;

  const laneY = { israel: -110, united: 0, judah: 110 };
  const lanes: Record<'united' | 'israel' | 'judah', CuratedNode[]> = {
    united: [],
    israel: [],
    judah: [],
  };
  for (const cn of dataset.nodes) {
    lanes[cn.kingdom || 'united'].push(cn);
  }
  for (const key of ['united', 'israel', 'judah'] as const) {
    lanes[key].sort((a, b) => {
      const ya = parseReignStartYearBC(a.dates) ?? 900;
      const yb = parseReignStartYearBC(b.dates) ?? 900;
      return ya !== yb ? yb - ya : (a.level ?? 0) - (b.level ?? 0);
    });
  }

  const minGap = Math.max(46, worldWidth / 33);
  const positioned = new Map<string, { x: number; y: number; labelPlacement: LabelPlacement }>();

  let prevUnitedX = -Infinity;
  for (const cn of lanes.united) {
    const rawX = yearToX(parseReignStartYearBC(cn.dates) ?? 1000);
    if (cn.id === 'ish-bosheth') {
      positioned.set(cn.id, { x: yearToX(1010), y: -52, labelPlacement: 'above' });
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

  const bounds = computePinnedBounds(nodes, 65, 115, 130, 145);
  return { nodes, guides: [], bounds };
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

  if (!freeForce && dataset.layout === 'hierarchy') {
    const { nodes, guides, bounds } = layoutGenealogyHierarchy(dataset, viewport);
    return finalizeDegreesAndNeighbors(nodes, links, true, guides, bounds);
  }

  if (!freeForce && dataset.layout === 'two-lane-timeline') {
    const { nodes, guides, bounds } = layoutKingsTwoLaneFallback(dataset, viewport);
    return finalizeDegreesAndNeighbors(nodes, links, true, guides, bounds);
  }

  const nodes: GraphNode[] = dataset.nodes.map((cn) => {
    const baseType = dataset.nodeTypes[cn.type];
    let color = baseType?.color || GRAPH_COLORS.era;
    let ringColor: string | undefined;
    let val = 5.5;
    if (cn.verdict && VERDICT_COLORS[cn.verdict]) color = VERDICT_COLORS[cn.verdict];
    if (cn.highlight === 'named-woman') {
      color = GRAPH_COLORS.namedWoman;
      ringColor = '#fbcfe8';
      val = 6.5;
    } else if (cn.highlight === 'messiah') {
      color = GRAPH_COLORS.messiah;
      ringColor = '#fef08a';
      val = 9;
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
    };
  });

  return finalizeDegreesAndNeighbors(nodes, links, false, []);
}
