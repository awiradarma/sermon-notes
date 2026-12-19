import type { Note } from '../../lib/types';
import { BIBLE_BOOK_META } from '../../lib/bibleBooks';
import {
  PLAN_SERIES_TITLE,
  PLAN_TAG,
  computeCanonCoverage,
  type ReadingPlan,
} from '../../lib/readingPlan';
import type { CuratedDataset, CuratedNode } from '../../lib/datasets';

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

/**
 * Extracts the reign start year BC from strings like "c. 1050-1010 BC", "841 BC",
 * "885 BC (7 days)", or "930-913 BC". Returns a positive BC year (higher = earlier).
 */
export function parseReignStartYearBC(dates?: string): number | null {
  if (!dates) return null;
  const m = dates.match(/(\d{3,4})/);
  return m ? Number(m[1]) : null;
}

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
    if (n.val < 10 && n.group !== 'curated') {
      const base = n.group === 'note' || n.group === 'plan-note' ? 4 : 2.5;
      n.val = Math.min(12, base + Math.sqrt(deg) * 1.35);
    }
  }

  return { nodes, links, neighbors, isDeterministic, bounds, guides };
}

export interface NotesGraphOptions {
  notes: Note[];
  showVerses: boolean;
  showTags: boolean;
  showPreachers: boolean;
  showSeries: boolean;
  planOverlay: boolean;
  selectedTags: Set<string>;
  selectedPreachers: Set<string>;
  selectedBooks: Set<string>;
  isolatedNoteId: string | null;
}

export function buildNotesForceGraph(opts: NotesGraphOptions): BuiltGraph {
  const {
    notes,
    showVerses,
    showTags,
    showPreachers,
    showSeries,
    planOverlay,
    selectedTags,
    selectedPreachers,
    selectedBooks,
    isolatedNoteId,
  } = opts;

  let processedNotes = notes;

  if (selectedPreachers.size > 0) {
    processedNotes = processedNotes.filter((n) => n.preacher && selectedPreachers.has(n.preacher));
  }
  if (selectedTags.size > 0) {
    processedNotes = processedNotes.filter((n) =>
      (n.tags || []).some((t) => typeof t === 'string' && selectedTags.has(t.toLowerCase())),
    );
  }
  if (selectedBooks.size > 0) {
    processedNotes = processedNotes.filter((n) =>
      (n.verses || []).some((v) => selectedBooks.has(extractBookName(v))),
    );
  }

  if (isolatedNoteId) {
    const focusNote = notes.find((n) => n.docId === isolatedNoteId);
    if (focusNote) {
      const connectedPreacher = focusNote.preacher;
      const connectedSeries = focusNote.seriesTitle;
      const connectedTags = new Set(
        (focusNote.tags || []).map((t) => (typeof t === 'string' ? t.toLowerCase() : '')),
      );
      const connectedVerses = new Set((focusNote.verses || []).map(extractBookName));

      processedNotes = processedNotes.filter((n) => {
        if (n.docId === isolatedNoteId) return true;
        if (connectedPreacher && n.preacher === connectedPreacher && showPreachers) return true;
        if (connectedSeries && n.seriesTitle === connectedSeries && showSeries) return true;
        if (
          showTags &&
          (n.tags || []).some((t) => typeof t === 'string' && connectedTags.has(t.toLowerCase()))
        )
          return true;
        if (
          (showVerses || planOverlay) &&
          (n.verses || []).some((v) => connectedVerses.has(extractBookName(v)))
        )
          return true;
        return false;
      });
    }
  }

  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const nodeIds = new Set<string>();

  const addNode = (node: Omit<GraphNode, 'degree'>) => {
    if (!nodeIds.has(node.id)) {
      nodes.push({ ...node, degree: 0 });
      nodeIds.add(node.id);
    }
  };

  const planNotes: Array<{ nodeId: string; day: number }> = [];

  for (const note of processedNotes) {
    const isPlan = isPlanReflectionNote(note);
    const noteNodeId = `note_${note.docId}`;
    const isFocused = note.docId === isolatedNoteId;
    const noteGroup: GraphNodeGroup = planOverlay && isPlan ? 'plan-note' : 'note';
    const noteColor = isFocused
      ? '#dc2626'
      : noteGroup === 'plan-note'
        ? '#0d9488'
        : '#f97316';

    addNode({
      id: noteNodeId,
      name: note.title,
      group: noteGroup,
      color: noteColor,
      internalId: note.docId,
      note,
      val: isFocused ? 10 : 4,
    });

    if (planOverlay && isPlan) {
      const dayNum =
        note.planDay ??
        Number(
          (note.tags || []).find((t) => /^day-\d{3}$/i.test(t))?.slice(4) || 0,
        );
      if (dayNum > 0) {
        planNotes.push({ nodeId: noteNodeId, day: dayNum });
      }
    }

    if (showPreachers && note.preacher) {
      const preacherId = `preacher_${note.preacher}`;
      addNode({
        id: preacherId,
        name: note.preacher,
        group: 'preacher',
        color: '#3b82f6',
        val: 2,
      });
      links.push({ source: noteNodeId, target: preacherId });
    }

    if (showSeries && note.seriesTitle) {
      const seriesId = `series_${note.seriesTitle}`;
      addNode({
        id: seriesId,
        name: note.seriesTitle,
        group: 'series',
        color: '#a855f7',
        val: 2,
      });
      links.push({ source: noteNodeId, target: seriesId });
    }

    if (showTags) {
      const uniqueTags = Array.from(
        new Set((note.tags || []).map((t) => (typeof t === 'string' ? t.toLowerCase() : ''))),
      ).filter(Boolean);
      for (const tag of uniqueTags) {
        const tagId = `tag_${tag}`;
        addNode({
          id: tagId,
          name: `#${tag}`,
          group: 'tag',
          color: '#22c55e',
          val: 2,
        });
        links.push({ source: noteNodeId, target: tagId });
      }
    }

    if (showVerses || (planOverlay && isPlan)) {
      const uniqueBooks = Array.from(
        new Set((note.verses || []).map(extractBookName)),
      ).filter(Boolean);
      for (const book of uniqueBooks) {
        const verseId = `verse_${book}`;
        addNode({
          id: verseId,
          name: book,
          group: 'verse',
          color: '#eab308',
          val: 2.5,
        });
        links.push({ source: noteNodeId, target: verseId });
      }
    }
  }

  if (planOverlay && planNotes.length > 1) {
    planNotes.sort((a, b) => a.day - b.day);
    for (let i = 0; i < planNotes.length - 1; i++) {
      links.push({
        source: planNotes[i].nodeId,
        target: planNotes[i + 1].nodeId,
        label: `Day ${planNotes[i].day} → ${planNotes[i + 1].day}`,
        isPlanPath: true,
        weight: 2,
      });
    }
  }

  return finalizeDegreesAndNeighbors(nodes, links, false);
}

