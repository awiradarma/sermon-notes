import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PLAN_ID,
  getReadingPlan,
  listAvailablePlans,
  getDayForDate,
  getDateForDay,
  diffCalendarDays,
  addCalendarDays,
  toApiBiblePassageId,
  toBibleComUrl,
  computePlanStats,
  computeCanonCoverage,
  findPlanDayNote,
  findSafeDuplicatePlanNoteIds,
  type ReadingPlan,
} from './readingPlan';
import type { Note } from './types';

describe('Volume 1 reading plan schedule integrity', () => {
  const plan = getReadingPlan(DEFAULT_PLAN_ID);

  it('has exactly 365 sequential days with valid metadata', () => {
    expect(plan.planId).toBe('two-year-volume-1');
    expect(plan.days).toHaveLength(365);
    plan.days.forEach((d, idx) => {
      expect(d.day).toBe(idx + 1);
      expect(d.readings.length).toBeGreaterThan(0);
    });
  });

  it('matches all four Riverside / YouVersion 2284 checkpoints', () => {
    expect(plan.days[0].readings.map((r) => r.label)).toEqual(['Genesis 1', 'Matthew 1']);
    expect(plan.days[28].readings.map((r) => r.label)).toEqual(['Genesis 30', 'Mark 1']);
    // Apr 1 = day 91 (31 Jan + 28 Feb + 31 Mar + 1 = 91)
    expect(plan.days[90].readings.map((r) => r.label)).toEqual(['Leviticus 4', 'Psalms 1-2']);
    expect(plan.days[364].readings.map((r) => r.label)).toEqual(['2 Chronicles 36', 'Revelation 22']);
  });

  it('fixes the Sep 1 Riverside PDF typo (1 Samuel 25, then Sep 2 = 1 Samuel 26)', () => {
    // Sep 1 = 31+28+31+30+31+30+31+31+1 = day 244
    expect(plan.days[243].readings.map((r) => r.label)).toEqual(['1 Samuel 25', '1 Corinthians 6']);
    expect(plan.days[244].readings.map((r) => r.label)).toEqual(['1 Samuel 26', '1 Corinthians 7']);
  });

  it('covers all 813 Volume 1 chapters with zero duplicates, zero gaps, and contiguous split chapters', () => {
    const expectedBooks: Array<[string, number]> = [
      ['Genesis', 50], ['Exodus', 40], ['Leviticus', 27], ['Numbers', 36], ['Deuteronomy', 34],
      ['Joshua', 24], ['Judges', 21], ['Ruth', 4], ['1 Samuel', 31], ['2 Samuel', 24],
      ['1 Kings', 22], ['2 Kings', 25], ['1 Chronicles', 29], ['2 Chronicles', 36],
      ['Psalms', 150],
      ['Matthew', 28], ['Mark', 16], ['Luke', 24], ['John', 21], ['Acts', 28],
      ['Romans', 16], ['1 Corinthians', 16], ['2 Corinthians', 13], ['Galatians', 6],
      ['Ephesians', 6], ['Philippians', 4], ['Colossians', 4], ['1 Thessalonians', 5],
      ['2 Thessalonians', 3], ['1 Timothy', 6], ['2 Timothy', 4], ['Titus', 3],
      ['Philemon', 1], ['Hebrews', 13], ['James', 5], ['1 Peter', 5], ['2 Peter', 3],
      ['1 John', 5], ['2 John', 1], ['3 John', 1], ['Jude', 1], ['Revelation', 22],
    ];

    const fullChapters = new Map<string, number[]>();
    const splitSlices = new Map<string, Array<{ start: number; end: number }>>();

    for (const day of plan.days) {
      for (const r of day.readings) {
        const hasVerses = r.verseStart != null || r.verseEnd != null;
        if (!hasVerses) {
          for (let ch = r.chapterStart; ch <= r.chapterEnd; ch++) {
            const key = `${r.book}:${ch}`;
            fullChapters.set(key, [...(fullChapters.get(key) || []), day.day]);
          }
        } else if (r.chapterStart === r.chapterEnd) {
          const key = `${r.book}:${r.chapterStart}`;
          splitSlices.set(key, [
            ...(splitSlices.get(key) || []),
            { start: r.verseStart!, end: r.verseEnd! },
          ]);
        } else {
          expect(r.verseStart).toBe(1);
          const startKey = `${r.book}:${r.chapterStart}`;
          fullChapters.set(startKey, [...(fullChapters.get(startKey) || []), day.day]);
          for (let ch = r.chapterStart + 1; ch < r.chapterEnd; ch++) {
            const midKey = `${r.book}:${ch}`;
            fullChapters.set(midKey, [...(fullChapters.get(midKey) || []), day.day]);
          }
          const endKey = `${r.book}:${r.chapterEnd}`;
          splitSlices.set(endKey, [
            ...(splitSlices.get(endKey) || []),
            { start: 1, end: r.verseEnd! },
          ]);
        }
      }
    }

    for (const [, days] of fullChapters) {
      expect(days).toHaveLength(1);
    }

    for (const [key, slices] of splitSlices) {
      expect(fullChapters.has(key)).toBe(false);
      const sorted = [...slices].sort((a, b) => a.start - b.start);
      let cursor = 1;
      for (const s of sorted) {
        expect(s.start).toBe(cursor);
        cursor = s.end + 1;
      }
    }

    const expectedKeys = new Set<string>();
    for (const [book, count] of expectedBooks) {
      for (let ch = 1; ch <= count; ch++) {
        const key = `${book}:${ch}`;
        expectedKeys.add(key);
        expect(fullChapters.has(key) || splitSlices.has(key)).toBe(true);
      }
    }
    expect(expectedKeys.size).toBe(813);
    expect(fullChapters.size + splitSlices.size).toBe(813);
  });

  it('lists available plans and falls back gracefully for unloaded Volume 2', () => {
    expect(listAvailablePlans().map((p) => p.planId)).toEqual(['two-year-volume-1']);
    expect(getReadingPlan('two-year-volume-2').planId).toBe('two-year-volume-1');
  });
});

