#!/usr/bin/env node
/**
 * validate-reading-plan.mjs
 *
 * Validates structural integrity, canonical coverage (no missing or duplicated
 * chapters, contiguous split-chapter verse intervals), and Riverside Volume 1
 * checkpoints.
 */

import fs from 'node:fs';

const VOLUME_1_EXPECTED_BOOKS = [
  ['Genesis', 50],
  ['Exodus', 40],
  ['Leviticus', 27],
  ['Numbers', 36],
  ['Deuteronomy', 34],
  ['Joshua', 24],
  ['Judges', 21],
  ['Ruth', 4],
  ['1 Samuel', 31],
  ['2 Samuel', 24],
  ['1 Kings', 22],
  ['2 Kings', 25],
  ['1 Chronicles', 29],
  ['2 Chronicles', 36],
  ['Psalms', 150],
  ['Matthew', 28],
  ['Mark', 16],
  ['Luke', 24],
  ['John', 21],
  ['Acts', 28],
  ['Romans', 16],
  ['1 Corinthians', 16],
  ['2 Corinthians', 13],
  ['Galatians', 6],
  ['Ephesians', 6],
  ['Philippians', 4],
  ['Colossians', 4],
  ['1 Thessalonians', 5],
  ['2 Thessalonians', 3],
  ['1 Timothy', 6],
  ['2 Timothy', 4],
  ['Titus', 3],
  ['Philemon', 1],
  ['Hebrews', 13],
  ['James', 5],
  ['1 Peter', 5],
  ['2 Peter', 3],
  ['1 John', 5],
  ['2 John', 1],
  ['3 John', 1],
  ['Jude', 1],
  ['Revelation', 22],
];

// Exact canonical verse counts for chapters split across multiple days in Vol 1
const SPLIT_CHAPTER_VERSE_COUNTS = {
  'Exodus:12': 51,
  'Deuteronomy:28': 68,
  '2 Chronicles:6': 42,
  'Psalms:78': 72,
  'Psalms:119': 176,
  'Luke:1': 80,
};

const planPath = process.argv[2] || 'src/lib/plans/two-year-volume-1.json';
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));

const errors = [];

if (plan.days.length !== 365) {
  errors.push(`Expected 365 days, got ${plan.days.length}`);
}

const fullChapters = new Map(); // "Book:ch" -> day[]
const splitSlices = new Map(); // "Book:ch" -> Array<{ day, start, end }>

for (let i = 0; i < plan.days.length; i++) {
  const d = plan.days[i];
  if (d.day !== i + 1) {
    errors.push(`Day index ${i} has day=${d.day} (expected ${i + 1})`);
  }
  for (const r of d.readings) {
    const hasVerses = r.verseStart != null || r.verseEnd != null;
    if (!hasVerses) {
      for (let ch = r.chapterStart; ch <= r.chapterEnd; ch++) {
        const key = `${r.book}:${ch}`;
        const list = fullChapters.get(key) || [];
        list.push(d.day);
        fullChapters.set(key, list);
      }
    } else if (r.chapterStart === r.chapterEnd) {
      const key = `${r.book}:${r.chapterStart}`;
      const list = splitSlices.get(key) || [];
      list.push({ day: d.day, start: r.verseStart, end: r.verseEnd });
      splitSlices.set(key, list);
    } else {
      // Cross-chapter verse range: e.g. Exodus 11:1-12:20
      // chapterStart starts at verseStart (must be 1) -> full chapterStart
      if (r.verseStart === 1) {
        const key = `${r.book}:${r.chapterStart}`;
        const list = fullChapters.get(key) || [];
        list.push(d.day);
        fullChapters.set(key, list);
      } else {
        errors.push(`Day ${d.day}: cross-chapter range ${r.label} starts mid-chapter (${r.verseStart})`);
      }
      for (let ch = r.chapterStart + 1; ch < r.chapterEnd; ch++) {
        const key = `${r.book}:${ch}`;
        const list = fullChapters.get(key) || [];
        list.push(d.day);
        fullChapters.set(key, list);
      }
      const endKey = `${r.book}:${r.chapterEnd}`;
      const list = splitSlices.get(endKey) || [];
      list.push({ day: d.day, start: 1, end: r.verseEnd });
      splitSlices.set(endKey, list);
    }
  }
}

// Verify zero duplicates in full chapters & no overlap with split chapters
for (const [key, days] of fullChapters.entries()) {
  if (days.length > 1) {
    errors.push(`Duplicate full chapter ${key} on days ${days.join(', ')}`);
  }
  if (splitSlices.has(key)) {
    errors.push(`Chapter ${key} appears as both full chapter and partial slice`);
  }
}

// Verify split chapters are contiguous from 1..maxVerse with no gaps/overlaps
for (const [key, slices] of splitSlices.entries()) {
  const sorted = [...slices].sort((a, b) => a.start - b.start);
  let expectedStart = 1;
  for (const s of sorted) {
    if (s.start !== expectedStart) {
      errors.push(`Split chapter ${key} gap/overlap on day ${s.day}: expected v.${expectedStart}, got v.${s.start}-${s.end}`);
    }
    expectedStart = s.end + 1;
  }
  const expectedTotal = SPLIT_CHAPTER_VERSE_COUNTS[key];
  if (expectedTotal && expectedStart - 1 !== expectedTotal) {
    errors.push(`Split chapter ${key} ends at v.${expectedStart - 1}, expected v.${expectedTotal}`);
  }
}

// Verify every expected chapter in Volume 1 is covered and no unexpected chapters exist
const expectedKeys = new Set();
for (const [book, count] of VOLUME_1_EXPECTED_BOOKS) {
  for (let ch = 1; ch <= count; ch++) {
    const key = `${book}:${ch}`;
    expectedKeys.add(key);
    if (!fullChapters.has(key) && !splitSlices.has(key)) {
      errors.push(`Missing chapter: ${key}`);
    }
  }
}
for (const key of [...fullChapters.keys(), ...splitSlices.keys()]) {
  if (!expectedKeys.has(key)) {
    errors.push(`Unexpected chapter outside Volume 1 scope: ${key}`);
  }
}

// Verify the 4 mandatory checkpoints
const checkDay = (dayNum, expectedLabels) => {
  const entry = plan.days[dayNum - 1];
  const actual = entry.readings.map((r) => r.label);
  if (JSON.stringify(actual) !== JSON.stringify(expectedLabels)) {
    errors.push(`Checkpoint Day ${dayNum} mismatch: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expectedLabels)}`);
  }
};

checkDay(1, ['Genesis 1', 'Matthew 1']);
checkDay(29, ['Genesis 30', 'Mark 1']);
checkDay(91, ['Leviticus 4', 'Psalms 1-2']); // Apr 1 (31+28+31+1 = 91)
checkDay(365, ['2 Chronicles 36', 'Revelation 22']); // Dec 31

if (errors.length > 0) {
  console.error('Validation FAILED:');
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

console.log(
  `Validation PASSED: ${plan.days.length} days, ${expectedKeys.size} unique chapters covered (${splitSlices.size} split chapters verified contiguous), 0 missing, 0 duplicates, all 4 checkpoints verified.`,
);
