import genealogyData from './genealogy-jesus.json';
import timelineData from './timeline-eras.json';
import kingsData from './kings-israel-judah.json';
import { getBookMeta, parseVerseChapters } from '../bibleBooks';
import type { Note } from '../types';
import type { PlanDay } from '../readingPlan';

export interface CuratedSource {
  title: string;
  publisher: string;
  url: string;
}

export interface CuratedNodeType {
  color: string;
  label: string;
}

export interface CuratedNode {
  id: string;
  type: string;
  name: string;
  detail: string;
  verses: string[];
  era?: string;
  dates?: string;
  books?: string[];
  kingdom?: 'united' | 'judah' | 'israel';
  verdict?: 'good' | 'mixed' | 'evil';
  level?: number;
  highlight?: string;
  tradition?: boolean;
  x?: number;
  y?: number;
}

export interface CuratedEdge {
  source: string;
  target: string;
  type: string;
  label: string;
}

export type CuratedLayoutType = 'hierarchy' | 'timeline' | 'two-lane-timeline' | 'force';

export interface CuratedDataset {
  id: string;
  title: string;
  version: number;
  description: string;
  sources: CuratedSource[];
  nodeTypes: Record<string, CuratedNodeType>;
  layout: CuratedLayoutType;
  notes?: string;
  nodes: CuratedNode[];
  edges: CuratedEdge[];
}

export interface CrossDatasetLink {
  datasetId: string;
  datasetTitle: string;
  nodeId?: string;
  label: string;
}

export const CURATED_DATASETS: readonly CuratedDataset[] = [
  genealogyData as CuratedDataset,
  timelineData as CuratedDataset,
  kingsData as CuratedDataset,
];

const DATASET_MAP = new Map<string, CuratedDataset>(
  CURATED_DATASETS.map((d) => [d.id, d]),
);

export function getCuratedDataset(id: string): CuratedDataset | undefined {
  return DATASET_MAP.get(id);
}

/**
 * Extracts normalized book + chapter keys ("GEN:1") and whole-book keys ("GEN")
 * from an array of Scripture reference strings.
 */
function extractReferenceKeys(verses: string[]): {
  chapters: Set<string>;
  wholeBooks: Set<string>;
  allBooks: Set<string>;
} {
  const chapters = new Set<string>();
  const wholeBooks = new Set<string>();
  const allBooks = new Set<string>();

  for (const ref of verses || []) {
    if (!ref || typeof ref !== 'string') continue;
    const parsed = parseVerseChapters(ref);
    if (parsed.length > 0) {
      for (const p of parsed) {
        chapters.add(`${p.osis}:${p.chapter}`);
        allBooks.add(p.osis);
      }
    } else {
      // Whole-book references like "Deuteronomy" or "Ruth" or "Job (setting debated)"
      const stripped = ref.replace(/\([^)]*\)/g, '').trim();
      const meta = getBookMeta(stripped);
      if (meta) {
        wholeBooks.add(meta.osis);
        allBooks.add(meta.osis);
      }
    }
  }

  return { chapters, wholeBooks, allBooks };
}

/**
 * Finds notes whose verses overlap a dataset node's Scripture references
 * (exact book:chapter match, or book match when the node references a whole book).
 */
export function findMatchingNotesForVerses(
  nodeVerses: string[],
  notes: Note[],
  nodeBooks?: string[],
): Note[] {
  const target = extractReferenceKeys([...(nodeVerses || []), ...(nodeBooks || [])]);
  if (target.chapters.size === 0 && target.wholeBooks.size === 0) return [];

  return notes.filter((note) => {
    const noteKeys = extractReferenceKeys(note.verses || []);
    for (const ch of noteKeys.chapters) {
      if (target.chapters.has(ch)) return true;
    }
    for (const book of noteKeys.allBooks) {
      if (target.wholeBooks.has(book)) return true;
    }
    for (const book of noteKeys.wholeBooks) {
      if (target.allBooks.has(book)) return true;
    }
    return false;
  });
}

// Explicit mapping for spelling differences between Kings and Genealogy datasets
const KING_NAME_TO_GENEALOGY_ID: Record<string, string> = {
  david: 'david',
  solomon: 'solomon',
  rehoboam: 'rehoboam',
  abijah: 'abijah',
  asa: 'asa',
  jehoshaphat: 'jehoshaphat',
  jehoram: 'joram',
  joram: 'joram',
  uzziah: 'uzziah',
  azariah: 'uzziah',
  jotham: 'jotham',
  ahaz: 'ahaz',
  hezekiah: 'hezekiah',
  manasseh: 'manasseh',
  amon: 'amon',
  josiah: 'josiah',
  jehoiachin: 'jeconiah',
  jeconiah: 'jeconiah',
};

const genealogyDs = getCuratedDataset('genealogy-jesus')!;
const timelineDs = getCuratedDataset('timeline-eras')!;
const kingsDs = getCuratedDataset('kings-israel-judah')!;

const GENEALOGY_BY_ID = new Map(genealogyDs.nodes.map((n) => [n.id, n]));
const KINGS_BY_NAME = new Map(
  kingsDs.nodes.map((n) => [n.name.toLowerCase(), n]),
);

function findTimelineEraNodes(eraText?: string): CuratedNode[] {
  if (!eraText) return [];
  const parts = eraText
    .split('/')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  return timelineDs.nodes.filter((eraNode) => {
    const eraName = eraNode.name.toLowerCase();
    return parts.some((p) => eraName.includes(p) || p.includes(eraName));
  });
}

/**
 * Resolves clickable cross-links between the 3 curated datasets:
 * - Kings (David, Solomon, Judah Davidic kings) <-> Genealogy of Jesus
 * - Kings / Genealogy nodes -> matching Era in Timeline of Redemptive History
 * - Timeline eras -> Kings / Genealogy
 */
