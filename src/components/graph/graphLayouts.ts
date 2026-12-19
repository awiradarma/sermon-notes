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

export interface BuiltGraph {
  nodes: GraphNode[];
  links: GraphLink[];
  neighbors: Map<string, Set<string>>;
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

function finalizeDegreesAndNeighbors(nodes: GraphNode[], links: GraphLink[]): BuiltGraph {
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
    // Scale node size gently with degree while keeping base hierarchy clear
    if (n.val < 10) {
      const base = n.group === 'note' || n.group === 'plan-note' ? 4 : n.group === 'curated' ? 5 : 2.5;
      n.val = Math.min(12, base + Math.sqrt(deg) * 1.35);
    }
  }

  return { nodes, links, neighbors };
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

  // Sequential Day -> Day path for Plan overlay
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

  return finalizeDegreesAndNeighbors(nodes, links);
}

function canonBookColor(percent: number): string {
  if (percent >= 100) return '#10b981'; // emerald
  if (percent >= 50) return '#3b82f6';  // blue
  if (percent > 0) return '#eab308';    // amber
  return '#94a3b8';                     // slate muted
}

/**
 * Canon Layout: positions all 66 Bible books in canonical order across two
 * sweeping arcs (OT upper arc, NT lower arc), colored by reading-plan + note
 * coverage, with user notes orbiting their primary referenced book.
 */
export function buildCanonLayoutGraph(
  notes: Note[],
  plan: ReadingPlan,
  completedDays: number[],
  planOverlay: boolean,
): BuiltGraph {
  const coverage = computeCanonCoverage(notes, plan, completedDays);
  const coverageByName = new Map(coverage.books.map((b) => [b.book.toLowerCase(), b]));

  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const bookCoords = new Map<string, { x: number; y: number }>();

  const otBooks = BIBLE_BOOK_META.filter((b) => b.testament === 'OT'); // 39
  const ntBooks = BIBLE_BOOK_META.filter((b) => b.testament === 'NT'); // 27

  // Place OT books in 3 clean canonical rows (13 per row) above center
  otBooks.forEach((book, idx) => {
    const col = idx % 13;
    const row = Math.floor(idx / 13);
    const x = (col - 6) * 90;
    const y = -220 + row * 85;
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
    });
  });

  // Place NT books in 2 clean canonical rows below center
  ntBooks.forEach((book, idx) => {
    const col = idx % 14;
    const row = Math.floor(idx / 14);
    const x = (col - 6.5) * 85;
    const y = 95 + row * 90;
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
    });
  });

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

    const angle = (idx * 2.39996) % (Math.PI * 2); // golden angle
    const radius = 26 + Math.floor(idx / 6) * 14;
    const isPlan = isPlanReflectionNote(note);
    const nodeId = `note_${note.docId}`;

    nodes.push({
      id: nodeId,
      name: note.title,
      group: planOverlay && isPlan ? 'plan-note' : 'note',
      color: planOverlay && isPlan ? '#0d9488' : '#f97316',
      internalId: note.docId,
      note,
      val: 3.5,
      degree: 0,
      fx: anchor.x + Math.cos(angle) * radius,
      fy: anchor.y + Math.sin(angle) * radius,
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

  return finalizeDegreesAndNeighbors(nodes, links);
}

const VERDICT_COLORS: Record<string, string> = {
  good: '#10b981',
  mixed: '#f59e0b',
  evil: '#ef4444',
};

/**
 * Builds positioned nodes/edges for any curated dataset (`hierarchy`, `timeline`,
 * `two-lane-timeline`, or `force`).
 */
export function buildCuratedDatasetGraph(
  dataset: CuratedDataset,
  freeForce = false,
): BuiltGraph {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = dataset.edges.map((e) => ({
    source: e.source,
    target: e.target,
    label: e.label,
    type: e.type,
  }));

  // Group nodes by level for deterministic structured layouts
  const byLevel = new Map<number, CuratedNode[]>();
  dataset.nodes.forEach((n, idx) => {
    const lvl = n.level ?? idx;
    const list = byLevel.get(lvl) || [];
    list.push(n);
    byLevel.set(lvl, list);
  });

  // Track lane indices for two-lane-timeline
  const laneOrder = { united: 0, judah: 0, israel: 0 };

  for (const cn of dataset.nodes) {
    const baseType = dataset.nodeTypes[cn.type];
    let color = baseType?.color || '#3b82f6';
    let ringColor: string | undefined;
    let val = 5.5;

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
        const spacing = 125;
        fx = (idxInRow - (siblings.length - 1) / 2) * spacing;
        fy = lvl * 56;
      } else if (dataset.layout === 'timeline') {
        const lvl = cn.level ?? 0;
        fx = (lvl - (dataset.nodes.length - 1) / 2) * 140;
        fy = lvl % 2 === 0 ? -55 : 55;
      } else if (dataset.layout === 'two-lane-timeline') {
        const kingdom = cn.kingdom || 'united';
        if (kingdom === 'united') {
          const i = laneOrder.united++;
          fx = -950 + i * 110;
          fy = cn.id === 'ish-bosheth' ? -55 : 0;
        } else if (kingdom === 'israel') {
          const i = laneOrder.israel++;
          fx = -500 + i * 95;
          fy = i % 2 === 0 ? -135 : -195;
        } else {
          const i = laneOrder.judah++;
          fx = -500 + i * 95;
          fy = i % 2 === 0 ? 135 : 195;
        }
      }
    }

    nodes.push({
      id: cn.id,
      name: cn.name,
      subtitle: cn.dates || cn.era,
      group: 'curated',
      color,
      ringColor,
      curatedNode: cn,
      val,
      degree: 0,
      ...(fx !== undefined ? { fx, x: fx } : {}),
      ...(fy !== undefined ? { fy, y: fy } : {}),
    });
  }

  return finalizeDegreesAndNeighbors(nodes, links);
}
