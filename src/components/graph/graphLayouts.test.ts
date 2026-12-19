import { describe, it, expect } from 'vitest';
import { getCuratedDataset } from '../../lib/datasets';
import { getReadingPlan } from '../../lib/readingPlan';
import {
  TIMELINE_ERA_SPANS,
  buildCanonLayoutGraph,
  buildCuratedDatasetGraph,
  buildEgoGraph,
  getCurrentPlanEraId,
  parseReignStartYearBC,
  timelineYearToPercent,
} from './graphLayouts';
import type { Note } from '../../lib/types';

describe('graphLayouts geometry and responsive framing', () => {
  it('parses BC start years from reign date strings', () => {
    expect(parseReignStartYearBC('c. 1050-1010 BC')).toBe(1050);
    expect(parseReignStartYearBC('885 BC (7 days)')).toBe(885);
    expect(parseReignStartYearBC('597-586 BC')).toBe(597);
  });

  it('positions Kings of Israel & Judah on two clean straight horizontal lanes ordered by reign start date with zero zigzag', () => {
    const kings = getCuratedDataset('kings-israel-judah')!;
    const built = buildCuratedDatasetGraph(kings, false, { width: 1680, height: 820 });

    expect(built.nodes).toHaveLength(43);
    expect(built.isDeterministic).toBe(true);
    expect(built.bounds).toBeDefined();

    const israel = built.nodes.filter((n) => n.curatedNode?.kingdom === 'israel');
    const judah = built.nodes.filter((n) => n.curatedNode?.kingdom === 'judah');
    const united = built.nodes.filter((n) => n.curatedNode?.kingdom === 'united');

    // Every Israel king shares one flat horizontal y-lane (no zigzag!)
    expect(new Set(israel.map((n) => n.fy)).size).toBe(1);
    // Every Judah king shares one flat horizontal y-lane (no zigzag!)
    expect(new Set(judah.map((n) => n.fy)).size).toBe(1);
    // Israel above United, Judah below United
    expect(israel[0].fy!).toBeLessThan(0);
    expect(judah[0].fy!).toBeGreaterThan(0);

    // Strictly monotonic left-to-right x order with clean spacing (including same-year kings Elah/Zimri/Omri)
    const saul = united.find((n) => n.id === 'saul')!;
    const david = united.find((n) => n.id === 'david-k')!;
    const solomon = united.find((n) => n.id === 'solomon-k')!;
    const omri = israel.find((n) => n.id === 'omri')!;
    const zimri = israel.find((n) => n.id === 'zimri')!;
    const hoshea = israel.find((n) => n.id === 'hoshea')!;
    const zedekiah = judah.find((n) => n.name === 'Zedekiah')!;

    expect(saul.fx!).toBeLessThan(david.fx!);
    expect(david.fx!).toBeLessThan(solomon.fx!);
    expect(zimri.fx!).toBeLessThan(omri.fx!);
    expect(omri.fx!).toBeLessThan(hoshea.fx!);
    expect(hoshea.fx!).toBeLessThan(zedekiah.fx!);

    // Every node sits strictly inside the computed camera fit bounds
    for (const n of built.nodes) {
      expect(n.fx!).toBeGreaterThan(built.bounds!.minX);
      expect(n.fx!).toBeLessThan(built.bounds!.maxX);
      expect(n.fy!).toBeGreaterThan(built.bounds!.minY);
      expect(n.fy!).toBeLessThan(built.bounds!.maxY);
    }
  });

  it('adapts Canon layout bounds to both mobile (~390px) and desktop (~1680px) without clipping', () => {
    const plan = getReadingPlan('two-year-volume-1');
    const mobile = buildCanonLayoutGraph([], plan, [1, 2], false, { width: 390, height: 540 });
    const desktop = buildCanonLayoutGraph([], plan, [1, 2], false, { width: 1680, height: 820 });

    expect(mobile.nodes).toHaveLength(66);
    expect(desktop.nodes).toHaveLength(66);
    expect(mobile.bounds!.maxX - mobile.bounds!.minX).toBeLessThan(
      desktop.bounds!.maxX - desktop.bounds!.minX,
    );

    for (const n of mobile.nodes) {
      expect(n.fx!).toBeGreaterThanOrEqual(mobile.bounds!.minX);
      expect(n.fx!).toBeLessThanOrEqual(mobile.bounds!.maxX);
    }
  });

  it('computes clean fit bounds for Genealogy hierarchy and Timeline eras on mobile and desktop', () => {
    const genealogy = getCuratedDataset('genealogy-jesus')!;
    const timeline = getCuratedDataset('timeline-eras')!;

    for (const ds of [genealogy, timeline]) {
      for (const vp of [
        { width: 390, height: 540 },
        { width: 1680, height: 820 },
      ]) {
        const built = buildCuratedDatasetGraph(ds, false, vp);
        expect(built.bounds).toBeDefined();
        for (const n of built.nodes) {
          expect(n.fx!).toBeGreaterThan(built.bounds!.minX);
          expect(n.fx!).toBeLessThan(built.bounds!.maxX);
          expect(n.fy!).toBeGreaterThan(built.bounds!.minY);
          expect(n.fy!).toBeLessThan(built.bounds!.maxY);
        }
      }
    }
  });

  it('maps compressed redemptive-history years monotonically with visible span widths for both Patriarchs and Exile', () => {
    const years = [-4000, -2100, -1800, -1446, -1050, -930, -722, -586, -539, -432, -5, 1, 30, 70, 100];
    const pcts = years.map(timelineYearToPercent);
    for (let i = 1; i < pcts.length; i++) {
      expect(pcts[i]).toBeGreaterThan(pcts[i - 1]);
    }
    const patriarchsWidth =
      timelineYearToPercent(TIMELINE_ERA_SPANS.patriarchs.endYear) -
      timelineYearToPercent(TIMELINE_ERA_SPANS.patriarchs.startYear);
    const exileWidth =
      timelineYearToPercent(TIMELINE_ERA_SPANS.exile.endYear) -
      timelineYearToPercent(TIMELINE_ERA_SPANS.exile.startYear);
    expect(patriarchsWidth).toBeGreaterThanOrEqual(5);
    expect(exileWidth).toBeGreaterThanOrEqual(5);
  });

  it('maps Reading Plan dates to the matching redemptive-history era for the You Are Here marker', () => {
    const plan = getReadingPlan('two-year-volume-1');
    expect(getCurrentPlanEraId(plan, '2027-01-01', '2027-01-01')).toEqual({ eraId: 'creation', day: 1 });
    expect(getCurrentPlanEraId(plan, '2027-01-01', '2027-01-29')).toEqual({ eraId: 'patriarchs', day: 29 });
    expect(getCurrentPlanEraId(plan, '2027-01-01', '2027-04-01')).toEqual({ eraId: 'exodus', day: 91 });
  });

  it('builds a deterministic pinned 1-hop ego graph with deliberate expansion to 2 hops', () => {
    const notes: Note[] = [
      {
        docId: 'n1',
        userId: 'u1',
        title: 'Isaiah 53',
        preacher: 'Pastor Bob',
        sermonDate: new Date(2026, 0, 1),
        verses: ['Isaiah 53:5'],
        tags: ['cross'],
        seriesTitle: 'Isaiah',
        content: '',
        isPublic: false,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(2026, 0, 1),
      },
      {
        docId: 'n2',
        userId: 'u1',
        title: 'Romans 5',
        preacher: 'Pastor Bob',
        sermonDate: new Date(2026, 0, 8),
        verses: ['Romans 5:8'],
        tags: ['grace'],
        seriesTitle: 'Romans',
        content: '',
        isPublic: false,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(2026, 0, 8),
      },
    ];

    const hop1 = buildEgoGraph(notes, 'verse_Isaiah', 1, false);
    expect(hop1.resolvedRootId).toBe('verse_Isaiah');
    expect(hop1.graph.isDeterministic).toBe(true);
    // Isaiah + Isaiah 53 note = 2 nodes at 1 hop
    expect(hop1.graph.nodes.map((n) => n.id).sort()).toEqual(['note_n1', 'verse_Isaiah']);
    expect(hop1.totalAvailableNeighbors).toBeGreaterThan(0);

    // Expanding to 2 hops pulls in Pastor Bob, #cross, Isaiah series
    const hop2 = buildEgoGraph(notes, 'verse_Isaiah', 2, false);
    expect(hop2.graph.nodes.length).toBeGreaterThan(hop1.graph.nodes.length);
  });
});
