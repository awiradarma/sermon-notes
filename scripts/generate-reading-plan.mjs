#!/usr/bin/env node
/**
 * generate-reading-plan.mjs
 *
 * Converts a CSV (or JSON) reading-plan schedule into a validated static JSON
 * asset consumed by SanctuaryNotes.
 *
 * CSV format:
 *   day,label,readings
 *   1,,"Genesis 1; Matthew 1"
 *   60,"Catch-up / Rest",""
 *
 * Usage:
 *   node scripts/generate-reading-plan.mjs \
 *     --input scripts/data/two-year-volume-1.csv \
 *     --output src/lib/plans/two-year-volume-1.json \
 *     --plan-id two-year-volume-1 \
 *     --title "Two-Year Bible Reading Plan — Volume 1" \
 *     --start-date 2027-01-01 \
 *     --volume 1
 */

import fs from 'node:fs';
import path from 'node:path';

const BOOKS = [
  { name: 'Genesis', osis: 'GEN', chapters: 50 },
  { name: 'Exodus', osis: 'EXO', chapters: 40 },
  { name: 'Leviticus', osis: 'LEV', chapters: 27 },
  { name: 'Numbers', osis: 'NUM', chapters: 36 },
  { name: 'Deuteronomy', osis: 'DEU', chapters: 34 },
  { name: 'Joshua', osis: 'JOS', chapters: 24 },
  { name: 'Judges', osis: 'JDG', chapters: 21 },
  { name: 'Ruth', osis: 'RUT', chapters: 4 },
  { name: '1 Samuel', osis: '1SA', chapters: 31 },
  { name: '2 Samuel', osis: '2SA', chapters: 24 },
  { name: '1 Kings', osis: '1KI', chapters: 22 },
  { name: '2 Kings', osis: '2KI', chapters: 25 },
  { name: '1 Chronicles', osis: '1CH', chapters: 29 },
  { name: '2 Chronicles', osis: '2CH', chapters: 36 },
  { name: 'Ezra', osis: 'EZR', chapters: 10 },
  { name: 'Nehemiah', osis: 'NEH', chapters: 13 },
  { name: 'Esther', osis: 'EST', chapters: 10 },
  { name: 'Job', osis: 'JOB', chapters: 42 },
  { name: 'Psalms', osis: 'PSA', chapters: 150 },
  { name: 'Proverbs', osis: 'PRO', chapters: 31 },
  { name: 'Ecclesiastes', osis: 'ECC', chapters: 12 },
  { name: 'Song of Solomon', osis: 'SNG', chapters: 8 },
  { name: 'Isaiah', osis: 'ISA', chapters: 66 },
  { name: 'Jeremiah', osis: 'JER', chapters: 52 },
  { name: 'Lamentations', osis: 'LAM', chapters: 5 },
  { name: 'Ezekiel', osis: 'EZK', chapters: 48 },
  { name: 'Daniel', osis: 'DAN', chapters: 12 },
  { name: 'Hosea', osis: 'HOS', chapters: 14 },
  { name: 'Joel', osis: 'JOL', chapters: 3 },
  { name: 'Amos', osis: 'AMO', chapters: 9 },
  { name: 'Obadiah', osis: 'OBA', chapters: 1 },
  { name: 'Jonah', osis: 'JON', chapters: 4 },
  { name: 'Micah', osis: 'MIC', chapters: 7 },
  { name: 'Nahum', osis: 'NAM', chapters: 3 },
  { name: 'Habakkuk', osis: 'HAB', chapters: 3 },
  { name: 'Zephaniah', osis: 'ZEP', chapters: 3 },
  { name: 'Haggai', osis: 'HAG', chapters: 2 },
  { name: 'Zechariah', osis: 'ZEC', chapters: 14 },
  { name: 'Malachi', osis: 'MAL', chapters: 4 },
  { name: 'Matthew', osis: 'MAT', chapters: 28 },
  { name: 'Mark', osis: 'MRK', chapters: 16 },
  { name: 'Luke', osis: 'LUK', chapters: 24 },
  { name: 'John', osis: 'JHN', chapters: 21 },
  { name: 'Acts', osis: 'ACT', chapters: 28 },
  { name: 'Romans', osis: 'ROM', chapters: 16 },
  { name: '1 Corinthians', osis: '1CO', chapters: 16 },
  { name: '2 Corinthians', osis: '2CO', chapters: 13 },
  { name: 'Galatians', osis: 'GAL', chapters: 6 },
  { name: 'Ephesians', osis: 'EPH', chapters: 6 },
  { name: 'Philippians', osis: 'PHP', chapters: 4 },
  { name: 'Colossians', osis: 'COL', chapters: 4 },
  { name: '1 Thessalonians', osis: '1TH', chapters: 5 },
  { name: '2 Thessalonians', osis: '2TH', chapters: 3 },
  { name: '1 Timothy', osis: '1TI', chapters: 6 },
  { name: '2 Timothy', osis: '2TI', chapters: 4 },
  { name: 'Titus', osis: 'TIT', chapters: 3 },
  { name: 'Philemon', osis: 'PHM', chapters: 1 },
  { name: 'Hebrews', osis: 'HEB', chapters: 13 },
  { name: 'James', osis: 'JAS', chapters: 5 },
  { name: '1 Peter', osis: '1PE', chapters: 5 },
  { name: '2 Peter', osis: '2PE', chapters: 3 },
  { name: '1 John', osis: '1JN', chapters: 5 },
  { name: '2 John', osis: '2JN', chapters: 1 },
  { name: '3 John', osis: '3JN', chapters: 1 },
  { name: 'Jude', osis: 'JUD', chapters: 1 },
  { name: 'Revelation', osis: 'REV', chapters: 22 },
];

