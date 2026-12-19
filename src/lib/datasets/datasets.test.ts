import { describe, it, expect } from 'vitest';
import {
  CURATED_DATASETS,
  getCuratedDataset,
  findMatchingNotesForVerses,
  getCrossDatasetLinks,
  getCuratedLinksForPlanDay,
} from './index';
import { getReadingPlan } from '../readingPlan';
import type { Note } from '../types';

describe('curated datasets registry & cross-links', () => {
  it('loads all 3 delivered datasets with intact provenance and node/edge counts', () => {
    expect(CURATED_DATASETS).toHaveLength(3);
    const genealogy = getCuratedDataset('genealogy-jesus')!;
    const timeline = getCuratedDataset('timeline-eras')!;
    const kings = getCuratedDataset('kings-israel-judah')!;

    expect(genealogy.nodes).toHaveLength(47);
    expect(genealogy.edges).toHaveLength(51);
    expect(genealogy.sources.length).toBeGreaterThan(0);

    expect(timeline.nodes).toHaveLength(13);
    expect(timeline.edges).toHaveLength(12);
    expect(timeline.sources.length).toBeGreaterThan(0);

    expect(kings.nodes).toHaveLength(43);
    expect(kings.edges).toHaveLength(42);
    expect(kings.sources.length).toBeGreaterThan(0);
  });

  it('matches user and community notes by overlapping verses/chapters', () => {
    const notes: Note[] = [
      {
        docId: 'n1',
        userId: 'u1',
        title: 'Call of Abram',
        preacher: 'Pastor',
        sermonDate: new Date(),
        verses: ['Genesis 12:1-9'],
        tags: [],
        content: '',
        isPublic: false,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(),
      },
      {
        docId: 'n2',
        userId: 'u2',
        title: 'Unrelated',
        preacher: 'Pastor',
        sermonDate: new Date(),
        verses: ['Revelation 21:1'],
        tags: [],
        content: '',
        isPublic: true,
        heartCount: 0,
        imageUrls: [],
        updatedAt: new Date(),
      },
    ];

    const abraham = getCuratedDataset('genealogy-jesus')!.nodes.find((n) => n.id === 'abraham')!;
    const matches = findMatchingNotesForVerses(abraham.verses, notes);
    expect(matches.map((m) => m.docId)).toEqual(['n1']);
  });

  it('cross-links David and Solomon in Kings to Genealogy of Jesus and Timeline eras', () => {
    const kings = getCuratedDataset('kings-israel-judah')!;
    const david = kings.nodes.find((n) => n.id === 'david-k')!;
    const solomon = kings.nodes.find((n) => n.id === 'solomon-k')!;

    const davidLinks = getCrossDatasetLinks('kings-israel-judah', david);
    expect(davidLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ datasetId: 'genealogy-jesus', nodeId: 'david' }),
        expect.objectContaining({ datasetId: 'timeline-eras', nodeId: 'united' }),
      ]),
    );

    const solomonLinks = getCrossDatasetLinks('kings-israel-judah', solomon);
    expect(solomonLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ datasetId: 'genealogy-jesus', nodeId: 'solomon' }),
      ]),
    );
  });

  it('links Plan Day 1 (Genesis 1 + Matthew 1) to Genealogy of Jesus and Creation era', () => {
    const plan = getReadingPlan('two-year-volume-1');
    const links = getCuratedLinksForPlanDay(plan.days[0]);
    expect(links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ datasetId: 'genealogy-jesus', nodeId: 'jesus' }),
        expect.objectContaining({ datasetId: 'timeline-eras', nodeId: 'creation' }),
      ]),
    );
  });
});