function canonBookColor(percent: number): string {
  if (percent >= 100) return '#10b981';
  if (percent >= 50) return '#3b82f6';
  if (percent > 0) return '#eab308';
  return '#94a3b8';
}

/**
 * Canon Layout: positions all 66 Bible books in canonical order, adapting
 * column count and spacing to the actual canvas width so mobile portrait (~390px)
 * never clips and wide desktop (~1680px) fills the full canvas cleanly.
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

  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const bookCoords = new Map<string, { x: number; y: number }>();

  const otBooks = BIBLE_BOOK_META.filter((b) => b.testament === 'OT'); // 39
  const ntBooks = BIBLE_BOOK_META.filter((b) => b.testament === 'NT'); // 27

  const isMobile = viewport.width < 640;
  const otCols = isMobile ? 6 : 13;
  const ntCols = isMobile ? 6 : 14;
  const otRows = Math.ceil(otBooks.length / otCols);
  const ntRows = Math.ceil(ntBooks.length / ntCols);

  const usableWidth = Math.max(300, viewport.width - (isMobile ? 64 : 140));
  const colGap = Math.max(54, Math.min(118, usableWidth / Math.max(otCols, ntCols)));
  const rowGap = isMobile ? 58 : Math.max(72, Math.min(96, (viewport.height - 160) / (otRows + ntRows + 1)));
  const sectionGap = isMobile ? 64 : 76;

  const totalHeight = (otRows - 1) * rowGap + sectionGap + (ntRows - 1) * rowGap;
  const otTopY = -totalHeight / 2;
  const ntTopY = otTopY + (otRows - 1) * rowGap + sectionGap;

  otBooks.forEach((book, idx) => {
    const col = idx % otCols;
    const row = Math.floor(idx / otCols);
    const itemsInThisRow = row === otRows - 1 ? otBooks.length - row * otCols : otCols;
    const x = (col - (itemsInThisRow - 1) / 2) * colGap;
    const y = otTopY + row * rowGap;
    const cov = coverageByName.get(book.name.toLowerCase());
    const pct = cov?.percent ?? 0;

    bookCoords.set(book.name.toLowerCase(), { x, y });
    nodes.push({
      id: `verse_${book.name}`,
      name: book.shortName,
      subtitle: `${book.name} · ${cov?.coveredChapters ?? 0}/${book.chapters} ch (${pct}%)`,
      group: 'verse',
      color: canonBookColor(pct),
      coveragePercent: pct,
      val: 5,
      degree: 0,
      fx: x,
      fy: y,
      x,
      y,
    });
  });

  ntBooks.forEach((book, idx) => {
    const col = idx % ntCols;
    const row = Math.floor(idx / ntCols);
    const itemsInThisRow = row === ntRows - 1 ? ntBooks.length - row * ntCols : ntCols;
    const x = (col - (itemsInThisRow - 1) / 2) * colGap;
    const y = ntTopY + row * rowGap;
    const cov = coverageByName.get(book.name.toLowerCase());
    const pct = cov?.percent ?? 0;

    bookCoords.set(book.name.toLowerCase(), { x, y });
    nodes.push({
      id: `verse_${book.name}`,
      name: book.shortName,
      subtitle: `${book.name} · ${cov?.coveredChapters ?? 0}/${book.chapters} ch (${pct}%)`,
      group: 'verse',
      color: canonBookColor(pct),
      coveragePercent: pct,
      val: 5,
      degree: 0,
      fx: x,
      fy: y,
      x,
      y,
    });
  });

  const guides: GraphCanvasGuide[] = [
    { kind: 'label', text: 'OLD TESTAMENT (39 BOOKS)', x: 0, y: otTopY - 36, align: 'center' },
    { kind: 'label', text: 'NEW TESTAMENT (27 BOOKS)', x: 0, y: ntTopY - 34, align: 'center' },
  ];

  // Orbit notes around their first referenced book
  const orbitCount = new Map<string, number>();
  const planNotes: Array<{ nodeId: string; day: number }> = [];

  for (const note of notes) {
    const books = Array.from(
      new Set((note.verses || []).map(extractBookName).filter(Boolean)),
    );
    const matchedBooks = books.filter((b) => bookCoords.has(b.toLowerCase()));
    if (matchedBooks.length === 0) continue;

    const primaryKey = matchedBooks[0].toLowerCase();
    const anchor = bookCoords.get(primaryKey)!;
    const idx = orbitCount.get(primaryKey) || 0;
    orbitCount.set(primaryKey, idx + 1);

    const angle = (idx * 2.39996) % (Math.PI * 2);
    const radius = 22 + Math.floor(idx / 6) * 12;
    const isPlan = isPlanReflectionNote(note);
    const nodeId = `note_${note.docId}`;
    const nx = anchor.x + Math.cos(angle) * radius;
    const ny = anchor.y + Math.sin(angle) * radius;

    nodes.push({
      id: nodeId,
      name: note.title,
      group: planOverlay && isPlan ? 'plan-note' : 'note',
      color: planOverlay && isPlan ? '#0d9488' : '#f97316',
      internalId: note.docId,
      note,
      val: 3.5,
      degree: 0,
      fx: nx,
      fy: ny,
      x: nx,
      y: ny,
    });

    for (const b of matchedBooks) {
      const canonical = BIBLE_BOOK_META.find((m) => m.name.toLowerCase() === b.toLowerCase());
      if (canonical) {
        links.push({ source: nodeId, target: `verse_${canonical.name}` });
      }
    }

    if (planOverlay && isPlan) {
      const dayNum =
        note.planDay ??
        Number((note.tags || []).find((t) => /^day-\d{3}$/i.test(t))?.slice(4) || 0);
      if (dayNum > 0) planNotes.push({ nodeId, day: dayNum });
    }
  }

  if (planOverlay && planNotes.length > 1) {
    planNotes.sort((a, b) => a.day - b.day);
    for (let i = 0; i < planNotes.length - 1; i++) {
      links.push({
        source: planNotes[i].nodeId,
        target: planNotes[i + 1].nodeId,
        isPlanPath: true,
        weight: 2,
      });
    }
  }

  const bounds = computePinnedBounds(nodes, 48, 48, 56, 44);
  return finalizeDegreesAndNeighbors(nodes, links, true, guides, bounds);
}

const VERDICT_COLORS: Record<string, string> = {
  good: '#10b981',
  mixed: '#f59e0b',
  evil: '#ef4444',
};

/**
 * Date-scaled two-lane layout for Kings of Israel & Judah:
 * - x positioned chronologically by reign start date BC (1050 BC -> 586 BC),
 *   relaxed with a clean per-lane minimum spacing so same-year kings stay
 *   side-by-side in order without overlapping.
 * - y as two clean straight horizontal lanes (Israel top, Judah bottom,
 *   United Kingdom center-left feeding the Solomon 930 BC branch point) — NO zigzag.
 * - Angled labels radiating outward from each lane so all 43 kings are legible
 *   simultaneously on desktop without panning.
 */