const BOOK_MAP = new Map();
for (const b of BOOKS) {
  BOOK_MAP.set(b.name.toLowerCase(), b);
  BOOK_MAP.set(b.osis.toLowerCase(), b);
}
BOOK_MAP.set('psalm', BOOK_MAP.get('psalms'));
BOOK_MAP.set('song of songs', BOOK_MAP.get('song of solomon'));

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export function parseReadingString(raw) {
  const cleaned = raw.trim().replace(/[–—]/g, '-');
  const m = cleaned.match(/^((?:[1-3]\s+)?[A-Za-z][A-Za-z\s]*?)(?:\s+(\d.*))?$/);
  if (!m) throw new Error(`Cannot parse reading: "${raw}"`);

  const bookNameRaw = m[1].trim();
  const rest = m[2]?.trim();
  const book = BOOK_MAP.get(bookNameRaw.toLowerCase());
  if (!book) throw new Error(`Unknown Bible book "${bookNameRaw}" in "${raw}"`);

  // Single-chapter book with no explicit chapter number
  if (!rest) {
    if (book.chapters !== 1) {
      throw new Error(`Missing chapter number for multi-chapter book "${raw}"`);
    }
    return {
      book: book.name,
      osis: book.osis,
      chapterStart: 1,
      chapterEnd: 1,
      label: book.name,
    };
  }

  // Cross-chapter verse range: e.g. 11:1-12:20
  const cross = rest.match(/^(\d+):(\d+)\s*-\s*(\d+):(\d+)$/);
  if (cross) {
    const chapterStart = Number(cross[1]);
    const verseStart = Number(cross[2]);
    const chapterEnd = Number(cross[3]);
    const verseEnd = Number(cross[4]);
    validateChapters(book, chapterStart, chapterEnd, raw);
    const displayBook = book.name === 'Psalms' ? 'Psalm' : book.name;
    return {
      book: book.name,
      osis: book.osis,
      chapterStart,
      chapterEnd,
      verseStart,
      verseEnd,
      label: `${displayBook} ${chapterStart}:${verseStart}-${chapterEnd}:${verseEnd}`,
    };
  }

  // Single-chapter verse range: e.g. 1:1-38
  const singleVerseRange = rest.match(/^(\d+):(\d+)\s*-\s*(\d+)$/);
  if (singleVerseRange) {
    const chapterStart = Number(singleVerseRange[1]);
    const verseStart = Number(singleVerseRange[2]);
    const verseEnd = Number(singleVerseRange[3]);
    validateChapters(book, chapterStart, chapterStart, raw);
    const displayBook = book.name === 'Psalms' ? 'Psalm' : book.name;
    return {
      book: book.name,
      osis: book.osis,
      chapterStart,
      chapterEnd: chapterStart,
      verseStart,
      verseEnd,
      label: `${displayBook} ${chapterStart}:${verseStart}-${verseEnd}`,
    };
  }

  // Chapter range: e.g. 9-10
  const chRange = rest.match(/^(\d+)\s*-\s*(\d+)$/);
  if (chRange) {
    const chapterStart = Number(chRange[1]);
    const chapterEnd = Number(chRange[2]);
    validateChapters(book, chapterStart, chapterEnd, raw);
    const displayBook = book.name === 'Psalms' ? 'Psalms' : book.name;
    return {
      book: book.name,
      osis: book.osis,
      chapterStart,
      chapterEnd,
      label: `${displayBook} ${chapterStart}-${chapterEnd}`,
    };
  }

  // Single chapter: e.g. 1
  const singleCh = rest.match(/^(\d+)$/);
  if (singleCh) {
    const chapterStart = Number(singleCh[1]);
    validateChapters(book, chapterStart, chapterStart, raw);
    const displayBook = book.name === 'Psalms' ? 'Psalm' : book.name;
    return {
      book: book.name,
      osis: book.osis,
      chapterStart,
      chapterEnd: chapterStart,
      label: `${displayBook} ${chapterStart}`,
    };
  }

  throw new Error(`Unsupported reading format: "${raw}"`);
}