export function getCrossDatasetLinks(
  datasetId: string,
  node: CuratedNode,
): CrossDatasetLink[] {
  const links: CrossDatasetLink[] = [];

  if (datasetId === 'kings-israel-judah') {
    const cleanName = node.name.toLowerCase().split('(')[0].trim();
    const genId = KING_NAME_TO_GENEALOGY_ID[cleanName];
    const genNode = genId ? GENEALOGY_BY_ID.get(genId) : undefined;
    if (genNode) {
      links.push({
        datasetId: 'genealogy-jesus',
        datasetTitle: genealogyDs.title,
        nodeId: genNode.id,
        label: `View ${genNode.name} in Genealogy of Jesus`,
      });
    }
    for (const eraNode of findTimelineEraNodes(node.era)) {
      links.push({
        datasetId: 'timeline-eras',
        datasetTitle: timelineDs.title,
        nodeId: eraNode.id,
        label: `Era: ${eraNode.name}`,
      });
    }
  } else if (datasetId === 'genealogy-jesus') {
    const cleanName = node.name.toLowerCase().split('(')[0].trim();
    const matchingKing =
      KINGS_BY_NAME.get(cleanName) ||
      (node.id === 'joram' ? KINGS_BY_NAME.get('jehoram') : undefined) ||
      (node.id === 'jeconiah' ? KINGS_BY_NAME.get('jehoiachin') : undefined);
    if (matchingKing) {
      links.push({
        datasetId: 'kings-israel-judah',
        datasetTitle: kingsDs.title,
        nodeId: matchingKing.id,
        label: `View King ${matchingKing.name} in Kings of Israel & Judah`,
      });
    }
    for (const eraNode of findTimelineEraNodes(node.era)) {
      links.push({
        datasetId: 'timeline-eras',
        datasetTitle: timelineDs.title,
        nodeId: eraNode.id,
        label: `Era: ${eraNode.name}`,
      });
    }
  } else if (datasetId === 'timeline-eras') {
    if (['united', 'divided', 'judah-alone'].includes(node.id)) {
      const targetKingId =
        node.id === 'united'
          ? 'david-k'
          : node.id === 'divided'
            ? 'rehoboam-k'
            : 'hezekiah-k';
      links.push({
        datasetId: 'kings-israel-judah',
        datasetTitle: kingsDs.title,
        nodeId: targetKingId,
        label: 'Explore Kings of Israel & Judah',
      });
    }
    if (['patriarchs', 'gospels', 'exile'].includes(node.id)) {
      const targetGenId =
        node.id === 'patriarchs' ? 'abraham' : node.id === 'exile' ? 'jeconiah' : 'jesus';
      links.push({
        datasetId: 'genealogy-jesus',
        datasetTitle: genealogyDs.title,
        nodeId: targetGenId,
        label: 'Explore Genealogy of Jesus',
      });
    }
  }

  return links;
}

/**
 * Recommends relevant curated dataset cross-links for a given Reading Plan day.
 * Day 1 (Genesis 1 + Matthew 1) highlights Genealogy of Jesus + Creation era.
 */
export function getCuratedLinksForPlanDay(dayEntry: PlanDay): CrossDatasetLink[] {
  const links: CrossDatasetLink[] = [];
  const seen = new Set<string>();
  const addLink = (link: CrossDatasetLink) => {
    const key = `${link.datasetId}:${link.nodeId || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push(link);
    }
  };

  for (const r of dayEntry.readings) {
    // Matthew 1 or Luke 3 -> Genealogy of Jesus
    if ((r.osis === 'MAT' && r.chapterStart === 1) || (r.osis === 'LUK' && r.chapterStart <= 3 && r.chapterEnd >= 3)) {
      addLink({
        datasetId: 'genealogy-jesus',
        datasetTitle: genealogyDs.title,
        nodeId: 'jesus',
        label: 'Explore Genealogy of Jesus',
      });
    }

    // 1–2 Samuel, 1–2 Kings, 1–2 Chronicles -> Kings of Israel & Judah
    if (['1SA', '2SA', '1KI', '2KI', '1CH', '2CH'].includes(r.osis)) {
      const targetKing =
        r.osis === '1SA' ? 'saul' : r.osis === '2SA' ? 'david-k' : r.osis === '1KI' ? 'solomon-k' : 'rehoboam-k';
      addLink({
        datasetId: 'kings-israel-judah',
        datasetTitle: kingsDs.title,
        nodeId: targetKing,
        label: 'Explore Kings of Israel & Judah',
      });
    }

    // Match Timeline era by reading book/chapter
    for (const eraNode of timelineDs.nodes) {
      if (r.osis === 'GEN') {
        if (r.chapterStart <= 11 && eraNode.id === 'creation') {
          addLink({
            datasetId: 'timeline-eras',
            datasetTitle: timelineDs.title,
            nodeId: eraNode.id,
            label: `Timeline: ${eraNode.name}`,
          });
        } else if (r.chapterEnd >= 12 && eraNode.id === 'patriarchs') {
          addLink({
            datasetId: 'timeline-eras',
            datasetTitle: timelineDs.title,
            nodeId: eraNode.id,
            label: `Timeline: ${eraNode.name}`,
          });
        }
        continue;
      }

      const eraBooks = (eraNode.books || []).map((b) =>
        b.replace(/\([^)]*\)/g, '').trim().toLowerCase(),
      );
      if (eraBooks.includes(r.book.toLowerCase())) {
        addLink({
          datasetId: 'timeline-eras',
          datasetTitle: timelineDs.title,
          nodeId: eraNode.id,
          label: `Timeline: ${eraNode.name}`,
        });
        break;
      }
    }
  }

  return links.slice(0, 3);
}