function layoutKingsTwoLane(
  dataset: CuratedDataset,
  viewport: GraphViewport,
): { nodes: GraphNode[]; guides: GraphCanvasGuide[]; bounds: GraphBounds | undefined } {
  const MIN_YEAR_BC = 586;
  const MAX_YEAR_BC = 1050;
  const YEAR_SPAN = MAX_YEAR_BC - MIN_YEAR_BC; // 464 years

  const worldWidth = Math.max(1560, viewport.width * 0.96);
  const leftX = -worldWidth / 2;
  const yearToX = (yearBC: number) => leftX + ((MAX_YEAR_BC - yearBC) / YEAR_SPAN) * worldWidth;

  const laneY = {
    israel: -110,
    united: 0,
    judah: 110,
  };

  // Group and sort each lane chronologically (earliest BC year first)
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
      if (ya !== yb) return yb - ya; // higher BC = earlier
      return (a.level ?? 0) - (b.level ?? 0);
    });
  }

  // Enforce clean minimum horizontal separation per lane (preserves chronological order, avoids pile-ups)
  const minGap = Math.max(46, worldWidth / 33);
  const positioned = new Map<string, { x: number; y: number; labelPlacement: LabelPlacement }>();

  // United Kingdom lane (center-left; concurrent Ish-bosheth sits slightly above David at 1010 BC)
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

  // Israel (top straight lane) & Judah (bottom straight lane)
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
    const color = (cn.verdict && VERDICT_COLORS[cn.verdict]) || '#a855f7';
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

  // Century gridlines & lane axis labels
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

  // Extra top/bottom/right padding so angled labels on all 43 kings stay 100% unclipped
  const bounds = computePinnedBounds(nodes, 65, 115, 130, 145);
  return { nodes, guides, bounds };
}