describe('date ↔ day arithmetic (including DST and leap-year 2028)', () => {
  const plan = getReadingPlan(DEFAULT_PLAN_ID);

  it('maps Jan 1, 2027 to Day 1 and Dec 31, 2027 to Day 365', () => {
    expect(getDayForDate(plan, '2027-01-01', '2027-01-01')).toEqual({
      day: 1,
      rawDay: 1,
      status: 'active',
    });
    expect(getDayForDate(plan, '2027-04-01', '2027-01-01').day).toBe(91);
    expect(getDayForDate(plan, '2027-12-31', '2027-01-01')).toEqual({
      day: 365,
      rawDay: 365,
      status: 'active',
    });
  });

  it('handles before-start and after-end clamping', () => {
    expect(getDayForDate(plan, '2026-12-20', '2027-01-01')).toEqual({
      day: 1,
      rawDay: -11,
      status: 'before-start',
    });
    expect(getDayForDate(plan, '2028-01-05', '2027-01-01')).toEqual({
      day: 365,
      rawDay: 370,
      status: 'after-end',
    });
  });

  it('handles leap-year 2028 (366 days with Feb 29 rest day) via startDate arithmetic', () => {
    const vol2Mock: ReadingPlan = {
      planId: 'two-year-volume-2',
      title: 'Vol 2 Mock',
      volume: 2,
      startDate: '2028-01-01',
      days: Array.from({ length: 366 }, (_, i) => ({
        day: i + 1,
        ...(i + 1 === 60 ? { isRestDay: true, label: 'Catch-up / Rest', readings: [] } : { readings: [] }),
      })),
    };
    // Jan (31) + Feb 29 (29) = day 60
    expect(getDayForDate(vol2Mock, '2028-02-29', '2028-01-01').day).toBe(60);
    expect(getDateForDay(60, '2028-01-01')).toBe('2028-02-29');
    expect(getDayForDate(vol2Mock, '2028-03-01', '2028-01-01').day).toBe(61);
    expect(getDayForDate(vol2Mock, '2028-12-31', '2028-01-01').day).toBe(366);
    expect(diffCalendarDays('2028-01-01', '2028-12-31')).toBe(365);
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addCalendarDays('2028-02-29', 1)).toBe('2028-03-01');
  });

  it('supports late-joiner custom start dates', () => {
    expect(getDayForDate(plan, '2027-01-20', '2027-01-10').day).toBe(11);
    expect(getDateForDay(11, '2027-01-10')).toBe('2027-01-20');
  });
});