function validateChapters(book, start, end, raw) {
  if (start < 1 || end < start || end > book.chapters) {
    throw new Error(`Chapter out of range (${start}-${end}, max ${book.chapters}) in "${raw}"`);
  }
}

function parseArgs(argv) {
  const args = {
    input: 'scripts/data/two-year-volume-1.csv',
    output: 'src/lib/plans/two-year-volume-1.json',
    planId: 'two-year-volume-1',
    title: 'Two-Year Bible Reading Plan — Volume 1',
    startDate: '2027-01-01',
    volume: 1,
    source: 'Riverside Church Two-Year Bible Reading Plan (Odd Years / Volume 1, YouVersion Plan 2284, adapted from Robert Murray M\'Cheyne; https://954church.com/wp-content/uploads/2021/02/Odd-Years_Web-1.pdf; Sep 1 PDF print typo "1 Samuel 26" corrected to "1 Samuel 25")',
  };
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    const val = argv[i + 1];
    if (flag === '--input') { args.input = val; i++; }
    else if (flag === '--output') { args.output = val; i++; }
    else if (flag === '--plan-id') { args.planId = val; i++; }
    else if (flag === '--title') { args.title = val; i++; }
    else if (flag === '--start-date') { args.startDate = val; i++; }
    else if (flag === '--volume') { args.volume = Number(val); i++; }
    else if (flag === '--source') { args.source = val; i++; }
  }
  return args;
}

function main() {
  const opts = parseArgs(process.argv);
  const rawContent = fs.readFileSync(opts.input, 'utf8');
  let days;

  if (opts.input.endsWith('.json')) {
    const parsed = JSON.parse(rawContent);
    days = parsed.days.map((d, idx) => ({
      day: d.day ?? idx + 1,
      ...(d.label ? { label: d.label } : {}),
      ...(d.isRestDay || (d.readings || []).length === 0 ? { isRestDay: true } : {}),
      readings: (d.readings || []).map((r) => (typeof r === 'string' ? parseReadingString(r) : r)),
    }));
  } else {
    const lines = rawContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    const dayIdx = header.indexOf('day');
    const labelIdx = header.indexOf('label');
    const readingsIdx = header.indexOf('readings');
    if (dayIdx === -1 || readingsIdx === -1) {
      throw new Error('CSV must include "day" and "readings" columns');
    }

    days = lines.slice(1).map((line, i) => {
      const cols = parseCsvLine(line);
      const dayNum = Number(cols[dayIdx] || i + 1);
      const label = labelIdx >= 0 ? cols[labelIdx] : '';
      const readingsRaw = cols[readingsIdx] || '';
      const readingParts = readingsRaw
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);

      const entry = {
        day: dayNum,
        readings: readingParts.map(parseReadingString),
      };
      if (label) entry.label = label;
      if (entry.readings.length === 0) {
        entry.isRestDay = true;
        if (!entry.label) entry.label = 'Catch-up / Rest';
      }
      return entry;
    });
  }

  // Validate sequential day numbers
  days.forEach((d, idx) => {
    if (d.day !== idx + 1) {
      throw new Error(`Expected sequential day ${idx + 1}, got ${d.day}`);
    }
  });

  const plan = {
    planId: opts.planId,
    title: opts.title,
    volume: opts.volume,
    startDate: opts.startDate,
    source: opts.source,
    days,
  };

  fs.mkdirSync(path.dirname(opts.output), { recursive: true });
  fs.writeFileSync(opts.output, JSON.stringify(plan, null, 2) + '\n');
  console.log(`Generated ${opts.output} (${days.length} days, ${days.reduce((s, d) => s + d.readings.length, 0)} readings)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