/**
 * Builds positioned nodes/edges for any curated dataset (`hierarchy`, `timeline`,
 * `two-lane-timeline`, or `force`), scaled cleanly to the live canvas viewport.
 */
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
    let color = baseType?.color || '#3b82f6';
    let ringColor: string | undefined;
    let val = 5.5;
    let labelPlacement: LabelPlacement = 'below';

    if (cn.verdict && VERDICT_COLORS[cn.verdict]) {
      color = VERDICT_COLORS[cn.verdict];
    }
    if (cn.highlight === 'named-woman') {
      color = '#ec4899';
      ringColor = '#fbcfe8';
      val = 6.5;
    } else if (cn.highlight === 'messiah') {
      color = '#f59e0b';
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
        // Wide desktop: gentle horizontal flow (left->right in 2-3 columns? No, classic top-down tree scaled smoothly)
        const xSpacing = isMobile ? 115 : 140;
        const ySpacing = 54;
        fx = (idxInRow - (siblings.length - 1) / 2) * xSpacing;
        fy = (lvl - maxLvl / 2) * ySpacing;
      } else if (dataset.layout === 'timeline') {
        const lvl = cn.level ?? idx;
        if (isMobile) {
          // 2-column vertical serpentine fits portrait iPhone cleanly
          const col = lvl % 2;
          fx = col === 0 ? -85 : 85;
          fy = (lvl - (dataset.nodes.length - 1) / 2) * 58;
          labelPlacement = 'below';
        } else {
          // Wide horizontal timeline fills full desktop canvas
          const spanX = Math.max(1250, viewport.width * 0.88);
          const step = spanX / Math.max(1, dataset.nodes.length - 1);
          fx = -spanX / 2 + lvl * step;
          fy = lvl % 2 === 0 ? -52 : 52;
          labelPlacement = lvl % 2 === 0 ? 'above' : 'below';
        }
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
    ? computePinnedBounds(
        nodes,
        dataset.layout === 'timeline' ? 95 : 85,
        dataset.layout === 'timeline' ? 95 : 85,
        dataset.layout === 'timeline' ? 75 : 55,
        dataset.layout === 'timeline' ? 75 : 65,
      )
    : undefined;

  return finalizeDegreesAndNeighbors(nodes, links, isDeterministic, [], bounds);
}