describe('toApiBiblePassageId & toBibleComUrl', () => {
  it('formats single chapter, chapter range, partial chapter, and cross-chapter ranges', () => {
    expect(
      toApiBiblePassageId({ book: 'Genesis', osis: 'GEN', chapterStart: 1, chapterEnd: 1, label: 'Genesis 1' }),
    ).toBe('GEN.1');
    expect(
      toApiBiblePassageId({ book: 'Genesis', osis: 'GEN', chapterStart: 9, chapterEnd: 10, label: 'Genesis 9-10' }),
    ).toBe('GEN.9-GEN.10');
    expect(
      toApiBiblePassageId({
        book: 'Luke',
        osis: 'LUK',
        chapterStart: 1,
        chapterEnd: 1,
        verseStart: 1,
        verseEnd: 38,
        label: 'Luke 1:1-38',
      }),
    ).toBe('LUK.1.1-LUK.1.38');
    expect(
      toApiBiblePassageId({
        book: 'Exodus',
        osis: 'EXO',
        chapterStart: 11,
        chapterEnd: 12,
        verseStart: 1,
        verseEnd: 20,
        label: 'Exodus 11:1-12:20',
      }),
    ).toBe('EXO.11.1-EXO.12.20');
    expect(
      toBibleComUrl({ book: 'Matthew', osis: 'MAT', chapterStart: 1, chapterEnd: 1, label: 'Matthew 1' }),
    ).toBe('https://www.bible.com/bible/59/MAT.1');
    expect(
      toBibleComUrl(
        { book: 'Genesis', osis: 'GEN', chapterStart: 1, chapterEnd: 1, label: 'Genesis 1' },
        'de4e12af7f28f599-01',
      ),
    ).toBe('https://www.bible.com/bible/1/GEN.1');
    expect(
      toBibleComUrl(
        { book: 'Genesis', osis: 'GEN', chapterStart: 1, chapterEnd: 1, label: 'Genesis 1' },
        '06125adad2d5898a-01',
      ),
    ).toBe('https://www.bible.com/bible/12/GEN.1');
    expect(
      toBibleComUrl(
        { book: 'Genesis', osis: 'GEN', chapterStart: 1, chapterEnd: 1, label: 'Genesis 1' },
        '9879dbb7cfe39e4d-01',
      ),
    ).toBe('https://www.bible.com/bible/206/GEN.1');
    expect(
      toBibleComUrl(
        { book: 'Genesis', osis: 'GEN', chapterStart: 1, chapterEnd: 1, label: 'Genesis 1' },
        'unknown-id',
      ),
    ).toBe('https://www.bible.com/bible/59/GEN.1');
  });
});

describe('computePlanStats', () => {
  const plan = getReadingPlan(DEFAULT_PLAN_ID);

  it('computes streak with grace for today not yet completed, and breaks after a skipped day', () => {
    // Today is Day 4 (Jan 4); user completed Days 1, 2, 3 -> grace keeps streak = 3
    const onDay4 = computePlanStats(plan, [1, 2, 3], '2027-01-01', '2027-01-04');
    expect(onDay4.currentStreak).toBe(3);
    expect(onDay4.longestStreak).toBe(3);
    expect(onDay4.daysBehind).toBe(0);
    expect(onDay4.nextUnreadDay).toBe(4);

    // Today is Day 5 (Jan 5); Day 4 was skipped -> streak = 0, 1 day behind, nextUnread = 4
    const onDay5 = computePlanStats(plan, [1, 2, 3], '2027-01-01', '2027-01-05');
    expect(onDay5.currentStreak).toBe(0);
    expect(onDay5.longestStreak).toBe(3);
    expect(onDay5.daysBehind).toBe(1);
    expect(onDay5.nextUnreadDay).toBe(4);
  });

  it('treats rest days as completable without breaking streaks when unchecked', () => {
    const restPlan: ReadingPlan = {
      planId: 'rest-test',
      title: 'Rest Test',
      volume: 1,
      startDate: '2027-01-01',
      days: [
        { day: 1, readings: [{ book: 'Genesis', osis: 'GEN', chapterStart: 1, chapterEnd: 1, label: 'Genesis 1' }] },
        { day: 2, isRestDay: true, label: 'Catch-up / Rest', readings: [] },
        { day: 3, readings: [{ book: 'Genesis', osis: 'GEN', chapterStart: 2, chapterEnd: 2, label: 'Genesis 2' }] },
      ],
    };
    const stats = computePlanStats(restPlan, [1, 3], '2027-01-01', '2027-01-03');
    expect(stats.currentStreak).toBe(2);
    expect(stats.longestStreak).toBe(2);
  });
});

describe('computeCanonCoverage', () => {
  const plan = getReadingPlan(DEFAULT_PLAN_ID);

  it('deduplicates chapters shared between sermon notes and completed plan days', () => {
    const notes = [
      { verses: ['Genesis 1:1-5', 'John 3:16'] },
      { verses: ['Matthew 1', 'Romans 8:1-4'] },
    ];
    // Day 1 covers Genesis 1 and Matthew 1 — both already in notes!
    // Day 2 covers Genesis 2 and Matthew 2 — both net-new!
    const cov = computeCanonCoverage(notes, plan, [1, 2]);
    const gen = cov.books.find((b) => b.book === 'Genesis')!;
    const mat = cov.books.find((b) => b.book === 'Matthew')!;
    const jhn = cov.books.find((b) => b.book === 'John')!;
    const rom = cov.books.find((b) => b.book === 'Romans')!;

    expect(gen.coveredChapters).toBe(2);
    expect(mat.coveredChapters).toBe(2);
    expect(jhn.coveredChapters).toBe(1);
    expect(rom.coveredChapters).toBe(1);
    expect(cov.coveredChapters).toBe(6);
    expect(cov.totalChapters).toBe(1189);
  });

  it('works cleanly with notes only when user has no plan progress', () => {
    const cov = computeCanonCoverage([{ verses: ['Philemon', 'Psalm 23:1-6'] }], plan, []);
    expect(cov.coveredChapters).toBe(2);
  });
});

describe('findPlanDayNote', () => {
  it('matches by planId/planDay or fallback reading-plan + day-NNN tags', () => {
    const base: Note = {
      docId: 'n1',
      userId: 'u1',
      title: 'Day 1',
      preacher: '',
      sermonDate: new Date(),
      verses: ['Genesis 1', 'Matthew 1'],
      tags: ['reading-plan', 'day-001'],
      content: '<p>Reflection</p>',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: new Date(),
      planId: 'two-year-volume-1',
      planDay: 1,
    };
    expect(findPlanDayNote([base], 'two-year-volume-1', 1)?.docId).toBe('n1');
    expect(findPlanDayNote([base], 'two-year-volume-1', 2)).toBeUndefined();
  });

  it('prefers the edited reflection over blank duplicates when multiple entries exist for a day', () => {
    const makeDay1 = (over: Partial<Note>): Note => ({
      docId: 'd',
      userId: 'u1',
      title: 'Day 1 — Genesis 1 · Matthew 1',
      preacher: '',
      sermonDate: new Date(2027, 0, 1),
      verses: ['Genesis 1', 'Matthew 1'],
      tags: ['reading-plan', 'day-001'],
      content: '',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: new Date(2027, 0, 1, 10, 0, 0),
      planId: 'two-year-volume-1',
      planDay: 1,
      ...over,
    });

    const blankNew = makeDay1({ docId: 'blank-new', content: '<p></p>', updatedAt: new Date(2027, 0, 1, 12, 0, 0) });
    const edited = makeDay1({ docId: 'edited', content: '<p>God created order out of chaos.</p>', updatedAt: new Date(2027, 0, 1, 9, 0, 0) });
    const blankOld = makeDay1({ docId: 'blank-old', content: '', updatedAt: new Date(2027, 0, 1, 8, 0, 0) });

    expect(findPlanDayNote([blankNew, edited, blankOld], 'two-year-volume-1', 1)?.docId).toBe('edited');
    expect(findSafeDuplicatePlanNoteIds([blankNew, edited, blankOld])).toEqual([
      'blank-new',
      'blank-old',
    ]);
  });

  it('never marks distinct non-empty reflections as safe to auto-delete', () => {
    const makeDay1 = (docId: string, content: string): Note => ({
      docId,
      userId: 'u1',
      title: 'Day 1',
      preacher: '',
      sermonDate: new Date(2027, 0, 1),
      verses: ['Genesis 1'],
      tags: ['reading-plan', 'day-001'],
      content,
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: new Date(2027, 0, 1),
      planId: 'two-year-volume-1',
      planDay: 1,
    });

    const a = makeDay1('a', '<p>First real reflection</p>');
    const b = makeDay1('b', '<p>Second different reflection</p>');
    expect(findSafeDuplicatePlanNoteIds([a, b])).toEqual([]);
  });
});
